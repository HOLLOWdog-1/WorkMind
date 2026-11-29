// 工作流路由：模板列表 + 流式执行（人工审核前暂停）+ 恢复执行
import express from 'express'
import { randomUUID } from 'node:crypto'
import {
  WORKFLOW_META,
  buildWeeklyReport,
  buildMeetingMinutes,
  buildEmailPolish,
  buildPrd,
} from '../services/workflow/workflow.js'
import { createHttpError } from '../middleware/index.js'
import { logger } from '../utils/logger.js'

export const workflowRouter = express.Router()

const BUILDERS = {
  weekly: buildWeeklyReport,
  meeting: buildMeetingMinutes,
  email: buildEmailPolish,
  prd: buildPrd,
}

// 节点名 → 前端展示文案
const NODE_LABELS = {
  extractHighlight: '提炼亮点',
  identifyRisks: '识别风险',
  humanInLoop: '人工审核',
  generateReport: '生成周报',

  extractAttendees: '提取参会人与议题',
  extractConclusions: '提取结论',
  extractActions: '整理行动项',
  generateMinutes: '生成纪要',

  analyzeIntent: '分析意图',
  checkIssues: '检查问题',
  polishEmail: '润色成稿',

  extractProblem: '提取问题',
  extractFeatures: '提取功能点',
  identifyConstraints: '明确边界',
  generatePrd: '生成 PRD',
}

// 每个工作流流式输出最终结果的那个节点
const FINAL_NODES = {
  weekly: 'generateReport',
  meeting: 'generateMinutes',
  email: 'polishEmail',
  prd: 'generatePrd',
}

const HEARTBEAT_INTERVAL = 15000

/** 打开 SSE 连接，返回发送、关闭方法 */
function openSse(res) {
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

  return {
    send,
    isClosed: () => closed,
    close: () => {
      clearInterval(heartbeat)
      if (!res.writableEnded) res.end()
    },
  }
}

/** 执行图并推送 step / token，结束后区分 paused / done */
async function streamGraph({ graph, type, threadId, input, sse }) {
  const config = { configurable: { thread_id: threadId } }
  const finalNode = FINAL_NODES[type]

  for await (const event of graph.streamEvents(input, {
    version: 'v2',
    configurable: { thread_id: threadId },
  })) {
    if (sse.isClosed()) break

    const { event: eventType, name, data, metadata } = event

    if (eventType === 'on_chain_start' && NODE_LABELS[name]) {
      sse.send('step', { node: name, label: NODE_LABELS[name], status: 'running' })
    } else if (eventType === 'on_chain_end' && NODE_LABELS[name]) {
      sse.send('step', { node: name, label: NODE_LABELS[name], status: 'done' })
    } else if (eventType === 'on_chat_model_stream' && metadata?.langgraph_node === finalNode) {
      const text = data?.chunk?.content
      if (typeof text === 'string' && text) sse.send('token', { token: text })
    }
  }

  const snapshot = await graph.getState(config)
  if (snapshot.next?.length) {
    // 停在人工审核前，等前端调用 /resume/stream
    sse.send('paused', { threadId, next: snapshot.next, state: snapshot.values })
  } else {
    sse.send('done', { threadId, state: snapshot.values })
  }
}

// GET /workflow/templates 获取所有工作流模板
workflowRouter.get('/templates', (req, res) => {
  res.json({ templates: WORKFLOW_META })
})

// POST /workflow/start/stream 启动工作流
// 事件：step / token / paused / done / error
workflowRouter.post('/start/stream', async (req, res) => {
  const { type, input } = req.body ?? {}
  const builder = BUILDERS[type]

  if (!builder) {
    throw createHttpError(400, 'INVALID_WORKFLOW_TYPE', 'type 必须是 weekly/meeting/email/prd')
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw createHttpError(400, 'MISSING_INPUT', '缺少 input 参数')
  }

  const graph = builder()
  const threadId = randomUUID()
  const sse = openSse(res)

  try {
    await streamGraph({ graph, type, threadId, input, sse })
  } catch (error) {
    logger.error('workflow start failed', { type, threadId, error: error?.message })
    sse.send('error', { message: '工作流执行失败，请稍后重试' })
  } finally {
    sse.close()
  }
})

// POST /workflow/resume/stream 人工审核后带反馈恢复执行
workflowRouter.post('/resume/stream', async (req, res) => {
  const { type, threadId, feedback } = req.body ?? {}
  const builder = BUILDERS[type]

  if (!builder) {
    throw createHttpError(400, 'INVALID_WORKFLOW_TYPE', 'type 必须是 weekly/meeting/email/prd')
  }
  if (typeof threadId !== 'string' || threadId === '') {
    throw createHttpError(400, 'MISSING_THREAD_ID', '缺少 threadId')
  }

  const graph = builder()
  const sse = openSse(res)

  try {
    await graph.updateState(
      { configurable: { thread_id: threadId } },
      { humanFeedback: String(feedback ?? '') },
    )
    await streamGraph({ graph, type, threadId, input: null, sse })
  } catch (error) {
    logger.error('workflow resume failed', { type, threadId, error: error?.message })
    sse.send('error', { message: '工作流恢复失败，请稍后重试' })
  } finally {
    sse.close()
  }
})