import { BM25, type BMSearcher } from 'okapibm25';
import { query } from '../../db/db.js'


export interface Bm25Doc {
  id: number
  docId: string
  title: string
  /** 该切片在文档内的序号（从 0 开始） */
  index: number
  category: string
  content: string
  preview: string
}


export interface Bm25Hit extends Bm25Doc {
  score: number
}

// 中文按照bigram切，英文数组按词切
export function tokenize(text: string): string[] {
    const tokens: string[] = []
    const lower = text.toLowerCase()

    for(const m of lower.matchAll(/[a-z0-9]+/g)) tokens.push(m[0])

    const cn = lower.replace(/[^\u4e00-\u9fff]/g, ' ')

    for (const seg of cn.split(/\s+/)) {
        if (seg.length === 1) tokens.push(seg)
        for (let i = 0; i < seg.length - 1; i++) tokens.push(seg.slice(i, i + 2))
    }
    return tokens
}


export class Bm25Index {
    private docs: Bm25Doc[] = []
    private searcher: BMSearcher | null = null

    add(docs: Bm25Doc[]): void {
        this.docs = docs
        this.searcher = docs.length === 0 ? null : BM25(docs.map(d => d.content), { tokenizer: tokenize })
    }

      /** 返回按 BM25 分数降序的前 limit 条；无命中返回空数组 */
  search(q: string, limit = 20, category?: string): Bm25Hit[] {
    if (!this.searcher) return []

    // 关键词去重后再交给库；tokenizer 对 bigram 再做一次切分是幂等的
    const keywords = [...new Set(tokenize(q))]

    return this.searcher
      .search(keywords, { k1: 1.5, b: 0.75 })
      .filter(h => !category || this.docs[h.index]?.category === category)
      .slice(0, limit)
      .map(h => ({ ...this.docs[h.index]!, score: h.score }))
  }
}

// ── 单例索引：进程内缓存，文档变更时失效 ─────────────────────
let index: Bm25Index | null = null

export async function getBm25Index(): Promise<Bm25Index> {
  if (index) return index

  const { rows } = await query<{
    id: number; doc_id: string; content: string; chunk_index: number
    title: string; category: string
  }>(`
    SELECT c.id, c.doc_id, c.content, c.chunk_index, d.title, d.category
    FROM document_chunks c
    JOIN documents d ON d.id = c.doc_id
  `)

  index = new Bm25Index()
  index.add(rows.map(r => ({
    id: Number(r.id),
    docId: r.doc_id,
    index: r.chunk_index,
    title: r.title,
    category: r.category,
    content: r.content,
    preview: r.content.slice(0, 80).replace(/\n/g, ' ') + '...',
  })))
  return index
}

export function invalidateBm25Index(): void {
  index = null
}