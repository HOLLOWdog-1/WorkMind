// 工作流接口模块：模板列表 / SSE 启动 / 人工审核后恢复
import request, { BASE_URL, AUTH_HEADERS } from '@/request'
import { readSse } from '@/utils/sse'

export interface WorkflowTemplate {
  id: string
  name: string
  description: string
  steps: string[]
}

export interface WorkflowEventPayload {
  node?: string
  label?: string
  status?: string
  token?: string
  threadId?: string
  next?: string[]
  state?: Record<string, unknown>
  message?: string
}

/** 获取所有工作流模板 */
export function listWorkflowTemplates() {
  return request({ url: '/workflow/templates', method: 'get', timeout: 10000 })
}

async function streamWorkflow(
  url: string,
  body: Record<string, unknown>,
  {
    signal,
    onEvent,
  }: {
    signal?: AbortSignal
    onEvent: (event: string, data: WorkflowEventPayload) => void
  },
): Promise<void> {
  const response = await fetch(`${BASE_URL}${url}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...AUTH_HEADERS,
    },
    body: JSON.stringify(body),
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
    onEvent(event, (data ?? {}) as WorkflowEventPayload)
  })
}

/** 启动工作流 */
export function startWorkflow({
  type,
  input,
  signal,
  onEvent,
}: {
  type: string
  input: Record<string, string>
  signal?: AbortSignal
  onEvent: (event: string, data: WorkflowEventPayload) => void
}) {
  return streamWorkflow('/workflow/start/stream', { type, input }, { signal, onEvent })
}

/** 人工审核后带反馈恢复执行 */
export function resumeWorkflow({
  type,
  threadId,
  feedback,
  signal,
  onEvent,
}: {
  type: string
  threadId: string
  feedback: string
  signal?: AbortSignal
  onEvent: (event: string, data: WorkflowEventPayload) => void
}) {
  return streamWorkflow('/workflow/resume/stream', { type, threadId, feedback }, { signal, onEvent })
}