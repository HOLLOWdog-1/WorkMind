// server/src/routes/chat.js
// 对话路由：一次性对话 + SSE 流式对话 + 会话历史 + 角色预设
import express from 'express'
import { HumanMessage, AIMessage, SystemMessage } from '@langchain/core/messages'
import { chatModel, streamingModel } from '../services/model.js'
import { logger } from '../utils/logger.js'

export const chatRouter = express.Router()

// 内置角色预设
const ROLES = {
  default: '你是 WorkMind AI，一个智能办公助手，回答简洁专业。',
  tech:    '你是资深技术顾问，精通 Vue3、React、Node.js 等前端技术栈。回答要有代码示例，说明清楚原理。',
  hr:      '你是 HR 助理，熟悉劳动法规、公司政策、绩效管理、招聘流程。回答要有温度，兼顾政策合规和员工关怀。',
  legal:   '你是法务助理，熟悉合同法、知识产权、劳动合同。回答要严谨，必要时建议咨询专业律师。',
}

// ── 配置常量 ───────────────────────────────────────────────────
const MAX_HISTORY_MESSAGES = 20       // 每个会话最多保留的消息条数（10 轮）
const MAX_HISTORY_TOKENS = 2000       // 历史内容预算（估算值），超出后从最早的消息开始丢弃
const MAX_MESSAGE_LENGTH = 4000       // 单条用户消息上限，防止刷爆上下文
const HEARTBEAT_INTERVAL = 15000      // SSE 心跳间隔，避免代理掐断空闲连接

// ── 会话历史（进程内存，重启即失效；生产环境应换成 Redis/数据库） ──
const sessions = new Map()

function getHistory(sessionId) {
  if (!sessions.has(sessionId)) sessions.set(sessionId, [])
  return sessions.get(sessionId)
}

/** 取出消息的纯文本内容（兼容 string / 多段 part 两种格式） */
function messageText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('')
  }
  return ''
}

/** 粗略估算 token：中文 1 字 ≈ 1 token，其余 4 字符 ≈ 1 token */
function estimateTokens(text) {
  if (!text) return 0
  const chinese = (text.match(/[一-鿿]/g) || []).length
  return chinese + Math.ceil((text.length - chinese) / 4)
}

/** 从最新消息往前保留，直到超出 token 预算 */
function trimHistory(history, maxTokens) {
  const kept = []
  let used = 0

  for (let i = history.length - 1; i >= 0; i--) {
    const cost = estimateTokens(messageText(history[i]))
    // 至少保留最后一条，避免预算过小时返回空历史
    if (kept.length > 0 && used + cost > maxTokens) break
    kept.unshift(history[i])
    used += cost
  }

  return kept
}

// ── 同一会话串行执行，避免并发请求把历史写乱 ────────────────────
const sessionQueues = new Map()

function enqueue(sessionId, task) {
  const previous = sessionQueues.get(sessionId) ?? Promise.resolve()
  const run = previous.then(task, task)
  const guarded = run.catch(() => {})
  sessionQueues.set(sessionId, guarded)
  guarded.finally(() => {
    if (sessionQueues.get(sessionId) === guarded) sessionQueues.delete(sessionId)
  })
  return run
}

// ── 一次性对话 ─────────────────────────────────────────────────
chatRouter.post('/easyChat', async (req, res) => {
  // 同时支持 ?message=xxx 和 JSON body { "message": "xxx" }
  const message = req.query.message ?? req.body?.message

  if (typeof message !== 'string' || message.trim() === '') {
    return res.status(400).json({ error: { message: '缺少 message 参数' } })
  }

  const result = await chatModel.invoke([
    new SystemMessage(ROLES.default),
    new HumanMessage(message),
  ])

  res.json({ content: result.content })
})

