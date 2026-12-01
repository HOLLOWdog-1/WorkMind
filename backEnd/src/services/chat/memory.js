// server/src/services/chat/memory.js
// 门面：纯函数（截断/画像转文本/画像提取）留在本文件
// 数据存取委托给 repositories —— 调用方 import 路径不变
import { chatModel } from '../model.js'
import {
  getHistory as repoGetHistory,
  clearHistory as repoClearHistory,
  listSessions as repoListSessions,
} from '../../repositories/sessionRepo.js'
import {
  getProfile as repoGetProfile,
  upsertProfile,
  deleteProfile as repoDeleteProfile,
} from '../../repositories/profileRepo.js'

// ── Token 估算（纯函数，不变）─────────────────────────────────
function estTokens(text = '') {
  const cn = (text.match(/[\u4e00-\u9fff]/g) || []).length
  return Math.ceil(cn * 0.6 + (text.length - cn) * 0.25)
}

// ── Token 感知截取（纯函数，不变）─────────────────────────────
export function trimHistory(history, maxTokens = 2000) {
  const result = []
  let total = 0
  for (let i = history.length - 1; i >= 0; i--) {
    const t = estTokens(history[i].content || '')
    if (total + t > maxTokens) break
    result.unshift(history[i])
    total += t
  }
  return result
}

// ── 画像转 system 片段（纯函数，不变）─────────────────────────
export function profileToContext(profile) {
  if (!profile || !Object.keys(profile).length) return ''
  const parts = []
  if (profile.name)         parts.push(`用户姓名：${profile.name}`)
  if (profile.dept)         parts.push(`部门：${profile.dept}`)
  if (profile.techLevel)    parts.push(`技术水平：${profile.techLevel}`)
  if (profile.primaryStack?.length)
    parts.push(`技术栈：${profile.primaryStack.join(', ')}`)
  if (profile.currentGoal)  parts.push(`当前目标：${profile.currentGoal}`)
  if (profile.prefersShort) parts.push('偏好简短回答')
  if (profile.prefersCode)  parts.push('偏好带代码示例的回答')
  return parts.length ? `\n\n用户背景：\n${parts.map(p => `- ${p}`).join('\n')}` : ''
}

// ── 数据存取：改为 async（调用方必须 await）───────────────────
export function getHistory(sessionId)   { return repoGetHistory(sessionId) }
export function clearHistory(sessionId) { return repoClearHistory(sessionId) }
export function listSessions(userId)    { return repoListSessions(userId) }
export function getProfile(userId)      { return repoGetProfile(userId) }
export function deleteProfile(userId)   { return repoDeleteProfile(userId) }

// ── 画像提取：逻辑不变，读写改异步 ────────────────────────────
export async function extractAndUpdateProfile(userId, userMsg, aiReply) {
  try {
    const current = await getProfile(userId)

    const extractModel = chatModel.withStructuredOutput({
      type: 'object',
      properties: {
        hasInfo: { type: 'boolean' },
        name:    { type: 'string' },
        dept:    { type: 'string' },
        techLevel: { type: 'string', enum: ['初级', '中级', '高级', '架构师'] },
        primaryStack: { type: 'array', items: { type: 'string' } },
        currentGoal:  { type: 'string' },
        prefersShort: { type: 'boolean' },
        prefersCode:  { type: 'boolean' },
      },
      required: ['hasInfo'],
    })

    const result = await extractModel.invoke([
      {
        role: 'system',
        content: `从对话中提取用户信息，只填写有明确依据的字段。
当前已知画像：${JSON.stringify(current)}
如果没有新信息，hasInfo 返回 false。`,
      },
      {
        role: 'user',
        content: `用户说：${userMsg}\nAI回复：${aiReply.slice(0, 200)}`,
      },
    ])

    if (!result.hasInfo) return

    const updated = { ...current }
    if (result.name)        updated.name = result.name
    if (result.dept)        updated.dept = result.dept
    if (result.techLevel)   updated.techLevel = result.techLevel
    if (result.currentGoal) updated.currentGoal = result.currentGoal
    if (result.prefersShort !== undefined) updated.prefersShort = result.prefersShort
    if (result.prefersCode  !== undefined) updated.prefersCode  = result.prefersCode
    if (result.primaryStack?.length) {
      updated.primaryStack = [...new Set([...(current.primaryStack || []), ...result.primaryStack])]
    }

    await upsertProfile(userId, updated)
  } catch {
    // 画像提取失败不影响主流程
  }
}