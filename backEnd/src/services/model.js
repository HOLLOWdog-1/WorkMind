import { ChatOpenAI } from '@langchain/openai'
import { config } from '../config/index.js'
import { OllamaEmbeddings } from '@langchain/ollama'

export function createChatModel({ temperature = 0.7, streaming = false, callbacks = [] } = {}) {
    return new ChatOpenAI({
        model: config.ai.primaryModel,
        apiKey: config.ai.deepseekKey,
        configuration: { baseURL: 'https://api.deepseek.com/v1' },
        temperature,
        streaming,
        // 流式请求在最后一个 chunk 回传 token 用量（DeepSeek 兼容 OpenAI 的 stream_options）
        streamUsage: streaming,
        callbacks,
        timeout: 30000,
    })
}

/** 非流式实例：easyChat 等一次性返回的场景 */
export const chatModel = createChatModel({ temperature: 0.7, streaming: false })

/** 流式实例：/chat/stream 使用，单独实例避免两种调用方式互相污染 */
export const streamingModel = createChatModel({ temperature: 0.7, streaming: true })

export const createEmbeddings = () => {
    return new OllamaEmbeddings({
        model: config.ai.ollamaEmbedModel,
        baseUrl: config.ai.ollamaBaseUrl
    })
}

export const embeddings = createEmbeddings()