// server/src/services/rag/vector-search.ts
// §7.4 之前：包装 MemoryVectorStore；§7.4 之后替换为 pgvector SQL
import { getVectorStore } from './ingest.js'
import type { RetrievedDoc } from '../../types/domain.js'

export async function vectorSearch(
  question: string,
  { category, limit = 20 }: { category?: string; limit?: number } = {}
): Promise<RetrievedDoc[]> {
  const vs = await getVectorStore()
  // 库里还没有向量时不调用 embedding 接口
  if (vs.memoryVectors.length === 0) return []

  const filter = category
    ? (doc: { metadata: Record<string, unknown> }) => doc.metadata.category === category
    : undefined

  const results = await vs.similaritySearchWithScore(question, limit, filter)

  return results.map(([doc, score]) => ({
    content: doc.pageContent,
    score: Number(score.toFixed(4)),
    title: (doc.metadata.title as string) || '未知来源',
    docId: doc.metadata.docId as string,
    index: (doc.metadata.index as number) ?? 0,
    category: (doc.metadata.category as string) || '通用',
    preview: doc.pageContent.slice(0, 80).replace(/\n/g, ' ') + '...',
    source: 'vector' as const,
  }))
}