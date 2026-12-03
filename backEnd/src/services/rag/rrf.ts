// server/src/services/rag/rrf.ts
// Reciprocal Rank Fusion：只融合排名，不融合分数
export interface RankedCandidate<T> {
  key: string
  item: T
}

export interface FusedResult<T> {
  item: T
  score: number
}

export function rrfFuse<T>(
  lists: Array<Array<RankedCandidate<T>>>,
  { k = 60, topN = 20 }: { k?: number; topN?: number } = {}
): Array<FusedResult<T>> {
  const merged = new Map<string, FusedResult<T>>()

  for (const list of lists) {
    list.forEach((entry, rank) => {
      const cur = merged.get(entry.key)
      const inc = 1 / (k + rank + 1)
      if (cur) cur.score += inc
      else merged.set(entry.key, { item: entry.item, score: inc })
    })
  }

  return [...merged.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, topN)
}