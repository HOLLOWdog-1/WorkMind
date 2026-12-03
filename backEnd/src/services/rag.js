// 极简 RAG 功能组：文本切片 → embeddings 向量化 → Postgres 落库 → 混合检索（向量 + BM25 + 可选重排）
import { embeddings } from './model.js'
import { logger } from '../utils/logger.js'
import { hybridRetrieve } from './rag/retrieval.js'
import { invalidateBm25Index } from './rag/bm25.js'
import {
  saveDocument,
  listDocuments as repoListDocuments,
  getDocument as repoGetDocument,
  deleteDocument as repoDeleteDocument,
  clearDocuments,
  documentStats,
} from '../repositories/docRepo.js'
const DEFAULT_CHUNK_SIZE = 500     // 每个切片的目标字符数
const DEFAULT_OVERLAP = 80         // 相邻切片重叠字符数：保证被切断的句子在下一块还能看到上半句
const MAX_CHUNKS_PER_DOC = 200     // 单文档切片上限，防止超大文件产生过多 embedding 请求/内存占用
const MIN_CHUNK_SIZE = 50          // 切片下限，太小会切出无意义的碎片

// 断句优先级：换行 > 中文句末标点 > 英文句末标点 > 分号
// 切片尽量在这些字符之后断开，保证句子完整
const BREAK_CHARS = ['\n', '。', '！', '？', '；', '.', '!', '?', ';']

/**
 * 把长文本切成带重叠的片段（线上入库实际使用的切片函数）
 *
 * 算法：一遍扫描，每一步先按 chunkSize 圈定一个窗口，
 *      再在窗口尾部 40% 的区域里"往回找"最近的断句点，
 *      找到就把切口挪到标点后面；找不到就只能硬切。
 *      下一块从切口回退 overlap 个字符开始，形成上下文重叠。
 *
 * 举例（size=100, overlap=20）：
 *   第 1 块  [0, 100)，假设断句点在第 85 字 → 实际切 [0, 86)
 *   第 2 块  从 86-20=66 开始 → [66, ...)，和第 1 块重叠 20 字
 *
 * @param {string} text 原始全文
 * @param {{ chunkSize?: number, overlap?: number }} [options]
 * @returns {string[]} 切片数组，按原文顺序排列
 */
