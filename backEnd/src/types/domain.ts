// server/src/types/domain.ts
// 领域模型：数据库行、API 请求/响应、RAG 检索结果

export type UserRole = 'user' | 'manager' | 'director' | 'admin'

export interface User {
  id: string
  username: string
  passwordHash: string
  role: UserRole
  createdAt: Date
}

export interface AuthUser {
  id: string
  username: string
  role: UserRole
}

export interface Profile {
  name?: string
  dept?: string
  techLevel?: '初级' | '中级' | '高级' | '架构师'
  primaryStack?: string[]
  currentGoal?: string
  prefersShort?: boolean
  prefersCode?: boolean
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
}

export interface SessionSummary {
  id: string
  messageCount: number
}

export interface DocumentMeta {
  id: string
  title: string
  fileName: string
  category: string
  chunks: number
  chars: number
  preview: string
  uploadedAt: string
}

export interface RetrievedDoc {
  content: string
  score: number
  title: string
  docId: string
  /** 该切片在文档内的序号（从 0 开始） */
  index: number
  category: string
  preview: string
  /** 来自哪一路召回：vector / bm25 / hybrid / rerank */
  source?: 'vector' | 'bm25' | 'hybrid' | 'rerank'
}

export interface RagEvalCase {
  id: string
  question: string
  referenceAnswer: string
  /** 参考答案里必须被检索上下文覆盖的要点 */
  keyPoints: string[]
  /** 期望命中的文档标题（评估召回用） */
  expectedDocs: string[]
}

export interface RagEvalResult {
  id: string
  question: string
  contextRecall: number
  faithfulness: number
  answerRelevance: number
  retrievedDocs: string[]
  answer: string
  error?: string
}