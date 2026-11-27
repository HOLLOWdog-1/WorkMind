import { ChatOpenAI } from '@langchain/openai'
import { config } from '../config/index.js'

export function createChatModel({ temperature = 0.7, streaming = false, callbacks = [] } = { }) {
    return new ChatOpenAI({
        model: config.ai.primaryModel,
        apiKey: config.ai.deepseekKey,
        configuration: { baseURL: 'https://api.deepseek.com/v1' },
        temperature,
        streaming,
        callbacks,
        timeout: 30000,
    })
}

export const chatModel = createChatModel({temperature: 0.7, streaming: false})