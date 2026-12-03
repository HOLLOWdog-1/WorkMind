// server/src/services/rag/retrieval.ts
import crypto from 'crypto'
import { config } from '../../config/index.js'
import { vectorSearch } from './vector-search.js'
import { getBm25Index } from './bm25.js'
import { rrfFuse } from './rrf.js'
import { rerank } from './rerank.js'
import type { RetrievedDoc } from '../../types/domain.js'

interface Candidate extends RetrievedDoc {
  key: string
}

/**
 * 两路结果必须用同一个 key 才能正确去重。
 * 这里用分片内容的 MD5：向量路和 BM25 路拿到的是同一段文本，hash 必然相同。
 * 不要用「数组下标」或「路内 id」——两路的编号体系不一样，会被当成两个不同分片。
 */
function contentKey(content: string): string {
  return crypto.createHash('md5').update(content).digest('hex')
}

export interface RetrieveOptions {
  category?: string
  k?: number
  candidates?: number
}

export async function hybridRetrieve(
  question: string,
  { category, k = 4, candidates = 20 }: RetrieveOptions = {}
): Promise<RetrievedDoc[]> {
  // 单路：向量（§7.4 之后走 pgvector）
  const vec = await vectorSearch(question, { category, limit: candidates })
  const vecList: Candidate[] = vec.map(d => ({
    ...d,
    key: contentKey(d.content),
  }))

  // 单路：BM25
  let bm25List: Candidate[] = []
  if (config.rag.hybrid) {
    const bm = await getBm25Index()
    bm25List = bm.search(question, candidates, category).map(d => ({
      content: d.content,
      score: d.score,
      title: d.title,
      docId: d.docId,
      index: d.index,
      category: d.category,
      preview: d.preview,
      source: 'bm25' as const,
      key: contentKey(d.content),
    }))
  }

  // 融合
  const fused = config.rag.hybrid
    ? rrfFuse<RetrievedDoc>(
        [vecList, bm25List].map(list => list.map(c => ({ key: c.key, item: c }))),
        { k: 60, topN: candidates }
      ).map(f => ({ ...f.item, source: 'hybrid' as const }))
    : vecList

  // 重排
  if (config.rag.rerank) {
    const reranked = await rerank(question, fused, k)
    return reranked
  }

  return fused.slice(0, k)
}