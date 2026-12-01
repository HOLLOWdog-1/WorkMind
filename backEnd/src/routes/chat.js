// server/src/routes/chat.js
// 对话路由：一次性对话 + SSE 流式对话 + 会话历史 + 角色预设
import {
  ensureSession,
  getHistory,
  appendMessages,
  clearHistory,
} from '../repositories/sessionRepo.js'
import express from 'express'
import { HumanMessage, AIMessage, SystemMessage } from '@langchain/core/messages'
import { chatModel, streamingModel } from '../services/model.js'
import {
  getProfile,
  getProfilePrompt,
  collectProfile,
  deleteProfile,
  isClearProfileIntent,
} from '../services/profile.js'
import { listPrompts, getPrompt, createPrompt, deletePrompt } from '../services/prompt.js'
import { generateTwoAndJudge } from '../services/judge.js'
import { buildRagContext } from '../services/rag.js'
import { logger } from '../utils/logger.js'
import { createHttpError } from '../middleware/index.js'

export const chatRouter = express.Router()

// 内置角色预设
const ROLES = {
  default: '你是 WorkMind AI，一个智能办公助手，回答简洁专业。',
  tech: '你是资深技术顾问，精通 Vue3、React、Node.js 等前端技术栈。回答要有代码示例，说明清楚原理。',
  hr: '你是 HR 助理，熟悉劳动法规、公司政策、绩效管理、招聘流程。回答要有温度，兼顾政策合规和员工关怀。',
  legal: '你是法务助理，熟悉合同法、知识产权、劳动合同。回答要严谨，必要时建议咨询专业律师。',
}

// 告诉模型系统具备清除画像的能力，避免用户询问时被误导为「无法删除」
const CAPABILITY_HINT = '\n能力说明：系统会长期记住用户画像。用户可以随时说「请清除我的画像」或「忘掉我」，系统会自动执行清除，届时你只需确认清除结果。'

/** 解析 promptId：命中则用自定义/内置 prompt，否则回退到角色预设 */
async function resolveBasePrompt(promptId, role = 'default') {
  const promptRecord = promptId ? await getPrompt(promptId) : null
  if (promptRecord) return promptRecord.content
  return ROLES[role] || ROLES.default
}

/** 兼容 query 字符串和 JSON boolean */
function readBool(value) {
  return value === true || value === 'true' || value === '1'
}

/**
 * 知识库检索片段：只取 Top 3，检索失败时降级为普通回答，绝不打断对话
 * @param {string} message
 * @param {boolean} useRag
 * @returns {Promise<string>}
 */
async function resolveRagBlock(message, useRag) {
  if (!useRag) return ''

  try {
    const context = await buildRagContext(message, { topK: 3 })
    if (!context) return ''
    return `\n\n以下是知识库中与该问题相关的资料，请优先依据资料回答；资料不足时明确说明：\n${context}`
  } catch (error) {
    logger.warn('rag context failed, fallback without knowledge', { error: error?.message })
    return ''
  }
}

// ── 配置常量 ───────────────────────────────────────────────────
const MAX_HISTORY_MESSAGES = 20       // 每个会话最多保留的消息条数（10 轮）
const MAX_HISTORY_TOKENS = 2000       // 历史内容预算（估算值），超出后从最早的消息开始丢弃
const MAX_MESSAGE_LENGTH = 4000       // 单条用户消息上限，防止刷爆上下文
const HEARTBEAT_INTERVAL = 15000      // SSE 心跳间隔，避免代理掐断空闲连接

// ── 会话历史存数据库（sessionRepo），这里只保留纯函数 ──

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
  const guarded = run.catch(() => { })
  sessionQueues.set(sessionId, guarded)
  guarded.finally(() => {
    if (sessionQueues.get(sessionId) === guarded) sessionQueues.delete(sessionId)
  })
  return run
}

// ── 一次性对话 ─────────────────────────────────────────────────
chatRouter.post('/easyChat', async (req, res) => {
  // 同时支持 ?message=xxx 和 JSON body { "message": "xxx" }
  const body = req.body ?? {}
  const message = req.query.message ?? body.message
  const userId = body.userId ?? req.query.userId ?? 'anonymous'
  const promptId = body.promptId ?? req.query.promptId
  const judgeEnabled = readBool(body.judge ?? req.query.judge)
  const useRag = readBool(body.useRag ?? req.query.useRag)

  if (typeof message !== 'string' || message.trim() === '') {
    throw createHttpError(400, 'MISSING_MESSAGE', '缺少 message 参数')
  }

  // 用户在对话中明确要求清除画像：同步删除，让模型在回复里确认
  const clearRequested = isClearProfileIntent(message)
  if (clearRequested) {
    await deleteProfile(userId)
    logger.info('profile cleared by user intent', { userId })
  }

  // prompt 由 promptId 决定，未选择时回退到通用角色；画像从数据库读取
  const basePrompt = await resolveBasePrompt(promptId)
  const ragBlock = clearRequested ? '' : await resolveRagBlock(message, useRag)
  const profileBlock = clearRequested ? '' : await getProfilePrompt(userId)
  const systemPrompt = clearRequested
    ? `${basePrompt}\n系统提示：用户本轮明确要求清除其长期画像，系统已执行清除。请先用一句话确认已清除，再继续回答用户的其他需求。`
    : `${basePrompt}${profileBlock}${CAPABILITY_HINT}${ragBlock}`

  // 高质量模式：生成两个候选答案并评审，返回更优的那个
  if (judgeEnabled) {
    const { content, judge } = await generateTwoAndJudge({ systemPrompt, userMessage: message })

    if (!clearRequested) collectProfile(userId, message, content)

    return res.json({ content, judge })
  }

  const result = await chatModel.invoke([
    new SystemMessage(systemPrompt),
    new HumanMessage(message),
  ])

  const content = messageText(result)

  // 非阻塞收集：清除轮跳过，否则又会把「清除画像」抽成新的画像
  if (!clearRequested) collectProfile(userId, message, content)

  res.json({ content })
})

