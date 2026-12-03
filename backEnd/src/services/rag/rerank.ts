// server/src/services/rag/rerank.ts
/**
 * LLM 重排（rerank）
 *
 * 位置：向量召回 + BM25 召回 → RRF 融合之后，取最终 topK 之前。
 *
 * 为什么需要重排？
 *   召回阶段（向量/BM25）看的是"字面或语义相近"，追求的是别漏（高召回）；
 *   但排在前面的不一定真的回答了问题。重排让 LLM 读一遍问题和候选片段，
 *   直接判断相关性，把真正有用的片段顶上来（高精度）。
 *
 * 代价：一次额外的 LLM 调用，比较慢、也花钱，所以：
 *   1. 候选不超过 topK 时直接返回，没必要重排；
 *   2. 最多只把前 20 条交给模型，控制 prompt 长度和成本；
 *   3. 任何解析/调用失败都回退到融合顺序，保证检索不因重排而失败。
 */
import { z } from 'zod'
import { chatModel } from '../model.js'
import { logger } from '../../utils/logger.js'
import type { RetrievedDoc } from '../../types/domain.js'

/**
 * 模型输出校验：
 *   scores 是数组，每项包含
 *     - id    候选片段编号（对应我们发给模型的 [0]、[1]……）
 *     - score 相关性分数 0~10
 *     - reason 可选的一句话理由（只用于调试，不参与排序）
 * 用 zod 校验可以挡住模型偶尔多返回字段、分数越界、id 不是整数等情况。
 */
const RerankSchema = z.object({
  scores: z.array(z.object({
    id: z.number().int().min(0),
    score: z.number().min(0).max(10),
    reason: z.string().max(100).optional(),
  })),
})

/** 系统提示词：明确评分标准和输出格式，减少模型自由发挥 */
const SYSTEM = `你是检索结果重排器。根据用户问题，给每个候选片段的相关性打分（0-10）：
- 10：直接回答问题
- 5：部分相关
- 0：完全无关
只输出 JSON，格式：{"scores":[{"id":0,"score":8,"reason":"包含年假天数"}]}`

/**
 * 用 LLM 给候选片段打分并重新排序
 *
 * @param question 用户问题
 * @param docs     融合后的候选片段（已按 RRF 分数排序）
 * @param topK     最终要返回的条数
 * @returns        按 LLM 相关性分数降序的 topK 条；失败时退回 docs 原顺序
 */
export async function rerank(
  question: string,
  docs: RetrievedDoc[],
  topK = 4
): Promise<RetrievedDoc[]> {
  // 候选本来就不多，重排没有意义，直接返回
  if (docs.length <= topK) return docs

  // 只取前 20 条：再往后 RRF 分数已经很低，重排收益小、成本高
  const candidates = docs.slice(0, 20)

  // 拼给模型看的候选列表：编号 + 截断后的正文
  // 每条最多 300 字，避免 20 条候选把 prompt 撑爆；换行压成空格让格式更紧凑
  const listing = candidates
    .map((d, i) => `[${i}] ${d.content.slice(0, 300).replace(/\n/g, ' ')}`)
    .join('\n\n')

  try {
    // 一次调用完成全部候选打分（不是逐条调用，省时间也省 token）
    const res = await chatModel.invoke([
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `问题：${question}\n\n候选：\n${listing}` },
    ])

    const text = typeof res.content === 'string' ? res.content : JSON.stringify(res.content)

    // 模型可能把 JSON 包在 ```json 代码块里，先截出第一个 { ... } 再解析
    const json = extractJson(text)
    const parsed = RerankSchema.parse(JSON.parse(json))

    // id → 分数 的映射；模型漏掉的候选后面按 0 分处理
    const scoreById = new Map(parsed.scores.map(s => [s.id, s.score]))

    return candidates
      // 把分数挂回原候选；注意下标 i 就是发给模型的编号
      .map((d, i) => ({ doc: d, score: scoreById.get(i) ?? 0 }))
      // 分数高的排前面
      .sort((a, b) => b.score - a.score)
      // 只保留最终 topK
      .slice(0, topK)
      // source 标记为 rerank，方便日志/前端看出这条走了哪条路径
      .map(({ doc }) => ({ ...doc, source: 'rerank' as const }))
  } catch (e) {
    // 网络错误、模型输出非法 JSON、zod 校验失败……都不影响主流程：
    // 打个 warn，退回融合后的原始顺序
    logger.warn('rerank: failed, fallback to fused order', {
      error: (e as Error).message,
    })
    return docs.slice(0, topK)
  }
}

/** 从模型输出里截取第一个完整 JSON 对象（即使被 markdown 代码围栏包裹也能取出） */
function extractJson(text: string): string {
  // 从第一个 '{' 到最后一个 '}'，足以覆盖常见的 ```json ... ``` 包裹
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) return text.slice(start, end + 1)
  return text
}