// server/src/services/rag/rerank.ts
import { z } from 'zod'
import { chatModel } from '../model.js'
import { logger } from '../../utils/logger.js'
import type { RetrievedDoc } from '../../types/domain.js'

const RerankSchema = z.object({
  scores: z.array(z.object({
    id: z.number().int().min(0),
    score: z.number().min(0).max(10),
    reason: z.string().max(100).optional(),
  })),
})

const SYSTEM = `你是检索结果重排器。根据用户问题，给每个候选片段的相关性打分（0-10）：
- 10：直接回答问题
- 5：部分相关
- 0：完全无关
只输出 JSON，格式：{"scores":[{"id":0,"score":8,"reason":"包含年假天数"}]}`

export async function rerank(
  question: string,
  docs: RetrievedDoc[],
  topK = 4
): Promise<RetrievedDoc[]> {
  if (docs.length <= topK) return docs

  const candidates = docs.slice(0, 20)
  const listing = candidates
    .map((d, i) => `[${i}] ${d.content.slice(0, 300).replace(/\n/g, ' ')}`)
    .join('\n\n')

  try {
    const res = await chatModel.invoke([
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `问题：${question}\n\n候选：\n${listing}` },
    ])

    const text = typeof res.content === 'string' ? res.content : JSON.stringify(res.content)
    const json = extractJson(text)
    const parsed = RerankSchema.parse(JSON.parse(json))

    const scoreById = new Map(parsed.scores.map(s => [s.id, s.score]))

    return candidates
      .map((d, i) => ({ doc: d, score: scoreById.get(i) ?? 0 }))
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)
      .map(({ doc }) => ({ ...doc, source: 'rerank' as const }))
  } catch (e) {
    logger.warn('rerank: failed, fallback to fused order', {
      error: (e as Error).message,
    })
    return docs.slice(0, topK)
  }
}

/** 从模型输出里截取第一个完整 JSON 对象（即使被 markdown 代码围栏包裹也能取出） */
function extractJson(text: string): string {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) return text.slice(start, end + 1)
  return text
}