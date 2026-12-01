// server/src/repositories/approvalRepo.ts
// ERP 审批任务：原 services/erp/approval.js 里的 Map 落库，整份任务存 JSONB
import { query } from '../db/db.js'

export type ApprovalTaskData = Record<string, unknown>

export async function saveApprovalTask(id: string, task: ApprovalTaskData): Promise<void> {
  await query(
    `INSERT INTO approval_tasks (id, task, updated_at)
     VALUES ($1, $2::jsonb, now())
     ON CONFLICT (id)
     DO UPDATE SET task = EXCLUDED.task, updated_at = now()`,
    [id, JSON.stringify(task)]
  )
}

export async function getApprovalTask(id: string): Promise<ApprovalTaskData | null> {
  const { rows } = await query<{ task: ApprovalTaskData }>(
    `SELECT task FROM approval_tasks WHERE id = $1`,
    [id]
  )
  return rows[0]?.task ?? null
}