export const config = {
  app: {
    port: Number(process.env.PORT) || 3000,
    env: process.env.NODE_ENV || 'development',
    allowedOrigins: process.env.ALLOWED_ORIGINS?.split(',') || ['http://localhost:5173'],

  },
  ai: {
    deepseekKey: process.env.OPENAI_API_KEY,
    primaryModel: process.env.PRIMARY_MODEL
  }
}