// SSE 解析工具：fetch 读不到增量响应，需要手动按 \n\n 切分事件块
export interface ParsedSseEvent {
  event: string
  data: unknown
}

/** 解析单个 SSE 事件块（形如 "event: token\ndata: {...}"） */
export function parseSseBlock(block: string): ParsedSseEvent | null {
  let event = 'message'
  const dataLines: string[] = []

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

/** 持续读取 SSE 响应流，每收到一个事件回调一次 */
export async function readSse(
  response: Response,
  onEvent: (event: string, data: unknown) => void,
): Promise<void> {
  if (!response.body) throw new Error('当前浏览器不支持流式响应')

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      // 统一换行符，兼容代理改写成 CRLF 的情况
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')

      let separatorIndex: number
      while ((separatorIndex = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, separatorIndex)
        buffer = buffer.slice(separatorIndex + 2)

        const parsed = parseSseBlock(block)
        if (parsed) onEvent(parsed.event, parsed.data)
      }
    }
  } finally {
    // 提前 abort 时释放 reader，避免流一直被占用
    reader.releaseLock?.()
  }
}