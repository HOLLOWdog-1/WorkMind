export const config = {
  app: {
    port: Number(process.env.PORT) || 3000,
    env: process.env.NODE_ENV || 'development',
    allowedOrigins: process.env.ALLOWED_ORIGINS?.split(',') || ['http://localhost:5173'],

  },
  ai: {
    deepseekKey: process.env.OPENAI_API_KEY,
    primaryModel: process.env.PRIMARY_MODEL,
    // 在线 embedding：阿里云百炼 OpenAI 兼容模式
    embedKey: process.env.EMBED_API_KEY,
    embedBaseUrl: process.env.EMBED_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    // 服务只给 url + key、不给模型名时留空即可
    embedModel: process.env.EMBED_MODEL || '',
  }
}