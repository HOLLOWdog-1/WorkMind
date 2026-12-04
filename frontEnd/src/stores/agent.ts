// Agent 接口模块：工具列表 / 示例任务 / 流式执行
import request, { BASE_URL, AUTH_HEADERS } from '@/request'
import { readSse } from '@/utils/sse'

export interface AgentTool {
  name: string
  label: string
  description: string
}

export interface AgentExample {
  id: string
  title: string
  task: string
}

/** 后端通过 SSE 推送的事件数据（不同事件字段不同，都是可选的） */
export interface AgentEventPayload {
  step?: number
  toolName?: string
  label?: string
  args?: Record<string, unknown>
  result?: string
  token?: string
  message?: string
}

/** 获取工具列表 */
export function listAgentTools() {
  return request({ url: '/agent/tools', method: 'get', timeout: 10000 })
}

/** 获取示例任务 */
export function listAgentExamples() {
  return request({ url: '/agent/examples', method: 'get', timeout: 10000 })
}

/**
 * 流式执行 Agent，事件类型：
 * tool_call / tool_result / token / done / error
 */
export async function runAgent({
  task,
  signal,
  onEvent,
}: {
  task: string
  signal?: AbortSignal
  onEvent: (event: string, data: AgentEventPayload) => void
}): Promise<void> {
  const response = await fetch(`${BASE_URL}/agent/run`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...AUTH_HEADERS,
    },
    body: JSON.stringify({ task }),
    signal,
  })

  if (!response.ok) {
    let detail = `请求失败（${response.status}）`
    try {
      const data = (await response.json()) as { error?: { message?: string } }
      detail = data?.error?.message || detail
    } catch {
      // 错误体不是 JSON，保留默认文案
    }
    throw new Error(detail)
  }

  await readSse(response, (event, data) => {
    onEvent(event, (data ?? {}) as AgentEventPayload)
  })
}