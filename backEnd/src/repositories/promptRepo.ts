// server/src/repositories/promptRepo.ts
// Prompt 模板：原 services/prompt.js 里的 Map 落库
import { query } from '../db/db.js'

export interface PromptRecord {
  id: string
  name: string
  description: string
  content: string
  builtin: boolean
  createdAt: string
}

interface PromptRow {
  id: string
  name: string
  description: string
  content: string
  builtin: boolean
  created_at: Date
}

function toRecord(r: PromptRow): PromptRecord {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    content: r.content,
    builtin: r.builtin,
    createdAt: new Date(r.created_at).toISOString(),
  }
}

/** 内置在前，自定义按创建时间倒序 */
export async function listPrompts(): Promise<PromptRecord[]> {
  const { rows } = await query<PromptRow>(
    `SELECT id, name, description, content, builtin, created_at
     FROM prompt_templates
     ORDER BY builtin DESC, created_at DESC`
  )
  return rows.map(toRecord)
}

export async function getPrompt(id: string): Promise<PromptRecord | null> {
  const { rows } = await query<PromptRow>(
    `SELECT id, name, description, content, builtin, created_at
     FROM prompt_templates WHERE id = $1`,
    [id]
  )
  const row = rows[0]
  return row ? toRecord(row) : null
}

export async function insertPrompt(p: Omit<PromptRecord, 'createdAt'>): Promise<PromptRecord> {
  const { rows } = await query<PromptRow>(
    `INSERT INTO prompt_templates (id, name, description, content, builtin)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, description, content, builtin, created_at`,
    [p.id, p.name, p.description, p.content, p.builtin]
  )
  const row = rows[0]
  if (!row) throw new Error('prompt 写入失败')
  return toRecord(row)
}

/** 首次访问时补齐内置 prompt，重复执行无副作用 */
export async function seedBuiltinPrompts(
  presets: Array<{ id: string; name: string; description: string; content: string }>
): Promise<void> {
  for (const preset of presets) {
    await query(
      `INSERT INTO prompt_templates (id, name, description, content, builtin)
       VALUES ($1, $2, $3, $4, true)
       ON CONFLICT (id) DO NOTHING`,
      [preset.id, preset.name, preset.description, preset.content]
    )
  }
}

export async function deletePrompt(id: string): Promise<boolean> {
  const res = await query(`DELETE FROM prompt_templates WHERE id = $1`, [id])
  return (res.rowCount ?? 0) > 0
}