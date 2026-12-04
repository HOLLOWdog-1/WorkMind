export const config = {
  app: {
    port: Number(process.env.PORT) || 3000,
    env: process.env.NODE_ENV || 'development',
    allowedOrigins: process.env.ALLOWED_ORIGINS?.split(',') || ['http://localhost:5173'],
    // 最简访问凭证：配置后所有接口（/health 除外）要求 X-API-Key；留空则不校验
    apiKey: process.env.API_KEY || '',
  },
  ai: {
    deepseekKey: process.env.OPENAI_API_KEY,
    primaryModel: process.env.PRIMARY_MODEL,
    // 在线 embedding：阿里云百炼 OpenAI 兼容模式
    embedKey: process.env.EMBED_API_KEY,
    embedBaseUrl: process.env.EMBED_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    // 服务只给 url + key、不给模型名时留空即可
    embedModel: process.env.EMBED_MODEL || '',
  },
  // server/src/config/index.js —— 在 config 对象内追加
  db: {
    url: process.env.DATABASE_URL || 'postgres://workmind:workmind_dev@localhost:5434/workmind',
  },
  redis: {
    url: process.env.REDIS_URL || 'redis://localhost:6380',
  },
  auth: {
    secret:    process.env.JWT_SECRET || 'dev-only-change-me',
    expiresIn: process.env.JWT_EXPIRES_IN || '2h',
  },
  rag: {
    hybrid:  process.env.HYBRID_SEARCH_ENABLED !== 'false',
    rerank:  process.env.RERANK_ENABLED !== 'false',
    embedDim: 1024,   // bge-m3 维度；换模型必须同步改
  },
}


export const validateConfig = () => {
  // server/src/config/index.js —— validateConfig() 末尾
  if (config.app.env === 'production' && config.auth.secret.includes('dev-only')) {
    throw new Error('生产环境必须设置 JWT_SECRET')
  }
}