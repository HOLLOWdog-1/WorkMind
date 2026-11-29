// ERP 接口模块：自然语言解析 / 发起审批 / 轮询状态
import request from '@/request'

export type FormType = 'expense' | 'leave'
export type ApprovalNodeStatus = 'pending' | 'reviewing' | 'approved' | 'rejected' | 'skipped'

export interface ParsedForm {
  formType: FormType
  formData: Record<string, unknown>
}

export interface ApprovalNode {
  id: string
  name: string
  icon: string
  color: string
  desc: string
  status: ApprovalNodeStatus
  comment: string
  decidedAt: number | null
}

export interface ApprovalTask {
  id: string
  formType: FormType
  formData: Record<string, unknown>
  status: 'running' | 'approved' | 'rejected'
  result: 'approved' | 'rejected' | null
  currentStep: number
  nodes: ApprovalNode[]
  createdAt: number
  updatedAt: number
}

/** 自然语言解析：后端自动判断报销 / 请假 */
export function parseForm(text: string) {
  return request({ url: '/erp/parse', method: 'post', body: { text }, timeout: 60000 })
}

/** 发起审批 */
export function startApproval(formType: FormType, formData: Record<string, unknown>) {
  return request({
    url: '/erp/approval',
    method: 'post',
    body: { formType, formData },
    timeout: 30000,
  })
}

/** 查询审批任务（前端每 5s 轮询） */
export function getApproval(id: string) {
  return request({ url: `/erp/approval/${encodeURIComponent(id)}`, method: 'get', timeout: 10000 })
}