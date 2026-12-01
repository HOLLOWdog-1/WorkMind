// server/src/repositories/applicationRepo.ts
import { query } from '../db/db.js'

export interface ApplicationRecord {
  id: string
  userId: string | null
  formType: string
  formData: Record<string, unknown>
  status: string
  totalAmount: number | null
  createdAt: string
}

interface AppRow {
  id: string
  user_id: string | null
  form_type: string
  form_data: Record<string, unknown>
  status: string
  total_amount: string | null
  created_at: string
}


function toRecord(r: AppRow): ApplicationRecord {
  return {
    id: r.id,
    userId: r.user_id,
    formType: r.form_type,
    formData: r.form_data,
    status: r.status,
    totalAmount: r.total_amount === null ? null : Number(r.total_amount),
    createdAt: new Date(r.created_at).toISOString(),
  }
}

export async function createApplication(input: {
  id: string
  userId: string | null
  formType: string
  formData: Record<string, unknown>
  totalAmount: number | null
}): Promise<void> {
  await query(
    `INSERT INTO applications (id, user_id, form_type, form_data, total_amount)
     VALUES ($1,$2,$3,$4::jsonb,$5)`,
    [input.id, input.userId, input.formType,
     JSON.stringify(input.formData), input.totalAmount]
  )
}


export async function listApplications(): Promise<ApplicationRecord[]> {
  const { rows } = await query<AppRow>(
    `SELECT * FROM applications ORDER BY created_at DESC LIMIT 100`
  )
  return rows.map(toRecord)
}

export async function getApplication(id: string): Promise<ApplicationRecord | null> {
  const { rows } = await query<AppRow>(`SELECT * FROM applications WHERE id = $1`, [id])
  const row = rows[0]
  return row ? toRecord(row) : null
}


export async function updateStatus(id: string, status: string): Promise<void> {
  await query(
    `UPDATE applications SET status = $2, updated_at = now() WHERE id = $1`,
    [id, status]
  )
}

export async function appendApprovalLog(input: {
  applicationId: string
  approverRole: string
  action: string
  comment?: string
}): Promise<void> {
  await query(
    `INSERT INTO approval_logs (application_id, approver_role, action, comment)
     VALUES ($1,$2,$3,$4)`,
    [input.applicationId, input.approverRole, input.action, input.comment ?? null]
  )
}