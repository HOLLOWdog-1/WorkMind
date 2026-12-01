// 用户画像：按 userId 存在数据库 profiles 表中，跨会话共享
// 收集是 fire-and-forget 的：只读写数据库 + 单独调用一次模型，不参与对话主流程
import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { chatModel } from './model.js'
import { logger } from '../utils/logger.js'
import {
  getProfile as repoGetProfile,
  upsertProfile,
  deleteProfile as repoDeleteProfile,
} from '../repositories/profileRepo.js'

// 正在抽取画像的用户，避免同一用户短时间内堆积多次抽取请求
const pending = new Set()

// userId -> 上次抽取时间戳（毫秒），用于频率节流
const lastCollected = new Map()

const MAX_ITEMS = 20           // 每个列表最多保留的条数，超出丢最早的
const MAX_MERGE_CHARS = 1200   // 单轮对话送给抽取器的最大字符数
const MIN_MESSAGE_LENGTH = 12  // 短于此长度的消息大概率是寒暄，直接跳过
const COOLDOWN_MS = 30_000     // 同一用户 30s 内最多抽取一次
const ANONYMOUS = 'anonymous'

function emptyProfile(userId) {
  return {
    userId,
    summary: '',
    interests: [],
    preferences: [],
    facts: [],
    updatedAt: null,
  }
}

/** 读取画像，供对话前拼 system prompt 和调试接口使用 */
export function getProfile(userId) {
  return repoGetProfile(userId)
}

/** 删除用户画像，返回是否真的删除过 */
export async function deleteProfile(userId) {
  // 同时清掉节流记录，否则删除后 30s 内无法重新收集
  lastCollected.delete(userId)
  pending.delete(userId)
  return repoDeleteProfile(userId)
}

// 意图识别只做保守的规则匹配，宁可漏判也不能误删
const CLEAR_ACTION = /(清除|删除|删掉|清空|重置|忘掉|忘记)/
const CLEAR_TARGET = /(画像|记忆|个人资料|个人信息|偏好|关于我的|我的数据|我的信息)/
// 「忘掉我」「不要记住我」这类整句表达，避免把「忘记我上次说过什么」误判成删除
const CLEAR_SELF = /^(请|麻烦)?\s*(忘掉|忘记|清除|删除)我(的)?(所有)?(信息|数据|记忆|画像)?\s*(吧|。|！|!)?$/
const DO_NOT_REMEMBER = /(不要|别|不用)再?(记住|记得)我/
// 疑问句是询问怎么删，不是指令
const QUESTION_HINT = /(怎么|如何|为什么|是否|能不能|可以吗|要不要)/
const IMPERATIVE_HINT = /(请|帮我|替我|立即|马上|现在)/

/**
 * 判断用户是否在要求清除自己的画像
 * 保守策略：动作词 + 对象词同时出现，且排除「如何清除画像」这类询问
 */
export function isClearProfileIntent(message) {
  if (typeof message !== 'string') return false

  const text = message.trim()
  // 「不要记住我」没有动作词，单独放行
  const doNotRemember = DO_NOT_REMEMBER.test(text)
  if (!doNotRemember && !CLEAR_ACTION.test(text)) return false
  if (!doNotRemember && !CLEAR_TARGET.test(text) && !CLEAR_SELF.test(text)) return false

  if (QUESTION_HINT.test(text) && !IMPERATIVE_HINT.test(text)) return false

  return true
}

/**
 * 生成要拼进 system prompt 的画像片段
 * 没有画像时返回空字符串，调用方直接拼接即可
 */
export async function getProfilePrompt(userId) {
  const profile = await repoGetProfile(userId)
  if (!profile) return ''

  const lines = []
  if (profile.summary) lines.push(`用户概述：${profile.summary}`)
  if (profile.interests?.length) lines.push(`关注领域：${profile.interests.join('、')}`)
  if (profile.preferences?.length) lines.push(`回答偏好：${profile.preferences.join('、')}`)
  if (profile.facts?.length) lines.push(`已知事实：${profile.facts.join('；')}`)
  if (lines.length === 0) return ''

  return [
    '',
    '以下是该用户的长期画像，请据此调整回答的角度和详略（自然地使用，不要向用户复述画像内容）：',
    ...lines,
  ].join('\n')
}

/**
 * 非阻塞收集画像：调用方不需要 await，内部吞掉所有异常
 * @param {string} userId
 * @param {string} userMessage 本轮用户输入
 * @param {string} assistantReply 本轮助手回复
 */
