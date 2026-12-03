// server/src/services/rag/ingest.ts
// 把数据库里已向量化的切片装载成 MemoryVectorStore；§7.4 之后换成 pgvector 原生查询
import { Document } from '@langchain/core/documents'
import { MemoryVectorStore } from 'langchain/vectorstores/memory'
import { embeddings } from '../model.js'
import { loadVectorChunks } from '../../repositories/docRepo.js'

// 进程内单例；文档增删后调用 invalidateVectorStore 让下次检索重新装载
let store: MemoryVectorStore | null = null

export async function getVectorStore(): Promise<MemoryVectorStore> {
  if (store) return store

  const chunks = await loadVectorChunks()

  const docs = chunks.map(
    (c) =>
      new Document({
        pageContent: c.text,
        metadata: {
          docId: c.docId,
          title: c.title,
          category: c.category,
          source: c.source,
          index: c.index,
        },
      })
  )

  const vs = new MemoryVectorStore(embeddings)
  if (docs.length > 0) {
    // 向量已在入库时算好，这里直接装载，不再重复调用 embedding 接口
    await vs.addVectors(
      chunks.map((c) => c.embedding),
      docs
    )
  }

  store = vs
  return store
}

/** 文档增删后失效，下次检索重新从数据库装载 */
export function invalidateVectorStore(): void {
  store = null
}