// ── 流式对话（SSE） ────────────────────────────────────────────
// 事件协议：
//   event: token  data: { token: "..." }
//   event: done   data: { sessionId, finishReason, usage: { inputTokens, outputTokens } }
//   event: error  data: { message: "..." }
//   另外每 15s 发送一行 ": ping" 注释作为心跳
chatRouter.post('/stream', async (req, res) => {
  // 兼容 JSON body 和 query 参数：Apifox / curl 调试时经常直接写成 ?message=xxx
  // Express 5 中未携带 body 时 req.body 为 undefined，这里必须兜底
  const body = req.body ?? {}
  const message = body.message ?? req.query.message
  const sessionId = body.sessionId ?? req.query.sessionId ?? 'default'
  const role = body.role ?? req.query.role ?? 'default'
  const userId = body.userId ?? req.query.userId ?? 'anonymous'

  console.log('stream request', { body: req.body, query: req.query })

  // 参数校验必须在写 SSE 头之前，这样还能返回正常的 JSON 错误
  if (typeof message !== 'string' || message.trim() === '') {
    return res.status(400).json({ error: { message: '缺少 message 参数' } })
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    return res.status(413).json({
      error: { message: `消息过长，最多 ${MAX_MESSAGE_LENGTH} 字` },
    })
  }

  // SSE 响应头
  res.status(200)
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  // no-transform 让 compression 中间件跳过压缩，否则 SSE 会被缓冲而失去流式效果
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders()

  const send = (event, data) => {
    if (res.writableEnded) return
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  // 心跳：长思考期间保持连接存活
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n')
  }, HEARTBEAT_INTERVAL)

  // 客户端断开（关页面 / 点停止）时中止模型请求，避免继续烧 token
  const controller = new AbortController()
  let clientGone = false
  res.on('close', () => {
    if (!res.writableEnded) {
      clientGone = true
      controller.abort()
    }
  })

  try {
    await enqueue(sessionId, async () => {
      // 1. 组装 system prompt：角色预设（后续可拼接用户画像）
      const systemPrompt = ROLES[role] || ROLES.default
      // TODO: 接入 getProfile(userId) 后把用户画像拼进 systemPrompt

      // 2. 取当前会话历史，并按 token 预算裁剪
      const history = getHistory(sessionId)
      const contextMessages = trimHistory(history, MAX_HISTORY_TOKENS)

      const messages = [
        new SystemMessage(systemPrompt),
        ...contextMessages,
        new HumanMessage(message),
      ]

      // 3. 流式生成
      let fullReply = ''
      let inputTokens = 0
      let outputTokens = 0

      const stream = await streamingModel.stream(messages, {
        signal: controller.signal,
      })

      for await (const chunk of stream) {
        if (clientGone) break

        const text = messageText(chunk)
        if (text) {
          fullReply += text
          send('token', { token: text })
        }

        const usage = chunk.usage_metadata
        if (usage) {
          inputTokens = usage.input_tokens ?? inputTokens
          outputTokens = usage.output_tokens ?? outputTokens
        }
      }

      // 4. 完整生成后才写入历史，被中断的半截回复不污染上下文
      if (!clientGone) {
        history.push(new HumanMessage(message), new AIMessage(fullReply))
        while (history.length > MAX_HISTORY_MESSAGES) history.splice(0, 2)

        send('done', {
          sessionId,
          finishReason: 'stop',
          usage: { inputTokens, outputTokens },
        })

        logger.info('stream done', {
          sessionId,
          userId,
          role,
          chars: fullReply.length,
          inputTokens,
          outputTokens,
        })
      }
    })
  } catch (error) {
    if (clientGone || error?.name === 'AbortError') {
      logger.info('stream aborted by client', { sessionId, userId })
    } else {
      logger.error('stream failed', { sessionId, userId, error: error?.message })
      send('error', { message: 'AI 服务异常，请稍后重试' })
    }
  } finally {
    clearInterval(heartbeat)
    if (!res.writableEnded) res.end()
  }
})