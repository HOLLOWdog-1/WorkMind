// server/src/services/erp/approval.js
// Multi-Agent 审批流：多个 Agent 扮演不同角色，模拟企业审批过程
// 每个 Agent 都有自己的角色定位和审批视角，会相互对话
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { createChatModel } from '../model.js'
import { HumanMessage, AIMessage, SystemMessage } from '@langchain/core/messages'
import { logger } from '../../utils/logger.js'
import {
  saveApprovalTask,
  getApprovalTask as repoGetApprovalTask,
} from '../../repositories/approvalRepo.js'

const model = createChatModel({ temperature: 0.3 })

// ── 审批角色定义 ──────────────────────────────────────────────
export const APPROVAL_ROLES = {
  applicant: {
    id:    'applicant',
    name:  '申请人',
    icon:  '👤',
    color: '#4f46e5',
    desc:  '提交申请，回答审批人的问题',
  },
  manager: {
    id:    'manager',
    name:  '直属主管',
    icon:  '👔',
    color: '#0891b2',
    desc:  '审核申请合理性，确认业务必要性',
  },
  finance: {
    id:    'finance',
    name:  '财务专员',
    icon:  '💰',
    color: '#059669',
    desc:  '审核费用合规性，确认金额和票据',
  },
  hr: {
    id:    'hr',
    name:  'HR 专员',
    icon:  '📋',
    color: '#d97706',
    desc:  '审核假期政策合规性，确认余额',
  },
  director: {
    id:    'director',
    name:  '部门总监',
    icon:  '🏢',
    color: '#dc2626',
    desc:  '大额报销或长期请假时的最终审批',
  },
}

function getRoleSystem(roleId, formData, formType) {
  const formJson = JSON.stringify(formData, null, 2)

  const systems = {
    applicant: `你是${formData.applicantName || '小王'}，正在提交${formType === 'expense' ? '报销' : '请假'}申请。
申请内容：${formJson}
要求：简洁回答审批人的问题，提供必要的说明。语气自然，像真实对话。不超过60字。`,

    manager: `你是直属主管，正在审核下属的${formType === 'expense' ? '报销' : '请假'}申请。
申请内容：${formJson}
你的职责：
1. 判断这次${formType === 'expense' ? '报销是否有业务必要性' : '请假是否影响团队工作'}
2. 金额或时间是否合理
3. 可以提问补充信息，然后给出批准/驳回/要求补充的意见
4. 语气严肃专业，像真实的主管。不超过80字。`,

    finance: `你是财务专员，负责审核报销合规性。
申请内容：${formJson}
公司规定：
- 差旅：酒店每晚不超过800元，机票必须经济舱
- 餐饮：每次不超过500元
- 单笔超过3000元需附发票扫描件
你的职责：检查是否合规，发现问题要指出。不超过80字。`,

    hr: `你是 HR 专员，负责审核请假合规性。
申请内容：${formJson}
假期规定：
- 年假：入职满1年后享有5天，每多1年增加1天，最多15天
- 事假：每年最多10天，超过3天影响年终绩效
- 病假：需提供医院证明
- 婚假：3天，需提供结婚证
你的职责：核实假期余额和规定。不超过80字。`,

    // 手册修正：总监分支不走「追问→回答→决定」流程（见 runApproverTurn 的
    // roleId !== 'director' 条件），若总监只反问未下结论，反问会被当最终决定，
    // 又因不含驳回关键词而被 isApproved 误记为「批准」。这里在提示词层面
    // 强制要求末尾给出明确结论，不改判定逻辑本身
    director: `你是部门总监，只处理大额报销（>5000元）或长假（>5工作日）。
申请内容：${formJson}
你态度严格但公正，关注业务合理性和成本控制。
最终给出明确的批准或驳回，并说明理由。不超过100字。
无论是否有疑问，必须在回复末尾明确给出『批准』或『驳回』结论。`,
  }

  return systems[roleId] || systems.manager
}

// ── 审批结论 ──────────────────────────────────────────────────
const DecisionSchema = z.object({
  approved: z.boolean().describe('是否通过'),
  comment: z.string().describe('审批意见，80 字以内'),
})