export function collectProfile(userId, userMessage, assistantReply) {
  if (!userId || userId === ANONYMOUS) return

  // 1. 本地预判：太短的消息大概率是「你好」「继续」这类，不值得花一次模型调用
  if (typeof userMessage !== 'string' || userMessage.trim().length < MIN_MESSAGE_LENGTH) return

  // 2. 上一轮还没抽完，跳过，避免请求堆积
  if (pending.has(userId)) return

  // 3. 频率节流：同一用户 30s 内只抽一次
  const now = Date.now()
  if (now - (lastCollected.get(userId) ?? 0) < COOLDOWN_MS) return
  lastCollected.set(userId, now)

  pending.add(userId)
  // setImmediate：把抽取推到当前事件循环之后，绝不阻塞对话响应
  setImmediate(async () => {
    try {
      await extractAndMerge(userId, userMessage, assistantReply)
    } catch (error) {
      // 画像失败不能影响任何业务，只记日志
      logger.warn('profile extract failed', { userId, error: error?.message })
    } finally {
      pending.delete(userId)
    }
  })
}

/** 从模型返回的文本里抠出 JSON（兼容 ```json 包裹和前后废话） */
function parseJson(text) {
  if (typeof text !== 'string') return null

  const cleaned = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim()

  try {
    return JSON.parse(cleaned)
  } catch {
    // 继续尝试截取第一个 { 到最后一个 }
  }

  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(cleaned.slice(start, end + 1))
    } catch {
      return null
    }
  }
  return null
}

/** 归一化键：忽略空白、大小写和结尾标点，用于精确去重和 outdated 匹配 */
function keyOf(value) {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[。；;，,、.!！?？]+$/, '')
}

/**
 * 合并列表：
 * 1. 先删掉模型标记为过时/冲突的旧条目
 * 2. 再追加新条目（精确去重）
 * 3. 限制总长度
 */
function mergeList(previous = [], next, outdated = []) {
  const removed = new Set(outdated.map(keyOf))
  const merged = []
  const seen = new Set()

  for (const item of previous) {
    const key = keyOf(item)
    if (!key || removed.has(key) || seen.has(key)) continue
    seen.add(key)
    merged.push(item)
  }

  for (const item of Array.isArray(next) ? next : []) {
    const value = String(item).trim()
    const key = keyOf(value)
    if (!key || seen.has(key)) continue
    seen.add(key)
    merged.push(value)
  }

  return merged.slice(-MAX_ITEMS)
}

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

const EXTRACT_SYSTEM = '你是用户画像抽取器，只输出合法 JSON，不输出解释、markdown 或任何其他内容。'

function buildExtractPrompt(profile, userMessage, assistantReply) {
  return `根据「已有画像」和「最新一轮对话」，更新用户的长期画像。

只输出如下 JSON：
{"summary":"融合新旧信息后的一句话用户概述","interests":["新增的关注领域"],"preferences":["新增的回答偏好"],"facts":["新增的稳定事实"],"outdated":["已有画像中已过时或被替代的条目原文"]}

规则：
- 只记录稳定、可复用、用户明确表达过的信息（职业、技术栈、项目、长期目标、表达偏好等）
- 不要记录一次性问题本身，不要复述助手的话，不要编造
- 与「已有画像」语义重复的信息不要重复输出；已有信息仍然有效就不要输出
- 用户说法与旧条目冲突时（例如转岗、换技术栈），把旧条目原文放进 outdated
- outdated 只能填「已有画像」里出现过的原文，不要放新信息
- summary 要把新旧信息融合成一句，不要丢掉仍然有效的内容
- 没有新信息就返回空字符串或空数组
- 每条不超过 30 字

已有画像：
${JSON.stringify({
    summary: profile.summary,
    interests: profile.interests,
    preferences: profile.preferences,
    facts: profile.facts,
  })}

最新一轮对话：
用户：${userMessage.slice(0, MAX_MERGE_CHARS)}
助手：${assistantReply.slice(0, MAX_MERGE_CHARS)}`
}

async function extractAndMerge(userId, userMessage, assistantReply) {
  const current = (await repoGetProfile(userId)) ?? emptyProfile(userId)

  const result = await chatModel.invoke([
    new SystemMessage(EXTRACT_SYSTEM),
    new HumanMessage(buildExtractPrompt(current, userMessage, assistantReply)),
  ])

  const parsed = parseJson(result.content)
  if (!parsed) {
    logger.warn('profile extract unparsable', { userId })
    return
  }

  // 模型标记为过时/冲突的旧条目，从三个列表里一并移除
  const outdated = Array.isArray(parsed.outdated) ? parsed.outdated : []

  const merged = {
    userId,
    summary: normalizeText(parsed.summary) || current.summary,
    interests: mergeList(current.interests, parsed.interests, outdated),
    preferences: mergeList(current.preferences, parsed.preferences, outdated),
    facts: mergeList(current.facts, parsed.facts, outdated),
    updatedAt: new Date().toISOString(),
  }

  // 没有任何有效信息就不写入，避免无意义的空画像
  if (
    !merged.summary &&
    merged.interests.length === 0 &&
    merged.preferences.length === 0 &&
    merged.facts.length === 0
  ) {
    return
  }

  await upsertProfile(userId, merged)
  logger.info('profile updated', {
    userId,
    interests: merged.interests.length,
    preferences: merged.preferences.length,
    facts: merged.facts.length,
    outdated: outdated.length,
  })
}