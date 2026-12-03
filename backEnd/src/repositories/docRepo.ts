// server/src/repositories/docRepo.ts
// RAG 文档 + 切片向量：原 services/rag.js 里的 Map 落库
import { query, withTransaction } from '../db/db.js'

export interface DocMeta {
  id: string
  title: string
  source: string
  chunkSize: number
  chunkCount: number
  chars: number
  createdAt: string
  updatedAt: string
}

export interface StoredChunk {
  index: number
  content: string
  embedding: number[]
}


interface DocRow {
  id: string
  title: string
  source: string
  chunk_size: number
  chunks: number
  chars: number
  uploaded_at: Date
  updated_at: Date
}

function toMeta(r: DocRow): DocMeta {
  return {
    id: r.id,
    title: r.title,
    source: r.source,
    chunkSize: r.chunk_size,
    chunkCount: r.chunks,
    chars: r.chars,
    createdAt: new Date(r.uploaded_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }
}


/** 写入文档元信息 + 全部分片，已存在则覆盖（保留 created_at） */
export async function saveDocument(
  doc: {
    id: string
    title: string
    source: string
    category: string
    chunkSize: number
    chars: number
  },
  chunks: StoredChunk[]
): Promise<DocMeta> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<DocRow>(
      `INSERT INTO documents
         (id, title, file_name, category, source, chunk_size, chunks, chars, preview, uploaded_at, updated_at)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $7, '', now(), now())
       ON CONFLICT (id) DO UPDATE SET
         title      = EXCLUDED.title,
         category   = EXCLUDED.category,
         source     = EXCLUDED.source,
         chunk_size = EXCLUDED.chunk_size,
         chunks     = EXCLUDED.chunks,
         chars      = EXCLUDED.chars,
         updated_at = now()
       RETURNING id, title, source, chunk_size, chunks, chars, uploaded_at, updated_at`,
      [doc.id, doc.title, doc.category, doc.source, doc.chunkSize, chunks.length, doc.chars]
    )

    await client.query(`DELETE FROM document_chunks WHERE doc_id = $1`, [doc.id])

    for (const chunk of chunks) {
      const vec = chunk.embedding.length ? `[${chunk.embedding.join(',')}]` : null
      await client.query(
        `INSERT INTO document_chunks (doc_id, chunk_index, content, embedding)
         VALUES ($1, $2, $3, $4::vector)`,
        [doc.id, chunk.index, chunk.content, vec]
      )
    }

    const row = rows[0]
    if (!row) throw new Error('文档写入失败')
    return toMeta(row)
  })
}

export async function listDocuments(): Promise<DocMeta[]> {
  const { rows } = await query<DocRow>(
    `SELECT id, title, source, chunk_size, chunks, chars, uploaded_at, updated_at
     FROM documents ORDER BY updated_at DESC`
  )
  return rows.map(toMeta)
}

/** 文档详情：元信息 + 切片原文（不含向量） */
export async function getDocument(
  docId: string
): Promise<(DocMeta & { chunks: Array<{ index: number; text: string }> }) | null> {
  const { rows } = await query<DocRow>(
    `SELECT id, title, source, chunk_size, chunks, chars, uploaded_at, updated_at
     FROM documents WHERE id = $1`,
    [docId]
  )
  const row = rows[0]
  if (!row) return null

  const chunkRes = await query<{ chunk_index: number; content: string }>(
    `SELECT chunk_index, content FROM document_chunks
     WHERE doc_id = $1 ORDER BY chunk_index ASC`,
    [docId]
  )

  return {
    ...toMeta(row),
    chunks: chunkRes.rows.map((c) => ({ index: c.chunk_index, text: c.content })),
  }
}

export interface VectorHit {
  docId: string
  title: string
  category: string
  index: number
  content: string
  /** 余弦相似度（1 - 余弦距离），越大越相似 */
  score: number
}

/**
 * pgvector 检索：按余弦距离取最相似的切片
 *
 * `<=>` 是 pgvector 的余弦距离运算符（0 最相似，2 最不相似），
 * ORDER BY 后配合 HNSW 索引 idx_chunks_embedding 使用。
 * 相似度 = 1 - 距离，方便和 BM25 的分数一起展示。
 */
export async function searchChunksByVector(
  queryVector: number[],
  { category, limit = 20 }: { category?: string; limit?: number } = {}
): Promise<VectorHit[]> {
  // pgvector 接收 '[0.1,0.2,...]' 这样的字符串，再由 ::vector 转成向量类型
  const vec = `[${queryVector.join(',')}]`

  // 分类是可选条件，存在时才拼进 WHERE，避免 $3 为空时类型推断麻烦
  const categoryFilter = category ? 'AND d.category = $3' : ''
  const params: unknown[] = [vec, limit]
  if (category) params.push(category)

  const { rows } = await query<{
    doc_id: string
    title: string
    category: string
    chunk_index: number
    content: string
    score: number
  }>(
    // 注意：索引 idx_chunks_embedding 建在表达式 (embedding::vector(1024)) 上，
    // 这里必须写成完全一样的表达式，PostgreSQL 才会走 HNSW 索引；
    // 维度 1024 来自 config.rag.embedDim，改 embedding 模型时要和迁移文件一起改。
    `SELECT c.doc_id,
            d.title,
            d.category,
            c.chunk_index,
            c.content,
            1 - ((c.embedding::vector(1024)) <=> $1::vector) AS score
     FROM document_chunks c
     JOIN documents d ON d.id = c.doc_id
     WHERE c.embedding IS NOT NULL ${categoryFilter}
     ORDER BY (c.embedding::vector(1024)) <=> $1::vector
     LIMIT $2`,
    params
  )

  return rows.map((r) => ({
    docId: r.doc_id,
    title: r.title,
    category: r.category,
    index: r.chunk_index,
    content: r.content,
    score: Number(r.score),
  }))
}


export async function deleteDocument(docId: string): Promise<boolean> {
  const res = await query(`DELETE FROM documents WHERE id = $1`, [docId])
  return (res.rowCount ?? 0) > 0
}

/** 清空全部文档（切片随外键级联删除） */
export async function clearDocuments(): Promise<void> {
  await query(`DELETE FROM documents`)
}

export async function documentStats(): Promise<{
  documents: number
  chunks: number
  dimension: number
}> {
  const { rows } = await query<{ documents: number; chunks: number; dimension: number | null }>(
    `SELECT
       (SELECT count(*) FROM documents)::int AS documents,
       (SELECT COALESCE(sum(chunks), 0) FROM documents)::int AS chunks,
       (SELECT vector_dims(embedding) FROM document_chunks
        WHERE embedding IS NOT NULL LIMIT 1)::int AS dimension`
  )
  const row = rows[0]
  return {
    documents: row?.documents ?? 0,
    chunks: row?.chunks ?? 0,
    dimension: row?.dimension ?? 0,
  }
}