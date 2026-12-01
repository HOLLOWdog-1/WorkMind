import pg from 'pg'
import Redis from 'ioredis'
import { config } from '../config/index.js'


async function main() {
  const pool = new pg.Pool({ connectionString: config.db.url })
  try {
    const { rows } = await pool.query(`
      SELECT version() AS pg_version,
             (SELECT extversion FROM pg_extension WHERE extname = 'vector') AS vector_version
    `)
    console.log('✅ PostgreSQL:', rows[0].pg_version.split(',')[0])
    console.log('✅ pgvector  :', rows[0].vector_version ?? '未安装（检查 init.sql）')
  } catch (e) {
    console.error('❌ PostgreSQL 连接失败:', (e as Error).message)
    process.exitCode = 1
  } finally {
    await pool.end()
  }

  const redis = new Redis(config.redis.url, { lazyConnect: true, maxRetriesPerRequest: 1 })
  try {
    await redis.connect()
    await redis.set('workmind:ping', 'pong', 'EX', 10)
    const v = await redis.get('workmind:ping')
    console.log('✅ Redis     :', v === 'pong' ? '读写正常' : '读写异常')
  } catch (e) {
    console.error('❌ Redis 连接失败:', (e as Error).message)
    process.exitCode = 1
  } finally {
    redis.disconnect()
  }
}

main()