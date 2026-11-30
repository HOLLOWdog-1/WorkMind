// 极简 RAG 功能组：文本切片 → embeddings 向量化 → 进程内 Map 缓存 → 余弦相似度检索
// 不依赖向量数据库，适合小规模知识（几百个切片）；生产环境应换成 Chroma / pgvector
import { embeddings } from './model.js'
import { logger } from '../utils/logger.js'

const DEFAULT_CHUNK_SIZE = 500     // 每个切片的目标字符数
const DEFAULT_OVERLAP = 80         // 相邻切片重叠字符数，避免语义被切断
const MAX_CHUNKS_PER_DOC = 200     // 单文档切片上限，防止超大文件撑爆内存
const MIN_CHUNK_SIZE = 50

// Map<docId, { id, title, source, chunkSize, chunks: [{ index, text, vector }], createdAt, updatedAt }>
const documents = new Map()

// 切片时优先在这些字符处断开，尽量不破坏句子
const BREAK_CHARS = ['\n', '。', '！', '？', '；', '.', '!', '?', ';']

/**
 * 把长文本切成带重叠的片段
 * @param {string} text
 * @param {{ chunkSize?: number, overlap?: number }} [options]
 * @returns {string[]}
 */
export function chunkText(text, { chunkSize = DEFAULT_CHUNK_SIZE, overlap = DEFAULT_OVERLAP } = {}) {
  const source = String(text ?? '').replace(/\r\n/g, '\n').trim()
  if (!source) return []

  const size = Math.max(MIN_CHUNK_SIZE, Number(chunkSize) || DEFAULT_CHUNK_SIZE)
  // 重叠不能超过切片的一半，否则会原地打转
  const over = Math.max(0, Math.min(Number(overlap) || 0, Math.floor(size / 2)))

  const chunks = []
  let start = 0

  while (start < source.length && chunks.length < MAX_CHUNKS_PER_DOC) {
    let end = Math.min(start + size, source.length)

    // 在切片后 40% 的范围内找最后一个断句点
    if (end < source.length) {
      const tailStart = start + Math.floor(size * 0.6)
      const tail = source.slice(tailStart, end)
      let breakAt = -1
      for (const char of BREAK_CHARS) {
        const index = tail.lastIndexOf(char)
        if (index > breakAt) breakAt = index
      }
      if (breakAt >= 0) end = tailStart + breakAt + 1
    }

    const chunk = source.slice(start, end).trim()
    if (chunk) chunks.push(chunk)
    if (end >= source.length) break

    // 回退 overlap 个字符，形成上下文重叠
    start = Math.max(end - over, start + 1)
  }

  return chunks
}

/** 把 embeddings 的异常统一成可读的 503，路由层直接交给 errorMiddleware */
async function embed(texts, kind) {
  try {
    return kind === 'query'
      ? [await embeddings.embedQuery(texts)]
      : await embeddings.embedDocuments(texts)
  } catch (error) {
    const wrapped = new Error(
      `向量化失败：${error?.message || '未知错误'}。请检查 EMBED_API_KEY 是否有效、账户是否有 embedding 模型权限`,
    )
    wrapped.status = 503
    wrapped.code = 'EMBEDDING_UNAVAILABLE'
    throw wrapped
  }
}

function cosineSimilarity(a, b) {
  let dot = 0
  let normA = 0
  let normB = 0
  const length = Math.min(a.length, b.length)

  for (let i = 0; i < length; i++) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }

  if (normA === 0 || normB === 0) return 0
  return dot / Math.sqrt(normA * normB)
}

function createDocId(text) {
  // 简易内容指纹：同一内容重复导入时会覆盖，而不是无限增长
  let hash = 0
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0
  }
  return `doc-${Math.abs(hash).toString(36)}`
}

/** 去掉向量，返回适合接口输出的文档元信息 */
function toMeta(doc) {
  return {
    id: doc.id,
    title: doc.title,
    source: doc.source,
    chunkSize: doc.chunkSize,
    chunkCount: doc.chunks.length,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  }
}

/**
 * 切分 + 向量化，并把结果缓存到 Map
 * @param {{ id?: string, title?: string, source?: string, text: string, chunkSize?: number, overlap?: number }} input
 * @returns {Promise<{ ok: true, document: Object } | { ok: false, code: string, message: string }>}
 */
