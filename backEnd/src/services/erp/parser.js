// server/src/services/erp/parser.js
// 自然语言 → 结构化表单：用结构化输出解析用户的口语化描述
import { z } from 'zod'
import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { createChatModel } from '../model.js'

const ExpenseSchema = z.object({
  type: z.enum(['travel', 'meal', 'office', 'training', 'other'])
    .describe('费用类型：travel=差旅, meal=餐饮, office=办公用品, training=培训, other=其他'),
  items: z.array(z.object({
    name:   z.string().describe('费用项目名称，如"高铁票""住宿费"'),
    amount: z.number().describe('金额，单位：元'),
    date:   z.string().optional().describe('发生日期，格式 YYYY-MM-DD'),
    note:   z.string().optional().describe('备注'),
  })).describe('费用明细列表'),
  totalAmount: z.number().describe('总金额，单位：元'),
  reason:   z.string().describe('报销事由，20字以内'),
  dept:     z.string().optional().describe('报销部门'),
  // 异常检测
  warnings: z.array(z.string()).default([])
    .describe('发现的异常或需要注意的地方，如金额超标、信息不全等'),
})

// ── 请假申请解析 ──────────────────────────────────────────────
const LeaveSchema = z.object({
  type: z.enum(['annual', 'personal', 'sick', 'compensatory', 'marriage', 'maternity'])
    .describe('假期类型：annual=年假, personal=事假, sick=病假, compensatory=调休, marriage=婚假, maternity=产假'),
  startDate: z.string().describe('开始日期，格式 YYYY-MM-DD'),
  endDate:   z.string().describe('结束日期，格式 YYYY-MM-DD'),
  days:      z.number().describe('请假天数（自然日）'),
  workdays:  z.number().describe('工作日天数（排除周末）'),
  reason:    z.string().describe('请假原因，30字以内'),
  // 额外信息
  emergencyContact: z.string().optional().describe('紧急联系人（如果提到）'),
  warnings: z.array(z.string()).default([])
    .describe('需要注意的地方，如超过年假余额、需要双重审批等'),
})

// ── 报销合规规则：替换成公司真实限额即可 ──────────────────────
const EXPENSE_RULES = {
  travel:   { singleLimit: 5000, totalLimit: 20000 },
  meal:     { singleLimit: 800,  totalLimit: 3000 },
  office:   { singleLimit: 2000, totalLimit: 5000 },
  training: { singleLimit: 6000, totalLimit: 15000 },
  other:    { singleLimit: 1000, totalLimit: 3000 },
}

// ── 合规审查结果 ──────────────────────────────────────────────
const ComplianceSchema = z.object({
  passed: z.boolean().describe('是否合规'),
  level: z.enum(['ok', 'warning', 'violation']).describe('合规等级'),
  issues: z.array(z.string()).describe('发现的问题'),
  suggestion: z.string().describe('修改建议'),
})

const model = createChatModel({ temperature: 0 })
const expenseChain = model.withStructuredOutput(ExpenseSchema, { name: 'expense' })
const leaveChain = model.withStructuredOutput(LeaveSchema, { name: 'leave' })
const complianceChain = model.withStructuredOutput(ComplianceSchema, { name: 'compliance' })

const IntentSchema = z.object({
  formType: z.enum(['expense', 'leave', 'other'])
    .describe('expense=报销, leave=请假, other=都不是'),
})
const intentChain = model.withStructuredOutput(IntentSchema, { name: 'form_type' })

/** 判断描述属于报销、请假还是其他 */
export function detectFormType(text) {
  return intentChain.invoke([
    new SystemMessage(
      '判断用户的描述是在发起报销（费用、发票、差旅、餐饮、办公用品等）还是请假（假期、起止日期、天数等）；都不像时选 other。',
    ),
    new HumanMessage(text),
  ])
}

function today() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
}

/** 报销金额合规审查 */
export function reviewExpenseCompliance(text) {
  return complianceChain.invoke([
    new SystemMessage(
      `你是报销审核员。依据以下规则审查用户的报销描述，指出金额超限和信息缺失：\n${JSON.stringify(EXPENSE_RULES)}`,
    ),
    new HumanMessage(text),
  ])
}

/** 报销单据结构化输出 */
export function parseExpense(text) {
  return expenseChain.invoke([
    new SystemMessage(
      `把描述提取成报销单。金额只填数字，totalAmount 等于明细之和。日期用 YYYY-MM-DD（今天是 ${today()}）；"上周五""昨天"等相对日期必须换算成具体日期，不能当作缺失。缺失信息写入 warnings。`,
    ),
    new HumanMessage(text),
  ])
}

/** 请假条结构化输出 */
export function parseLeave(text) {
  return leaveChain.invoke([
    new SystemMessage(
      `把描述提取成请假单。日期用 YYYY-MM-DD（今天是 ${today()}，相对日期自行换算），days 为自然日，workdays 排除周末。用户明确提到的假期类型（年假/事假/病假/调休/婚假/产假）必须采用，不要擅自改成其他类型。缺失信息写入 warnings。`,
    ),
    new HumanMessage(text),
  ])
}