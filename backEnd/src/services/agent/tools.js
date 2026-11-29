// Agent 工具箱：联网搜索 / 知识库 / 计算 / 日期 / 报告 / 通知
import { tool } from '@langchain/core/tools'
import { z } from 'zod'
import fs from 'node:fs/promises'
import path from 'node:path'
import { search as searchRag } from '../rag.js'
import { logger } from '../../utils/logger.js'

const REPORTS_DIR = path.resolve('reports')

// ── 工具1：联网搜索（Bing Web Search API） ──────────────────────
const bingSearch = tool(
  async ({ query, count }) => {
    const key = process.env.BING_SEARCH_KEY
    if (!key) return '未配置 BING_SEARCH_KEY，无法联网搜索'

    try {
      const url = new URL('https://api.bing.microsoft.com/v7.0/search')
      url.searchParams.set('q', query)
      url.searchParams.set('count', String(count))
      url.searchParams.set('mkt', 'zh-CN')

      const res = await fetch(url, {
        headers: { 'Ocp-Apim-Subscription-Key': key },
        signal: AbortSignal.timeout(8000),
      })
      if (!res.ok) return `搜索失败：HTTP ${res.status}`

      const data = await res.json()
      const items = data.webPages?.value ?? []
      if (items.length === 0) return '没有搜索到结果'

      return items
        .map((item, i) => `${i + 1}. ${item.name}\n${item.url}\n${item.snippet}`)
        .join('\n\n')
    } catch (error) {
      return `搜索失败：${error.message}`
    }
  },
  {
    name: 'bingSearch',
    description: '联网搜索实时信息，返回标题、链接和摘要。适用于新闻、行情、外部资料等知识库没有的内容。',
    schema: z.object({
      query: z.string().describe('搜索关键词'),
      count: z.number().int().min(1).max(10).default(5).describe('结果条数，默认 5'),
    }),
  },
)

// ── 工具2：读取知识库文档（复用 rag.js） ───────────────────────
const searchKnowledgeBase = tool(
  async ({ query, topK }) => {
    const results = await searchRag(query, { topK })
    if (results.length === 0) return '知识库中没有找到相关内容，可以改用 bingSearch'

    return results
      .map((item, i) => `[${i + 1}] ${item.title}（相关度 ${item.score}）\n${item.text}`)
      .join('\n\n')
  },
  {
    name: 'searchKnowledgeBase',
    description: '在本地知识库（RAG）中检索已导入的文档片段。回答内部资料、公司制度等问题时优先使用。',
    schema: z.object({
      query: z.string().describe('要检索的问题'),
      topK: z.number().int().min(1).max(10).default(4).describe('返回片段数，默认 4'),
    }),
  },
)

// ── 工具3：数学计算 ────────────────────────────────────────────
const calculate = tool(
  async ({ expression }) => {
    // 只放行数字和四则运算，避免通过 Function 执行任意代码
    if (!/^[\d\s+\-*/().%]+$/.test(expression)) {
      return '只支持数字、括号和 + - * / % 运算'
    }

    try {
      return `${expression} = ${Function(`return (${expression})`)()}`
    } catch {
      return '表达式格式不正确'
    }
  },
  {
    name: 'calculate',
    description: '执行精确的数学计算，不要心算。支持 + - * / % 和括号，例如 "(1+2)*3"。',
    schema: z.object({
      expression: z.string().describe('数学表达式'),
    }),
  },
)

// ── 工具4：获取日期信息 ────────────────────────────────────────
const getCurrentDate = tool(
  async ({ timezone }) => {
    const now = new Date()
    try {
      const time = now.toLocaleString('zh-CN', { timeZone: timezone, hour12: false })
      const weekday = now.toLocaleDateString('zh-CN', { timeZone: timezone, weekday: 'long' })
      return `当前时间（${timezone}）：${time} ${weekday}\nISO：${now.toISOString()}`
    } catch {
      return `时区「${timezone}」无效，例如 Asia/Shanghai`
    }
  },
  {
    name: 'getCurrentDate',
    description: '获取当前日期、时间、星期。问题涉及「今天 / 明天 / 本周」时先调用本工具。',
    schema: z.object({
      timezone: z.string().default('Asia/Shanghai').describe('IANA 时区，默认 Asia/Shanghai'),
    }),
  },
)

// ── 工具5：生成并保存报告 ──────────────────────────────────────
const saveReport = tool(
  async ({ title, content }) => {
    await fs.mkdir(REPORTS_DIR, { recursive: true })

    const safeTitle = title.replace(/[\\/:*?"<>|]/g, '-')
    const file = path.join(REPORTS_DIR, `${Date.now()}-${safeTitle}.md`)
    await fs.writeFile(file, `# ${title}\n\n${content}\n`, 'utf8')

    return `报告已保存：${file}`
  },
  {
    name: 'saveReport',
    description: '把整理好的分析结果保存为 Markdown 报告文件，返回保存路径。',
    schema: z.object({
      title: z.string().describe('报告标题'),
      content: z.string().describe('报告正文，支持 Markdown'),
    }),
  },
)

// ── 工具6：发送通知 ────────────────────────────────────────────
const sendNotification = tool(
  async ({ title, content, level }) => {
    logger[level](title, { content })
    return `通知已发送：${title}`
  },
  {
    name: 'sendNotification',
    description: '发送一条通知，用于任务完成提醒或异常告警。',
    schema: z.object({
      title: z.string().describe('通知标题'),
      content: z.string().describe('通知正文'),
      level: z.enum(['info', 'warn', 'error']).default('info').describe('通知级别'),
    }),
  },
)

// ── 导出所有工具 ──────────────────────────────────────────────
export const agentTools = [
  bingSearch,
  searchKnowledgeBase,
  calculate,
  getCurrentDate,
  saveReport,
  sendNotification,
]

export default agentTools