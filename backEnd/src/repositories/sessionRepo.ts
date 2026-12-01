import { HumanMessage, AIMessage, SystemMessage } from '@langchain/core/messages'
import type { BaseMessage } from '@langchain/core/messages'
import { query } from '../db/db.js'
import type { SessionSummary } from '../types/domain.js'

// 这个方法作用是基于sessionid读取数据库内容，然后返回一个SessionSummary对象
export async function ensureSession(
  sessionId: string,
  userId: string,
  role: string
): Promise<void> {
  await query(
    `INSERT INTO sessions (id, user_id, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET updated_at = now()`,
    [sessionId, userId, role]
  )
}


// 读取会话历史：默认只取最近 limit 条，再按时间正序返回给模型
export async function getHistory(sessionId: string, limit = 20): Promise<BaseMessage[]> {
  const { rows } = await query<{ role: string; content: string }>(
    `SELECT role, content FROM (
       SELECT role, content, id FROM messages
       WHERE session_id = $1 ORDER BY id DESC LIMIT $2
     ) t ORDER BY id ASC`,
    [sessionId, limit]
  )

  return rows.map((r) => {
    if (r.role === 'user') return new HumanMessage(r.content)
    if (r.role === 'assistant') return new AIMessage(r.content)
    return new SystemMessage(r.content)
  })
}

// 这个方法根据橘色的roleOf方法，返回一个role字符串，表示当前消息的角色类型
function roleOf(m: BaseMessage): 'user' | 'assistant' | 'system' {
  const t = m._getType()
  if (t === 'human') return 'user'
  if (t === 'ai') return 'assistant'
  return 'system'
}


function contentOf(m: BaseMessage): string {
  return typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
}

/** 批量追加消息（一轮问答一次写入，减少往返） */
export async function appendMessages(
  sessionId: string,
  messages: BaseMessage[]
): Promise<void> {
  if (messages.length === 0) return

  const params: unknown[] = []
  const tuples: string[] = []

  messages.forEach((m, i) => {
    const base = i * 3
    params.push(sessionId, roleOf(m), contentOf(m))
    tuples.push(`($${base + 1}, $${base + 2}, $${base + 3})`)
  })

  await query(
    `INSERT INTO messages (session_id, role, content) VALUES ${tuples.join(', ')}`,
    params
  )
  await query(`UPDATE sessions SET updated_at = now() WHERE id = $1`, [sessionId])
}

export async function clearHistory(sessionId: string): Promise<void> {
  await query(`DELETE FROM messages WHERE session_id = $1`, [sessionId])
}

export async function listSessions(userId?: string): Promise<SessionSummary[]> {
  const { rows } = await query<{ id: string; message_count: number }>(
    `SELECT s.id, COUNT(m.id)::int AS message_count
     FROM sessions s
     LEFT JOIN messages m ON m.session_id = s.id
     WHERE ($1::text IS NULL OR s.user_id = $1)
     GROUP BY s.id
     ORDER BY MAX(s.updated_at) DESC
     LIMIT 100`,
    [userId ?? null]
  )
  return rows.map(r => ({ id: r.id, messageCount: r.message_count }))
}