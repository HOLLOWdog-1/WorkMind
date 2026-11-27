// server/src/routes/chat.js
// 对话路由：流式对话 + 缓存 + 会话管理 + 画像
import express from 'express'
import { HumanMessage, AIMessage, SystemMessage } from '@langchain/core/messages'
import { chatModel } from '../services/model.js'
export const chatRouter = express.Router()

chatRouter.post('/easyChat', async (req, res) => {
    // 同时支持 ?message=xxx 和 JSON body { "message": "xxx" }
    const message = req.query.message ?? req.body?.message

    if (typeof message !== 'string' || message.trim() === '') {
        return res.status(400).json({ error: { message: '缺少 message 参数' } })
    }

    const result = await chatModel.invoke([
        new SystemMessage('你是 WorkMind AI，一个智能办公助手。'),
        new HumanMessage(message),
    ])

    res.json({ content: result.content })
})