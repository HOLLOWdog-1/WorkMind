// 极简 RAG 路由：文档入库（切片 + 向量化 + Map 缓存）、检索、缓存管理
import express from 'express'
import multer from 'multer'
import {
  addDocument,
  addText,
  buildRagContext,
  search,
  listDocuments,
  getDocument,
  deleteDocument,
  clearCache,
  cacheStats,
  chunkText,
} from '../services/rag.js'
import { createHttpError } from '../middleware/index.js'

export const embeddingsRouter = express.Router()

const MAX_TEXT_LENGTH = 200_000

/** 读取 body 或 query 里的参数，兼容 Apifox/curl 调试 */
function read(body, query, key) {
  return body?.[key] ?? query?.[key]
}

// 直接作为正文提交的 Content-Type
const TEXT_CONTENT_TYPES = ['text/plain', 'text/markdown', 'text/x-markdown']

// 上传文件只在内存中处理，不落盘；单文件上限 5MB
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
})

/** 包装 multer，把上传错误转换成统一的 AppError */
function uploadSingle(req, res, next) {
  upload.single('file')(req, res, (error) => {
    if (!error) return next()
    if (error.code === 'LIMIT_FILE_SIZE') {
      return next(createHttpError(413, 'FILE_TOO_LARGE', '文件超过 5MB 限制'))
    }
    return next(createHttpError(400, 'UPLOAD_FAILED', error.message || '文件上传失败'))
  })
}

// ── 文档入库 ───────────────────────────────────────────────────
// POST /embeddings/documents
// { id?, title?, source?, category?, text, chunkSize?, overlap? }
embeddingsRouter.post('/documents', async (req, res) => {
  const body = req.body ?? {}
  const text = read(body, req.query, 'text')

  if (typeof text !== 'string' || text.trim() === '') {
    throw createHttpError(400, 'EMPTY_DOCUMENT', '缺少 text 参数')
  }
  if (text.length > MAX_TEXT_LENGTH) {
    throw createHttpError(413, 'DOCUMENT_TOO_LONG', `文档过长，最多 ${MAX_TEXT_LENGTH} 字符`)
  }

  const result = await addDocument({
    id: read(body, req.query, 'id'),
    title: read(body, req.query, 'title'),
    source: read(body, req.query, 'source'),
    category: read(body, req.query, 'category'),
    text,
    chunkSize: read(body, req.query, 'chunkSize'),
    overlap: read(body, req.query, 'overlap'),
  })

  if (!result.ok) {
    throw createHttpError(400, result.code, result.message)
  }

  res.status(201).json({ document: result.document })
})

// ── 文档列表 ───────────────────────────────────────────────────
embeddingsRouter.get('/documents', async (req, res) => {
  res.json({ documents: await listDocuments(), stats: await cacheStats() })
})

// ── 文档详情（含切片原文） ─────────────────────────────────────
embeddingsRouter.get('/documents/:id', async (req, res) => {
  const document = await getDocument(req.params.id)
  if (!document) {
    throw createHttpError(404, 'DOCUMENT_NOT_FOUND', '文档不存在')
  }
  res.json({ document })
})

// ── 删除文档 ───────────────────────────────────────────────────
embeddingsRouter.delete('/documents/:id', async (req, res) => {
  const deleted = await deleteDocument(req.params.id)
  if (!deleted) {
    throw createHttpError(404, 'DOCUMENT_NOT_FOUND', '文档不存在')
  }
  res.json({ deleted: true })
})

// ── 检索 ───────────────────────────────────────────────────────
// POST /embeddings/search { query, topK?, category? }
embeddingsRouter.post('/search', async (req, res) => {
  const body = req.body ?? {}
  const query = read(body, req.query, 'query')

  if (typeof query !== 'string' || query.trim() === '') {
    throw createHttpError(400, 'MISSING_QUERY', '缺少 query 参数')
  }

  const results = await search(query, {
    topK: Number(read(body, req.query, 'topK')) || undefined,
    category: read(body, req.query, 'category'),
  })

  res.json({ query, results })
})

// ── 检索并返回可直接拼进 prompt 的上下文 ───────────────────────
embeddingsRouter.post('/context', async (req, res) => {
  const body = req.body ?? {}
  const query = read(body, req.query, 'query')

  if (typeof query !== 'string' || query.trim() === '') {
    throw createHttpError(400, 'MISSING_QUERY', '缺少 query 参数')
  }

  const context = await buildRagContext(query, {
    topK: Number(read(body, req.query, 'topK')) || undefined,
    category: read(body, req.query, 'category'),
  })

  res.json({ query, context })
})

