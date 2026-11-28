// 双答案生成 + 横向评分：同一个模型生成两个候选答案，再由同一个模型当裁判选优
// 生成阶段并发执行，评分阶段是第三次调用，总计 3 次模型调用
import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { createChatModel } from './model.js'
import { logger } from '../utils/logger.js'

// 候选 A：低温度，稳健、保守
const candidateModelA = createChatModel({ temperature: 0.3 })
// 候选 B：高温度，发散、表达更多样
const candidateModelB = createChatModel({ temperature: 0.9 })
// 裁判：温度 0，保证评分稳定
const judgeModel = createChatModel({ temperature: 0 })

const MAX_JUDGE_ANSWER_CHARS = 3000

function messageText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('')
  }
  return ''
}

/** 从模型输出里抠 JSON，兼容 ```json 包裹和前后废话 */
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

function clampScore(value) {
  const score = Number(value)
  if (!Number.isFinite(score)) return 0
  return Math.max(0, Math.min(100, Math.round(score)))
}

const JUDGE_SYSTEM = '你是严格的答案评审，只输出合法 JSON，不输出解释、markdown 或任何其他内容。'

function buildJudgePrompt(question, answerA, answerB) {
  return `请根据用户问题，对两个候选答案做横向比较，选出更好的一个。

评分维度（各占 25 分）：
1. 准确性：事实、代码、逻辑是否正确
2. 完整性：是否覆盖问题的关键点
3. 直接性：是否直接解决用户的问题，而不是绕圈子
4. 可读性：结构是否清晰、表达是否简洁

只输出如下 JSON：
{"winner":"A"|"B"|"tie","scoreA":0,"scoreB":0,"reason":"不超过 40 字的比较理由"}

规则：
- 优先选择更准确、更直接解决用户问题的答案
- 内容更长不等于更好，冗长、跑题、重复要扣分
- 两个答案质量接近时输出 tie
- scoreA / scoreB 为 0-100 的整数

用户问题：
${question}

候选答案 A：
${answerA.slice(0, MAX_JUDGE_ANSWER_CHARS)}

候选答案 B：
${answerB.slice(0, MAX_JUDGE_ANSWER_CHARS)}`
}

async function judgeAnswers(question, answerA, answerB) {
  try {
    const result = await judgeModel.invoke([
      new SystemMessage(JUDGE_SYSTEM),
      new HumanMessage(buildJudgePrompt(question, answerA, answerB)),
    ])

    const parsed = parseJson(result.content)
    if (!parsed) {
      logger.warn('judge unparsable, fallback to candidate A')
      return { winner: 'A', scoreA: 0, scoreB: 0, reason: '评审结果解析失败，回退到稳健候选 A', fallback: true }
    }

    const winner = ['A', 'B', 'tie'].includes(parsed.winner) ? parsed.winner : 'A'
    return {
      winner,
      scoreA: clampScore(parsed.scoreA),
      scoreB: clampScore(parsed.scoreB),
      reason: typeof parsed.reason === 'string' ? parsed.reason.trim().slice(0, 120) : '',
    }
  } catch (error) {
    // 裁判失败不影响主流程：直接采用稳健候选 A
    logger.warn('judge failed, fallback to candidate A', { error: error?.message })
    return { winner: 'A', scoreA: 0, scoreB: 0, reason: '评审调用失败，回退到稳健候选 A', fallback: true }
  }
}

/**
 * 生成两个候选答案并评分，返回更优的那个
 * @param {Object}   options
 * @param {string}   options.systemPrompt 已拼好画像 / 能力说明的 system prompt
 * @param {string}   options.userMessage  用户问题
 * @param {Array}    [options.history]    会话历史（LangChain Message 数组）
 * @returns {Promise<{ content: string, judge: Object, candidates: { a: string, b: string } }>}
 */
export async function generateTwoAndJudge({ systemPrompt, userMessage, history = [] }) {
  const messages = [
    new SystemMessage(systemPrompt),
    ...history,
    new HumanMessage(userMessage),
  ]

  // 两个候选并发生成，互不影响
  const [resultA, resultB] = await Promise.allSettled([
    candidateModelA.invoke(messages),
    candidateModelB.invoke(messages),
  ])

  const textA = resultA.status === 'fulfilled' ? messageText(resultA.value) : ''
  const textB = resultB.status === 'fulfilled' ? messageText(resultB.value) : ''

  // 两个都失败才抛错，单个失败直接用另一个
  if (!textA && !textB) {
    const reason =
      resultA.status === 'rejected' ? resultA.reason : resultB.status === 'rejected' ? resultB.reason : null
    throw reason instanceof Error ? reason : new Error('两个候选答案均生成失败')
  }

  if (!textA) {
    return {
      content: textB,
      judge: { winner: 'B', scoreA: 0, scoreB: 100, reason: '候选 A 生成失败，直接采用 B' },
      candidates: { a: '', b: textB },
    }
  }
  if (!textB) {
    return {
      content: textA,
      judge: { winner: 'A', scoreA: 100, scoreB: 0, reason: '候选 B 生成失败，直接采用 A' },
      candidates: { a: textA, b: '' },
    }
  }

  const verdict = await judgeAnswers(userMessage, textA, textB)
  const content = verdict.winner === 'B' ? textB : textA

  return { content, judge: verdict, candidates: { a: textA, b: textB } }
}