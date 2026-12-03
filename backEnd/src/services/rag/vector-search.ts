// server/src/services/rag/vector-search.ts
// 向量召回：问题 → embedding → pgvector 余弦相似度查询
import { embeddings } from '../model.js'
import { searchChunksByVector } from '../../repositories/docRepo.js'
import type { RetrievedDoc } from '../../types/domain.js'

/**
 * 在 pgvector 里找和问题最相似的切片
 *
 * 流程：
 *   1. 把问题向量化（和入库时用的是同一个 embedding 模型）
 *   2. 交给数据库用 `<=>` 算余弦距离并排序（走 HNSW 索引）
 *   3. 转换成统一的 RetrievedDoc 结构，供 RRF 融合使用
 */
export async function vectorSearch(
  question: string,
  { category, limit = 20 }: { category?: string; limit?: number } = {}
): Promise<RetrievedDoc[]> {
  const queryVector = await embeddings.embedQuery(question)

  const hits = await searchChunksByVector(queryVector, { category, limit })

  return hits.map((hit) => ({
    content: hit.content,
    // 余弦相似度：1 最相似、0 无关，统一保留 4 位小数
    score: Number(hit.score.toFixed(4)),
    title: hit.title || '未知来源',
    docId: hit.docId,
    index: hit.index,
    category: hit.category || '通用',
    preview: hit.content.slice(0, 80).replace(/\n/g, ' ') + '...',
    source: 'vector' as const,
  }))
}