// ── 切片预览（不向量化，方便调参数） ───────────────────────────
embeddingsRouter.post('/chunks', (req, res) => {
  const body = req.body ?? {}
  const text = read(body, req.query, 'text')

  if (typeof text !== 'string' || text.trim() === '') {
    throw createHttpError(400, 'EMPTY_DOCUMENT', '缺少 text 参数')
  }

  const chunks = chunkText(text, {
    chunkSize: Number(read(body, req.query, 'chunkSize')) || undefined,
    overlap: Number(read(body, req.query, 'overlap')) || undefined,
  })

  res.json({ count: chunks.length, chunks })
})

// ── 直接提交纯文本 / Markdown 正文 ─────────────────────────────
// POST /embeddings/text?title=说明文档&id=doc-1
// Content-Type: text/plain 或 text/markdown，请求体就是正文
// 也兼容 JSON：{ "text": "...", "title": "..." }
embeddingsRouter.post(
  '/text',
  express.text({ type: TEXT_CONTENT_TYPES, limit: '5mb' }),
  async (req, res) => {
    const raw = typeof req.body === 'string' ? req.body : req.body?.text

    if (typeof raw !== 'string' || raw.trim() === '') {
      throw createHttpError(
        400,
        'EMPTY_DOCUMENT',
        '正文为空：请用 Content-Type: text/plain 或 text/markdown 提交正文，或使用 JSON { "text": "..." }',
      )
    }
    if (raw.length > MAX_TEXT_LENGTH) {
      throw createHttpError(413, 'DOCUMENT_TOO_LONG', `文档过长，最多 ${MAX_TEXT_LENGTH} 字符`)
    }

    // 原始正文时 body 是字符串，JSON 方式时 body 是对象，两种都支持
    const body = typeof req.body === 'object' && req.body !== null ? req.body : {}
    const query = req.query
    const result = await addText(raw, {
      id: body.id ?? query.id,
      title: body.title ?? query.title,
      source: body.source ?? query.source ?? 'text',
      category: body.category ?? query.category,
      chunkSize: body.chunkSize ?? query.chunkSize,
      overlap: body.overlap ?? query.overlap,
    })

    if (!result.ok) {
      throw createHttpError(400, result.code, result.message)
    }

    res.status(201).json({
      document: result.document,
      contentLength: raw.length,
    })
  },
)

// ── 上传 Markdown / 纯文本文件 ─────────────────────────────────
// POST /embeddings/upload
// multipart/form-data：file=<.md/.markdown/.txt>，可选 title / id / source
embeddingsRouter.post('/upload', uploadSingle, async (req, res) => {
  if (!req.file) {
    throw createHttpError(400, 'MISSING_FILE', '请上传文件，表单字段名为 file')
  }

  const originalName = String(req.file.originalname || '')
  if (!/\.(md|markdown|txt|text)$/i.test(originalName)) {
    throw createHttpError(415, 'UNSUPPORTED_FILE_TYPE', '仅支持 .md / .markdown / .txt 文件')
  }

  const text = req.file.buffer.toString('utf8')
  if (!text.trim()) {
    throw createHttpError(400, 'EMPTY_DOCUMENT', '文件内容为空')
  }
  if (text.length > MAX_TEXT_LENGTH) {
    throw createHttpError(413, 'DOCUMENT_TOO_LONG', `文档过长，最多 ${MAX_TEXT_LENGTH} 字符`)
  }

  const result = await addText(text, {
    id: req.body?.id || originalName,
    title: req.body?.title || originalName,
    source: req.body?.source || originalName,
    category: req.body?.category,
    chunkSize: req.body?.chunkSize,
    overlap: req.body?.overlap,
  })

  if (!result.ok) {
    throw createHttpError(400, result.code, result.message)
  }

  res.status(201).json({
    document: result.document,
    file: { name: originalName, size: req.file.size },
  })
})

// ── 缓存概况 / 清空 ────────────────────────────────────────────
embeddingsRouter.get('/stats', async (req, res) => {
  res.json({ stats: await cacheStats() })
})

embeddingsRouter.delete('/cache', async (req, res) => {
  await clearCache()
  res.json({ cleared: true })
})