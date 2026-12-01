// server/src/repositories/profileRepo.ts
// 用户画像：原 services/profile.js 里的 Map 落库，data 为 JSONB
import { query } from '../db/db.js'

export type ProfileData = Record<string, unknown>

export async function getProfile(userId: string): Promise<ProfileData | null> {
  const { rows } = await query<{ data: ProfileData }>(
    `SELECT data FROM profiles WHERE user_id = $1`,
    [userId]
  )
  return rows[0]?.data ?? null
}

export async function upsertProfile(userId: string, profile: ProfileData): Promise<void> {
  await query(
    `INSERT INTO profiles (user_id, data, updated_at)
     VALUES ($1, $2::jsonb, now())
     ON CONFLICT (user_id)
     DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
    [userId, JSON.stringify(profile)]
  )
}


export async function deleteProfile(userId: string): Promise<boolean> {
  const res = await query(`DELETE FROM profiles WHERE user_id = $1`, [userId])
  return (res.rowCount ?? 0) > 0
}