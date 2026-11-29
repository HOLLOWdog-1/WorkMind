import { StateGraph, END, START, Annotation, messagesStateReducer } from '@langchain/langgraph'
import { ToolNode } from '@langchain/langgraph/prebuilt'
import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { agentTools as allTools } from './tools.js'
import { logger } from '../../utils/logger.js'
import { createChatModel } from '../model.js'

const MAX_STEPS = 8

// ── Agent System Prompt ────────────────────────────────────────
const AGENT_SYSTEM = `你是 WorkMind AI 任务助手，专门处理办公场景的复杂任务。

可用工具：
- bingSearch：联网搜索最新信息
- searchKnowledgeBase：从本地知识库检索文档
- calculate：数学计算（金额、工期等）
- getCurrentDate：日期查询
- saveReport：生成并保存分析报告
- sendNotification：发送通知

工作原则：
1. 先理解任务的完整需求，想好需要哪些步骤
2. 按最少工具调用完成任务，避免重复查询
3. 获取到足够信息后立刻生成最终回答，不要继续无谓的工具调用
4. 回答要完整、准确，必要时生成报告

注意：每次只调用一个工具，等结果回来再决定下一步；最多执行 ${MAX_STEPS} 步。`

// ── 状态：messages 是 LangGraph 约定字段，ToolNode 默认读它 ─────
const State = Annotation.Root({
    messages: Annotation({ reducer: messagesStateReducer, default: () => [] }),
    steps: Annotation({ reducer: (_, next) => next, default: () => 0 }),
})

const agentModel = createChatModel({ temperature: 0, streaming: true })
// bindTools 做一次即可，放进节点里每轮重复绑定是白费性能
const modelWithTools = agentModel.bindTools(allTools)
const toolNode = new ToolNode(allTools)

// agent 节点：让模型决定下一步
async function agentNode(params) {
    const res = await modelWithTools.invoke([
        new SystemMessage(AGENT_SYSTEM),
        ...params.messages,
    ])
    return { messages: [res], steps: params.steps + 1 }
}

// 路由：有工具调用且未超步数 → 继续；否则结束
function shouldContinue(state) {
    if (state.steps >= MAX_STEPS) {
        logger.warn('agent: max steps reached', { steps: state.steps })
        return '__end__'
    }
    const last = state.messages[state.messages.length - 1]
    return last.tool_calls?.length ? 'tools' : '__end__'
}

const agentGraph = new StateGraph(State)
    .addNode('agent', agentNode)
    .addNode('tools', toolNode)
    .addEdge(START, 'agent')
    .addConditionalEdges('agent', shouldContinue, {
        tools: 'tools',
        __end__: END
    })
    .addEdge('tools', 'agent')
    .compile()

// ── 流式执行 Agent，推送每一步的状态 ─────────────────────────
/**
 * @param {string}   task     - 用户输入的任务
 * @param {function} onEvent  - 事件回调，参数 (type, data)
 *
 * onEvent 的 type：
 *   'tool_call'    → 模型决定调用某个工具（含工具名和参数）
 *   'tool_result'  → 工具执行完成（含执行结果）
 *   'token'        → 最终回答的流式 token
 *   'done'         → 全部完成
 *   'error'        → 出错
 */
export async function runagent(task, onEvent = () => { }) {
    logger.info('agent: start', { task: task.slice(0, 60) })

    try {
        let step = 0

        for await (const event of agentGraph.streamEvents(
            { messages: [new HumanMessage(task)], steps: 0 },
            { version: 'v2' },
        )) {
            const { event: type, name, data } = event

            if (type === 'on_tool_start') {
                step += 1
                // ToolNode 传进来的 input 可能是 { input: '{"expression":"..."}' }，展平成真正的参数
                let args = data?.input
                if (args && typeof args.input === 'string') {
                    try {
                        args = JSON.parse(args.input)
                    } catch {
                        // 不是 JSON 就保持原样
                    }
                }
                onEvent('tool_call', {
                    step,
                    toolName: name,
                    label: getToolLabel(name),
                    args,
                })
            } else if (type === 'on_tool_end') {
                const output = data?.output?.content ?? data?.output
                onEvent('tool_result', { step, toolName: name, result: String(output ?? '') })
            } else if (type === 'on_chat_model_stream') {
                // 只转发最终回答的文本；工具调用的 chunk 没有正文，会被过滤掉
                const text = data?.chunk?.content
                if (typeof text === 'string' && text) onEvent('token', { token: text })
            }
        }

        onEvent('done', { step })
        logger.info('agent: done', { steps: step })
    } catch (error) {
        logger.error('agent: failed', { error: error?.message })
        onEvent('error', { message: error?.message || 'Agent 执行失败' })
    }
}

// 工具中文标签（前端展示用）
function getToolLabel(toolName) {
    const labels = {
        bingSearch: '联网搜索',
        searchKnowledgeBase: '检索知识库',
        calculate: '数学计算',
        getCurrentDate: '日期查询',
        saveReport: '生成报告',
        sendNotification: '发送通知',
    }
    return labels[toolName] || toolName
}

// 获取工具列表（供前端展示可用工具）
export function getToolList() {
    return allTools.map((t) => ({
        name: t.name,
        label: getToolLabel(t.name),
        description: t.description,
    }))
}