export function chunkText(text, { chunkSize = DEFAULT_CHUNK_SIZE, overlap = DEFAULT_OVERLAP } = {}) {
  // 统一换行符并去掉首尾空白，避免 \r\n 影响长度计算
  const source = String(text ?? '').replace(/\r\n/g, '\n').trim()
  if (!source) return []

  // 入参可能来自 HTTP 字符串，先用 Number 转数值；非法值回退默认值
  const size = Math.max(MIN_CHUNK_SIZE, Number(chunkSize) || DEFAULT_CHUNK_SIZE)

  // 重叠不能超过切片的一半，否则每步前进距离过小，会切出大量重复块
  const over = Math.max(0, Math.min(Number(overlap) || 0, Math.floor(size / 2)))

  const chunks = []
  // start 是当前切片的起点，每轮结束后向后移动
  let start = 0

  while (start < source.length && chunks.length < MAX_CHUNKS_PER_DOC) {
    // 先假设切到 start + size；如果已到文末，end 就是文本长度
    let end = Math.min(start + size, source.length)

    // 只有窗口没到文末时才调整断句点：在窗口最后 40% 的范围内找断句符
    // （前 60% 不找，避免把块切得过短）
    if (end < source.length) {
      const tailStart = start + Math.floor(size * 0.6)
      const tail = source.slice(tailStart, end)
      let breakAt = -1

      // 找"最靠后"的断句符；lastIndexOf 返回相对 tail 的下标
      for (const char of BREAK_CHARS) {
        const index = tail.lastIndexOf(char)
        if (index > breakAt) breakAt = index
      }

      // +1 是为了把标点本身留在当前块里
      if (breakAt >= 0) end = tailStart + breakAt + 1
    }

    // 取出切片并去掉首尾空白；空切片（比如连续换行）直接跳过
    const chunk = source.slice(start, end).trim()
    if (chunk) chunks.push(chunk)

    // 已覆盖到文末，结束
    if (end >= source.length) break

    // 下一块从 end - over 开始，形成重叠；
    // start + 1 是保险：即使没找到断句点，也保证至少前进一个字符，防止死循环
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


function createDocId(text) {
  // 简易内容指纹：同一内容重复导入时会覆盖，而不是无限增长
  let hash = 0
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0
  }
  return `doc-${Math.abs(hash).toString(36)}`
}

/**
 * 切分 + 向量化，并把结果写入数据库
 * @param {{ id?: string, title?: string, source?: string, category?: string, text: string, chunkSize?: number, overlap?: number }} input
 * @returns {Promise<{ ok: true, document: Object } | { ok: false, code: string, message: string }>}
 */
export async function addDocument({
  id,
  title = '',
  source = '',
  category = '',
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
  const size = Number(chunkSize) || DEFAULT_CHUNK_SIZE

  const document = await saveDocument(
    {
      id: docId,
      title: String(title || '').trim() || docId,
      source: String(source || '').trim(),
      category: String(category || '').trim() || '通用',
      chunkSize: size,
      chars: content.length,
    },
    chunks.map((chunk, index) => ({
      index,
      content: chunk,
      embedding: vectors[index] ?? [],
    }))
  )

  // 向量由 pgvector 实时查询，无需失效；BM25 是进程内索引，需要重建
  invalidateBm25Index()

  logger.info('rag document saved', {
    docId,
    chunks: document.chunkCount,
  })

  return { ok: true, document }
}

/**
 * 直接接收纯文本 / Markdown 内容（不做格式转换，原样切片和向量化）
 * @param {string} text
 * @param {{ id?: string, title?: string, source?: string, category?: string, chunkSize?: number, overlap?: number }} [meta]
 * @returns {ReturnType<typeof addDocument>}
 */
export function addText(text, meta = {}) {
  return addDocument({ ...meta, text })
}

/**
 * 混合检索：向量召回 + BM25 召回 → RRF 融合 → 可选大模型重排
 * @param {string} query
 * @param {{ topK?: number, category?: string }} [options]
 * @returns {Promise<Array<{ docId: string, title: string, index: number, text: string, score: number, category: string, preview: string }>>}
 */
export async function search(query, { topK = 5, category } = {}) {
  const question = String(query ?? '').trim()
  if (!question) return []

  const limit = Math.max(1, Math.min(Number(topK) || 5, 20))
  const docs = await hybridRetrieve(question, {
    k: limit,
    category: category ? String(category).trim() : undefined,
  })

  // 前端按 0-1 展示百分比；BM25 原始分数可能大于 1，统一截断
  return docs.map((doc) => ({
    docId: doc.docId,
    title: doc.title,
    index: doc.index,
    text: doc.content,
    score: Math.max(0, Math.min(1, Number(doc.score) || 0)),
    category: doc.category,
    preview: doc.preview,
    source: doc.source,
  }))
}

/**
 * 检索并拼成可以直接塞进 system prompt 的上下文
 * @param {string} query
 * @param {{ topK?: number, category?: string }} [options]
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
  return repoListDocuments()
}

/** 单个文档详情（含切片原文，不含向量） */
export function getDocument(id) {
  return repoGetDocument(id)
}

/** 删除文档，返回是否删除了 */
export async function deleteDocument(id) {
  const deleted = await repoDeleteDocument(id)
  if (deleted) {
    invalidateBm25Index()
  }
  return deleted
}

/** 清空全部文档 */
export async function clearCache() {
  await clearDocuments()
  invalidateBm25Index()
}

/** 概况：文档数、切片数、向量维度 */
export function cacheStats() {
  return documentStats()
}