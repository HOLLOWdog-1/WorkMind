import request, { BASE_URL, AUTH_HEADERS } from '@/request'

/**
 * 简单对话（一次性返回）
 * @param {Object} body 请求参数，例如 { message: "你好", promptId: 'builtin-fast-answer', judge: true }
 * @param {Object} [config] 额外的请求配置
 */
export function easyChat(body, config = {}) {
  return request({
    url: '/chat/easyChat',
    method: 'post',
    body,
    // 全局超时为 10s，AI 生成可能更慢，这里单独放宽到 60s
    timeout: 60000,
    ...config,
  })
}

// ── Prompt 管理 ────────────────────────────────────────────────

/** 获取全部 prompt（内置 + 自定义） */
export function listPrompts() {
  return request({ url: '/chat/prompts', method: 'get', timeout: 10000 })
}

/** 新建自定义 prompt */
export function createPrompt(body) {
  return request({ url: '/chat/prompts', method: 'post', body, timeout: 10000 })
}

/** 删除自定义 prompt（内置的会被后端拒绝） */
export function deletePrompt(id) {
  return request({
    url: `/chat/prompts/${encodeURIComponent(id)}`,
    method: 'delete',
    timeout: 10000,
  })
}

/**
 * 解析一个 SSE 事件块（形如 "event: token\ndata: {...}"）
 * @param {string} block
 * @returns {{ event: string, data: any } | null}
 */
function parseSseBlock(block) {
  let event = 'message'
  const dataLines = []

  for (const line of block.split('\n')) {
    // 空行和以 ":" 开头的注释行（心跳 ping）直接跳过
    if (!line || line.startsWith(':')) continue

    const colonIndex = line.indexOf(':')
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex)
    let value = colonIndex === -1 ? '' : line.slice(colonIndex + 1)
    if (value.startsWith(' ')) value = value.slice(1)

    if (field === 'event') event = value
    else if (field === 'data') dataLines.push(value)
  }

  if (dataLines.length === 0) return null

  const raw = dataLines.join('\n')
  try {
    return { event, data: JSON.parse(raw) }
  } catch {
    return { event, data: raw }
  }
}

/**
 * 流式对话：fetch + ReadableStream 解析 SSE
 * axios 读不到增量响应，所以这里不复用 request 实例
 *
 * @param {Object}   options
 * @param {string}   options.message     用户消息
 * @param {string}   [options.sessionId] 会话 ID，用于后端拼接历史
 * @param {string}   [options.role]      角色预设：default | tech | hr | legal
 * @param {string}   [options.userId]    用户 ID，用于画像
 * @param {string}   [options.promptId]  选中的 prompt ID，不传则用通用角色
 * @param {boolean}  [options.judge]     高质量模式：双答案生成 + 评审
 * @param {boolean}  [options.useRag]    是否检索知识库并注入上下文
 * @param {AbortSignal} [options.signal] 传 AbortController.signal 可中途停止
 * @param {(token: string) => void} [options.onToken] 每收到一个片段回调
 * @param {(data: Object) => void}  [options.onStatus] 阶段状态（如评审中）
 * @param {(data: Object) => void}  [options.onDone]  生成完成回调，含 usage / judge
 * @param {(data: Object) => void}  [options.onError] 服务端推送的错误事件
 * @returns {Promise<{ finished: boolean }>}
 */
export async function streamChat({
  message,
  sessionId = 'default',
  role = 'default',
  userId = 'anonymous',
  promptId,
  judge = false,
  useRag = false,
  signal,
  onToken,
  onStatus,
  onDone,
  onError,
} = {}) {
  const response = await fetch(`${BASE_URL}/chat/stream`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...AUTH_HEADERS,
    },
    body: JSON.stringify({ message, sessionId, role, userId, promptId, judge, useRag }),
    signal,
  })

  if (!response.ok) {
    let detail = `请求失败（${response.status}）`
    try {
      const data = await response.json()
      detail = data?.error?.message || detail
    } catch {
      // 错误体不是 JSON，保留默认文案
    }
    throw new Error(detail)
  }

  if (!response.body) {
    throw new Error('当前浏览器不支持流式响应')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let finished = false

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      // 统一换行符，兼容代理改写成 CRLF 的情况
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')

      let separatorIndex
      while ((separatorIndex = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, separatorIndex)
        buffer = buffer.slice(separatorIndex + 2)

        const parsed = parseSseBlock(block)
        if (!parsed) continue

        if (parsed.event === 'token') {
          onToken?.(parsed.data?.token ?? '')
        } else if (parsed.event === 'status') {
          onStatus?.(parsed.data)
        } else if (parsed.event === 'done') {
          finished = true
          onDone?.(parsed.data)
        } else if (parsed.event === 'error') {
          finished = true
          onError?.(parsed.data)
        }
      }
    }
  } finally {
    // 提前 abort 时释放 reader，避免流一直被占用
    reader.releaseLock?.()
  }

  return { finished }
}
