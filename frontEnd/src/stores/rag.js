import request from '@/request'

/**
 * 知识库（RAG）接口封装
 * 后端路由：/embeddings
 */

/** 文档列表 + 缓存统计 */
export function listDocuments() {
  return request({ url: '/embeddings/documents', method: 'get', timeout: 15000 })
}

/** 直接提交纯文本 / Markdown 正文 */
export function addTextDocument(body) {
  return request({
    url: '/embeddings/text',
    method: 'post',
    body,
    // 切片 + 向量化可能较慢，单独放宽超时
    timeout: 120000,
  })
}

/** 上传 .md / .markdown / .txt 文件（FormData） */
export function uploadDocument(formData) {
  return request({
    url: '/embeddings/upload',
    method: 'post',
    body: formData,
    timeout: 120000,
  })
}

/** 文档详情（含切片原文） */
export function getDocument(id) {
  return request({
    url: `/embeddings/documents/${encodeURIComponent(id)}`,
    method: 'get',
    timeout: 15000,
  })
}

/** 删除文档 */
export function deleteDocument(id) {
  return request({
    url: `/embeddings/documents/${encodeURIComponent(id)}`,
    method: 'delete',
    timeout: 15000,
  })
}

/** 相似度检索 */
export function searchKnowledge(body) {
  return request({
    url: '/embeddings/search',
    method: 'post',
    body,
    timeout: 60000,
  })
}

/** 清空全部缓存 */
export function clearCache() {
  return request({ url: '/embeddings/cache', method: 'delete', timeout: 15000 })
}