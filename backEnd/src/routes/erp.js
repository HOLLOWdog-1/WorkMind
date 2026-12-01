// ERP 路由：自然语言解析 + 审批流发起 + 状态轮询
import express from 'express'
import { detectFormType, parseExpense, parseLeave } from '../services/erp/parser.js'
import { startApproval, getApprovalTask } from '../services/erp/approval.js'
import { createHttpError } from '../middleware/index.js'

export const erpRouter = express.Router()

// 自然语言 → 结构化表单：自动判断报销 / 请假
erpRouter.post('/parse', async (req, res) => {
  const text = req.body?.text
  if (typeof text !== 'string' || text.trim() === '') {
    throw createHttpError(400, 'MISSING_TEXT', '缺少 text 参数')
  }

  const { formType } = await detectFormType(text)
  if (formType === 'other') {
    throw createHttpError(422, 'UNRECOGNIZED_APPROVAL', '没识别出报销或请假内容，请补充说明')
  }

  const formData = formType === 'expense' ? await parseExpense(text) : await parseLeave(text)
  res.json({ formType, formData })
})

// 发起审批：{ formType: 'expense' | 'leave', formData: {...} }
erpRouter.post('/approval', async (req, res) => {
  const { formType, formData } = req.body ?? {}

  if (formType !== 'expense' && formType !== 'leave') {
    throw createHttpError(400, 'INVALID_FORM_TYPE', 'formType 必须是 expense 或 leave')
  }
  if (!formData || typeof formData !== 'object' || Array.isArray(formData)) {
    throw createHttpError(400, 'MISSING_FORM_DATA', '缺少 formData')
  }

  // 立即返回任务快照，前端拿 id 轮询
  res.status(201).json({ task: await startApproval(formType, formData) })
})

// 审批状态查询（前端每 5s 轮询，直到 status 不再是 running）
erpRouter.get('/approval/:id', async (req, res) => {
  const task = await getApprovalTask(req.params.id)
  if (!task) {
    throw createHttpError(404, 'APPROVAL_NOT_FOUND', '审批任务不存在')
  }
  res.json({ task })
})