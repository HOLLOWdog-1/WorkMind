// Agent 路由：任务执行（SSE 流式）/ 工具列表 / 示例任务
import express from 'express'
import { runagent, getToolList } from '../services/agent/agent.js'
import { logger } from '../utils/logger.js'
import { createHttpError } from '../middleware/index.js'

export const agentRouter = express.Router()

const MAX_TASK_LENGTH = 4000
const HEARTBEAT_INTERVAL = 15000

// 示例任务：前端快捷调用 / 演示用
const EXAMPLES = [
  {
    id: 'calculate',
    title: '数学计算',
    task: '请精确计算 (25+15)*3 等于多少，并解释计算过程。',
  },
  {
    id: 'date',
    title: '日期推算',
    task: '今天是几月几日、星期几？距离 2027 年元旦还有多少天？',
  },
  {
    id: 'knowledge',
    title: '知识库检索',
    task: '从知识库中查找公司的差旅报销制度，并总结关键流程。',
  },
  {
    id: 'search',
    title: '联网搜索',
    task: '搜索 2026 年 AI 办公助手的最新动态，提炼三条要点。',
  },
  {
    id: 'report',
    title: '生成报告',
    task: '整理一份本周工作周报，包含完成事项、风险与下周计划，并保存为报告。',
  },
  {
    id: 'notify',
    title: '发送通知',
    task: '任务完成后发送一条通知，标题为「周报已生成」，内容为「请查收本周工作周报」。',
  },
]

// ── 工具列表 ───────────────────────────────────────────────────
agentRouter.get('/tools', (req, res) => {
  res.json({ tools: getToolList() })
})

// ── 示例任务 ───────────────────────────────────────────────────
agentRouter.get('/examples', (req, res) => {
  res.json({ examples: EXAMPLES })
})

// ── 执行 Agent（SSE 流式） ─────────────────────────────────────
// 事件协议：
//   event: tool_call    data: { step, toolName, label, args }
//   event: tool_result  data: { step, toolName, result }
//   event: token        data: { token }
//   event: done         data: { step }
//   event: error        data: { message }
//   每 15s 发送 ": ping" 心跳
agentRouter.post('/run', async (req, res) => {
  const body = req.body ?? {}
  const task = body.task ?? req.query.task

  // 参数校验放在写 SSE 头之前，仍可返回普通 JSON 错误
  if (typeof task !== 'string' || task.trim() === '') {
    throw createHttpError(400, 'MISSING_TASK', '缺少 task 参数')
  }
  if (task.length > MAX_TASK_LENGTH) {
    throw createHttpError(413, 'TASK_TOO_LONG', `任务内容最多 ${MAX_TASK_LENGTH} 字`)
  }

  res.status(200)
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders()

  let closed = false
  res.on('close', () => {
    if (!res.writableEnded) closed = true
  })

  const send = (event, data) => {
    if (closed || res.writableEnded) return
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  const heartbeat = setInterval(() => {
    if (!closed && !res.writableEnded) res.write(': ping\n\n')
  }, HEARTBEAT_INTERVAL)

  try {
    await runagent(task.trim(), send)
  } catch (error) {
    logger.error('agent route failed', { error: error?.message })
    send('error', { message: 'Agent 执行异常，请稍后重试' })
  } finally {
    clearInterval(heartbeat)
    if (!res.writableEnded) res.end()
  }
})