// server/src/db/migrate.ts
// 读取 db/migrate/*.sql，按文件名顺序执行，schema_migrations 记录已执行版本
import fs from 'fs/promises'
import path from 'path'
import bcrypt from 'bcryptjs'
import { query, withTransaction, closeDb } from './db.js'

// 当前为 CommonJS 输出，直接使用 __dirname（tsx / node 均已提供）
const MIGRATIONS_DIR = path.resolve(__dirname, '../../db/migrate')

async function ensureMigrationTable(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id         TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `)
}

async function appliedIds(): Promise<Set<string>> {
  const { rows } = await query<{ id: string }>('SELECT id FROM schema_migrations')
  return new Set(rows.map(r => r.id))
}

/** 首次启动创建演示账号：demo / demo123 */
async function seedDemoUser(): Promise<void> {
  const hash = await bcrypt.hash('demo123', 10)
  await query(
    `INSERT INTO users (id, username, password_hash, role)
     VALUES ('user-demo', 'demo', $1, 'user')
     ON CONFLICT (id) DO NOTHING`,
    [hash]
  )
}

async function main(): Promise<void> {
  await ensureMigrationTable()
  const done = await appliedIds()

  const files = (await fs.readdir(MIGRATIONS_DIR))
    .filter(f => f.endsWith('.sql'))
    .sort()

  for (const file of files) {
    const id = file.replace(/\.sql$/, '')
    if (done.has(id)) {
      console.log(`⏭  ${id} 已执行`)
      continue
    }
    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf-8')
    await withTransaction(async (client) => {
      await client.query(sql)
      await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [id])
    })
    console.log(`✅ ${id}`)
  }

  await seedDemoUser()
  console.log('🎉 迁移完成')
}

main()
  .catch((e) => {
    console.error('❌ 迁移失败:', e)
    process.exitCode = 1
  })
  .finally(() => closeDb())