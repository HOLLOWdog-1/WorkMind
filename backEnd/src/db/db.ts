import pg from 'pg'
import { config } from '../config/index.js'
import { logger } from '../utils/logger.js'
import { error } from 'console'

const { Pool } = pg

export const pool = new Pool({
    connectionString: config.db.url,
    max: 10,
    idle_in_transaction_session_timeout: 30_000,
    connectionTimeoutMillis: 5_000
})

pool.on('error', (err) => {
    logger.error('db:pool error', {error: err.message})
})

// query: 实现一个pool.query的查询，入参为 text, params
export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: any[]): Promise<pg.QueryResult<T>> { 
    const start = Date.now()
    try {
        const res = await pool.query<T>(text, params)
        const duration = Date.now() - start
        logger.debug('db:query', { text, duration, rows: res.rowCount })
        return res
    } catch (err) {
        logger.error('db:query error', { text, error: (err as Error).message,sql: text.slice(0, 120), })
        throw err
    }
}


// 实现一个withTransaction方法，
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const  client = await pool.connect()
    try {
        await client.query('BEGIN')
        const result = await fn(client)
        await client.query('COMMIT')
        return result
    } catch(e) {
        await client.query('ROLLBACK')
        throw e
    } finally {
        client.release()
    }
}


// 关闭数据库
export async function closeDb(): Promise<void> {
  await pool.end()
}