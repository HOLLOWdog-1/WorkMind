// server/src/index.js
// 服务端入口：注册中间件、路由、启动服务
import 'dotenv/config' // 必须最先加载，供 config 读取 .env
import express from 'express'
import helmet from 'helmet'
import compression from 'compression'
import cors from 'cors'
import { config } from './config/index.js'

import { requestLogger, apiKeyAuth, errorMiddleware } from './middleware/index.js'
import { logger } from './utils/logger.js'
import { healthRouter } from './routes/health.js'
import { chatRouter } from './routes/chat.js'
import { embeddingsRouter } from './routes/embeddings.js'
import { agentRouter } from './routes/agent.js'
import { erpRouter } from './routes/erp.js'
import { workflowRouter } from './routes/workflow.js'

const app = express()

// ── 基础中间件 ─────────────────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }))
app.use(compression())
app.use(cors({
  origin: config.app.allowedOrigins,
  credentials: true,
}))
app.use(express.json({ limit: '5mb' }))
app.use(requestLogger)
app.use(apiKeyAuth)

// ── 路由注册 ───────────────────────────────────────────────────
app.use('/health',        healthRouter)
app.use('/chat',  chatRouter )
app.use('/embeddings', embeddingsRouter)
app.use('/agent', agentRouter)
app.use('/erp', erpRouter)
app.use('/workflow', workflowRouter)

// 404（Express 5：不写路径即为全匹配兜底，裸 '*' 会触发 path-to-regexp 报错）
app.use((req, res) => {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `接口不存在：${req.method} ${req.originalUrl || req.url}`,
      status: 404,
      traceId: req.traceId,
    },
  })
})

// 错误处理（必须在所有路由之后）
app.use(errorMiddleware)

// ── 启动 ───────────────────────────────────────────────────────
const server = app.listen(config.app.port, () => {
  logger.info('server started', {
    port: config.app.port,
    env:  config.app.env,
  })
  console.log(`\n🚀 WorkMind Server 已启动`)
  console.log(`   地址: http://localhost:${config.app.port}`)
  console.log(`   健康检查: http://localhost:${config.app.port}/health\n`)
})

// ── 优雅退出 ───────────────────────────────────────────────────
async function shutdown(signal) {
  logger.info('shutdown', { signal })
  server.close(() => {
    logger.info('server closed')
    process.exit(0)
  })
  // 最多等 10s
  setTimeout(() => process.exit(1), 10000)
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT',  () => shutdown('SIGINT'))

process.on('uncaughtException', (err) => {
  logger.error('uncaughtException', { error: err.message })
  process.exit(1)
})

export default app
