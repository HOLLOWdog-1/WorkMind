// DeepAgent 实验工具箱：联网搜索 / 数学计算 / 公司知识库
import { tool } from '@langchain/core/tools'
import { z } from 'zod'

// ── 工具1：联网搜索（Mock 数据，关键词匹配）─────────────────────
const MOCK_SEARCH_RESULTS = [
  {
    keywords: ['vue', 'react', '前端', '框架', 'javascript'],
    title: 'Vue 3 与 React 2024 生态对比',
    url: 'https://example.com/vue-vs-react',
    snippet: 'Vue 3.4 提升响应式性能；React 19 引入 Server Actions。两者均支持 TS 与 SSR 框架。',
  },
  {
    keywords: ['大模型', 'llm', 'agent', '智能体', 'ai', '人工智能', 'deepseek'],
    title: '2024 企业级智能体应用趋势',
    url: 'https://example.com/agent-trend',
    snippet: '多 Agent 协作、工具调用与知识库 RAG 成为企业落地主流，成本与可观测性是关键。',
  },
  {
    keywords: ['云', 'docker', 'k8s', 'kubernetes', '部署'],
    title: '云原生部署实践：从 Docker 到 K8s',
    url: 'https://example.com/cloud-native',
    snippet: '容器化打包、镜像分层缓存与环境变量注入是标准化部署的常见做法。',
  },
  {
    keywords: ['芯片', 'gpu', '算力', '硬件'],
    title: '2024 年 AI 算力市场概览',
    url: 'https://example.com/ai-chip',
    snippet: '高端 GPU 供需趋稳，国产算力卡在推理场景加速渗透。',
  },
  {
    keywords: ['新闻', '今天', '最近', '最新'],
    title: '本周科技要闻速览',
    url: 'https://example.com/weekly-news',
    snippet: '开源模型持续迭代，云厂商下调推理价格，AI 编程工具渗透率提升。',
  },
]

const webSearch = tool(
  async ({ query, count }) => {
    const q = query.toLowerCase()
    const hits = MOCK_SEARCH_RESULTS.filter((item) =>
      item.keywords.some((k) => q.includes(k))
    )
    // 没命中关键词时返回默认 Mock 结果，保证演示有输出
    const items = (hits.length ? hits : MOCK_SEARCH_RESULTS).slice(0, count)

    return items
      .map((item, i) => `${i + 1}. ${item.title}\n${item.url}\n${item.snippet}`)
      .join('\n\n')
  },
  {
    name: 'webSearch',
    description: '联网搜索实时信息（当前返回 Mock 数据），返回标题、链接和摘要。用于新闻、行情等知识库没有的内容。',
    schema: z.object({
      query: z.string().describe('搜索关键词'),
      count: z.number().int().min(1).max(10).default(5).describe('结果条数，默认 5'),
    }),
  },
)

// ── 工具2：数学计算（只放行四则运算，避免执行任意代码）─────────────
const calculate = tool(
  async ({ expression }) => {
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

// ── 工具3：公司知识库阅读（Mock 数据，关键词匹配）───────────────
const MOCK_DOCS = [
  { title: '员工手册', text: '公司实行弹性工作制，核心工作时间为 10:00-17:00。入职满一年享受 5 天带薪年假，每满一年增加 1 天，最多 15 天。试用期 3 个月。' },
  { title: '报销制度', text: '差旅报销需在费用发生后 30 天内提交，附发票和行程单。高铁二等座、经济舱实报实销，住宿标准一线城市每晚 600 元。审批流程：直属主管 → 部门负责人 → 财务。' },
  { title: '产品介绍', text: 'WorkMind 是企业级智能体平台，提供知识库问答、工作流编排、多 Agent 协作三大能力，支持私有化部署。' },
  { title: '信息安全规范', text: '禁止将客户数据上传至外部公有云模型。密码至少 12 位并每 90 天更换。离开工位须锁定屏幕。' },
  { title: '考勤与请假', text: '请假需提前一天在 OA 提交，3 天以内由主管审批，3 天以上需部门负责人审批。病假需提供医院证明。' },
]

const readKnowledgeBase = tool(
  async ({ query }) => {
    // 极简关键词打分：按中文字符命中数排序
    const scored = MOCK_DOCS.map((doc) => {
      const hit = [...new Set(query)].filter((ch) => doc.text.includes(ch) || doc.title.includes(ch)).length
      return { ...doc, score: hit }
    }).sort((a, b) => b.score - a.score)

    const top = scored.filter((d) => d.score > 0).slice(0, 3)
    if (top.length === 0) return '知识库中没有找到相关内容，可以改用 webSearch'

    return top.map((d, i) => `[${i + 1}] ${d.title}\n${d.text}`).join('\n\n')
  },
  {
    name: 'readKnowledgeBase',
    description: '阅读公司内部知识库（当前为 Mock 数据），回答公司制度、流程、产品等问题时优先使用。',
    schema: z.object({
      query: z.string().describe('要查询的问题'),
    }),
  },
)

export const tools = [webSearch, calculate, readKnowledgeBase]
export default tools