// ── Prompt 管理 ────────────────────────────────────────────────
chatRouter.get('/prompts', async (req, res) => {
  res.json({ prompts: await listPrompts() })
})

chatRouter.post('/prompts', async (req, res) => {
  const body = req.body ?? {}
  const result = await createPrompt({
    name: body.name,
    description: body.description,
    content: body.content,
  })

  if (!result.ok) {
    throw createHttpError(400, result.code, result.message)
  }

  res.status(201).json({ prompt: result.prompt })
})

chatRouter.delete('/prompts/:id', async (req, res) => {
  const result = await deletePrompt(req.params.id)
  if (!result.ok) {
    throw createHttpError(
      result.code === 'PROMPT_NOT_FOUND' ? 404 : 403,
      result.code,
      result.message,
    )
  }
  res.json({ deleted: true })
})

// ── 画像查询 / 清除（调试 / 前端设置页使用） ───────────────────
chatRouter.get('/profile/:userId', async (req, res) => {
  const profile = await getProfile(req.params.userId)
  res.json({ profile })
})

// 显式清除接口：对话内也可以用自然语言触发（isClearProfileIntent）
chatRouter.delete('/profile/:userId', async (req, res) => {
  const deleted = await deleteProfile(req.params.userId)
  res.json({ deleted })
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
  const promptId = body.promptId ?? req.query.promptId
  const judgeEnabled = readBool(body.judge ?? req.query.judge)
  const useRag = readBool(body.useRag ?? req.query.useRag)

  console.log('stream request', { body: req.body, query: req.query })

  // 参数校验必须在写 SSE 头之前，这样还能返回正常的 JSON 错误
  if (typeof message !== 'string' || message.trim() === '') {
    throw createHttpError(400, 'MISSING_MESSAGE', '缺少 message 参数')
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    throw createHttpError(
      413,
      'MESSAGE_TOO_LONG',
      `消息过长，最多 ${MAX_MESSAGE_LENGTH} 字`,
      { maxLength: MAX_MESSAGE_LENGTH, actualLength: message.length },
    )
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
      // 1. 用户在对话中要求清除画像：同步删除画像 + 当前会话历史
      const clearRequested = isClearProfileIntent(message)
      if (clearRequested) {
        await deleteProfile(userId)
        await clearHistory(sessionId)
        logger.info('profile cleared by user intent', { userId, sessionId })
      }

      await ensureSession(sessionId, userId, role)

      // 2. 组装 system prompt：promptId 优先，其次角色预设；再拼画像与知识库资料
      const basePrompt = await resolveBasePrompt(promptId, role)
      const ragBlock = clearRequested ? '' : await resolveRagBlock(message, useRag)
      const profileBlock = clearRequested ? '' : await getProfilePrompt(userId)

      const systemPrompt = clearRequested
        ? `${basePrompt}\n系统提示：用户本轮明确要求清除其长期画像，系统已执行清除。请先用一句话确认已清除，再继续回答用户的其他需求。`
        : `${basePrompt}${profileBlock}${CAPABILITY_HINT}${ragBlock}`

      // 3. 取当前会话历史，并按 token 预算裁剪
      const history = await getHistory(sessionId, MAX_HISTORY_MESSAGES)
      const contextMessages = trimHistory(history, MAX_HISTORY_TOKENS)

      // 高质量模式：先生成两个候选答案并评审，再把最终答案一次性推送
      if (judgeEnabled) {
        send('status', { stage: 'judging', message: '正在生成两个候选答案并评审…' })

        const judged = await generateTwoAndJudge({
          systemPrompt,
          userMessage: message,
          history: contextMessages,
        })

        if (!clientGone) {
          send('token', { token: judged.content })

          await appendMessages(sessionId, [
            new HumanMessage(message),
            new AIMessage(judged.content),
          ])

          send('done', {
            sessionId,
            finishReason: 'stop',
            judge: judged.judge,
          })

          logger.info('stream judge done', {
            sessionId,
            userId,
            role,
            winner: judged.judge.winner,
            scoreA: judged.judge.scoreA,
            scoreB: judged.judge.scoreB,
          })

          if (!clearRequested) collectProfile(userId, message, judged.content)
        }

        return
      }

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
        await appendMessages(sessionId, [
          new HumanMessage(message),
          new AIMessage(fullReply),
        ])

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

        // 非阻塞收集画像：清除轮跳过，否则又会把「清除画像」抽成新画像
        if (!clearRequested) collectProfile(userId, message, fullReply)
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