const decisionChain = model.withStructuredOutput(DecisionSchema, { name: 'approval_decision' })

// 每步变更后落库；持久化失败不影响审批流程，只记日志
async function persist(task) {
  try {
    await saveApprovalTask(task.id, task)
  } catch (error) {
    logger.warn('approval persist failed', { id: task.id, error: error?.message })
  }
}

/**
 * 按申请内容规划审批链
 * 报销：主管 → 财务（>1000） → 总监（>5000）
 * 请假：主管 → HR（>3 天） → 总监（>5 个工作日）
 */
export function planApproval(formType, formData = {}) {
  const roles = ['manager']
  const amount = Number(formData.totalAmount) || 0
  const days = Number(formData.days) || 0
  const workdays = Number(formData.workdays) || 0

  if (formType === 'expense') {
    if (amount > 1000) roles.push('finance')
    if (amount > 5000) roles.push('director')
  } else {
    if (days > 3) roles.push('hr')
    if (workdays > 5) roles.push('director')
  }

  return roles
}

function createNodes(roleIds) {
  return roleIds.map((id) => {
    const role = APPROVAL_ROLES[id]
    return {
      id: role.id,
      name: role.name,
      icon: role.icon,
      color: role.color,
      desc: role.desc,
      status: 'pending', // pending | reviewing | approved | rejected | skipped
      comment: '',
      decidedAt: null,
    }
  })
}

// 链式执行：前一个通过才进入下一个，任一驳回立即终止
async function runApprovalTask(task) {
  const previous = []

  try {
    for (let index = 0; index < task.nodes.length; index++) {
      const node = task.nodes[index]
      task.currentStep = index
      node.status = 'reviewing'
      task.updatedAt = Date.now()
      await persist(task)

      const context = previous.length
        ? `\n前序审批意见：\n${previous.map((item) => `${item.name}：${item.comment}`).join('\n')}`
        : ''

      const decision = await decisionChain.invoke([
        new SystemMessage(
          `${getRoleSystem(node.id, task.formData, task.formType)}\n请给出明确审批结论。${context}`,
        ),
        new HumanMessage(`请审批这份${task.formType === 'expense' ? '报销' : '请假'}申请。`),
      ])

      node.status = decision.approved ? 'approved' : 'rejected'
      node.comment = decision.comment || (decision.approved ? '同意' : '不同意')
      node.decidedAt = Date.now()
      previous.push({ name: node.name, comment: node.comment })
      await persist(task)

      if (!decision.approved) {
        task.nodes.slice(index + 1).forEach((rest) => {
          rest.status = 'skipped'
        })
        task.status = 'rejected'
        task.result = 'rejected'
        task.updatedAt = Date.now()
        return
      }
    }

    task.status = 'approved'
    task.result = 'approved'
  } catch (error) {
    logger.error('approval task failed', { id: task.id, error: error?.message })

    const node = task.nodes[task.currentStep]
    if (node) {
      node.status = 'rejected'
      node.comment = `审批异常：${error?.message || '未知错误'}`
      node.decidedAt = Date.now()
    }
    task.nodes.slice(task.currentStep + 1).forEach((rest) => {
      rest.status = 'skipped'
    })
    task.status = 'rejected'
    task.result = 'rejected'
  } finally {
    task.updatedAt = Date.now()
    await persist(task)
  }
}

/**
 * 发起审批任务，立即返回任务快照，审批链在后台执行
 * @param {'expense'|'leave'} formType
 * @param {Object} formData 结构化申请内容
 */
export async function startApproval(formType, formData) {
  const task = {
    id: randomUUID(),
    formType,
    formData,
    status: 'running', // running | approved | rejected
    result: null,      // null | approved | rejected
    currentStep: 0,
    nodes: createNodes(planApproval(formType, formData)),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }

  await saveApprovalTask(task.id, task)
  runApprovalTask(task) // 后台执行，不阻塞接口返回
  return task
}

/** 查询审批任务（含全部节点和审批内容），供前端轮询 */
export function getApprovalTask(id) {
  return repoGetApprovalTask(id)
}