export async function addDocument({
  id,
  title = '',
  source = '',
  text,
  chunkSize = DEFAULT_CHUNK_SIZE,
  overlap = DEFAULT_OVERLAP,
} = {}) {
  const content = String(text ?? '').trim()
  if (!content) {
    return { ok: false, code: 'EMPTY_DOCUMENT', message: '文档内容为空' }
  }

  const chunks = chunkText(content, { chunkSize, overlap })
  if (chunks.length === 0) {
    return { ok: false, code: 'EMPTY_DOCUMENT', message: '文档切片结果为空' }
  }

  const vectors = await embed(chunks, 'documents')
  const docId = typeof id === 'string' && id.trim() ? id.trim() : createDocId(content)
  const now = new Date().toISOString()
  const existing = documents.get(docId)

  const doc = {
    id: docId,
    title: String(title || '').trim() || docId,
    source: String(source || '').trim(),
    chunkSize: Number(chunkSize) || DEFAULT_CHUNK_SIZE,
    chunks: chunks.map((chunk, index) => ({
      index,
      text: chunk,
      vector: vectors[index] ?? [],
    })),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }

  documents.set(docId, doc)
  logger.info('rag document cached', {
    docId,
    chunks: doc.chunks.length,
    replaced: Boolean(existing),
  })

  return { ok: true, document: toMeta(doc) }
}

/**
 * 直接接收纯文本 / Markdown 内容（不做格式转换，原样切片和向量化）
 * @param {string} text
 * @param {{ id?: string, title?: string, source?: string, chunkSize?: number, overlap?: number }} [meta]
 * @returns {ReturnType<typeof addDocument>}
 */
export function addText(text, meta = {}) {
  return addDocument({ ...meta, text })
}

/**
 * 检索最相关的切片
 * @param {string} query
 * @param {{ topK?: number, minScore?: number }} [options]
 * @returns {Promise<Array<{ docId: string, title: string, source: string, index: number, text: string, score: number }>>}
 */
export async function search(query, { topK = 5, minScore = 0.2 } = {}) {
  const question = String(query ?? '').trim()
  if (!question) return []
  // 缓存为空时不必调用 embedding 服务
  if (documents.size === 0) return []

  const [queryVector] = await embed(question, 'query')
  const limit = Math.max(1, Math.min(Number(topK) || 5, 20))
  const threshold = Number(minScore) || 0

  const results = []
  for (const doc of documents.values()) {
    for (const chunk of doc.chunks) {
      const score = cosineSimilarity(queryVector, chunk.vector)
      if (score < threshold) continue
      results.push({
        docId: doc.id,
        title: doc.title,
        source: doc.source,
        index: chunk.index,
        text: chunk.text,
        score: Number(score.toFixed(4)),
      })
    }
  }

  return results.sort((a, b) => b.score - a.score).slice(0, limit)
}

/**
 * 检索并拼成可以直接塞进 system prompt 的上下文
 * @param {string} query
 * @param {{ topK?: number, minScore?: number }} [options]
 * @returns {Promise<string>}
 */
export async function buildRagContext(query, options) {
  const results = await search(query, options)
  if (results.length === 0) return ''

  return results
    .map((item, index) => `[${index + 1}] ${item.title}\n${item.text}`)
    .join('\n\n')
}

/** 文档列表（不含向量） */
export function listDocuments() {
  return [...documents.values()]
    .map(toMeta)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** 单个文档详情（含切片原文，不含向量） */
export function getDocument(id) {
  const doc = documents.get(id)
  if (!doc) return null

  return {
    ...toMeta(doc),
    chunks: doc.chunks.map((chunk) => ({ index: chunk.index, text: chunk.text })),
  }
}

/** 删除文档，返回是否删除了 */
export function deleteDocument(id) {
  return documents.delete(id)
}

/** 清空全部缓存 */
export function clearCache() {
  documents.clear()
}

/** 缓存概况：文档数、切片数、向量维度 */
export function cacheStats() {
  let chunkCount = 0
  let dimension = 0

  for (const doc of documents.values()) {
    chunkCount += doc.chunks.length
    if (!dimension && doc.chunks[0]?.vector?.length) {
      dimension = doc.chunks[0].vector.length
    }
  }

  return {
    documents: documents.size,
    chunks: chunkCount,
    dimension,
  }
}