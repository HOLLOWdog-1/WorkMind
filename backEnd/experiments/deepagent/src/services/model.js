import { ChatOpenAI } from '@langchain/openai'

export function createModel({temperature = 0} = {}) {
    const api = process.env.DEEPSEEK_API_KEY

    if(!api) {
        throw new Error('缺少有效的apikey')
    }

    // 系统环境里可能残留非 URL 的 DEEPSEEK_BASE_URL（dotenv 不会覆盖已有变量）
    const baseURL = /^https?:\/\//.test(process.env.DEEPSEEK_BASE_URL ?? '')
        ? process.env.DEEPSEEK_BASE_URL
        : 'https://api.deepseek.com'

    return new ChatOpenAI({
        model: process.env.PRIMARY_MODEL || 'deepseek-chat',
        apiKey: api,
        configuration: { baseURL },
        temperature
    })


}