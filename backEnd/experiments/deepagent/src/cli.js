import "dotenv/config"

import { createWorkAgent } from "./agent.js"
import { normalizeEvent } from "./events.js"

const task = process.argv.slice(2).join(' ') || '对比 Vue3 和 React 2024 年的最新状态，生成一份技术选型简报，写入 reports/tech-selection.md'

console.log(`\n任务${task}\n`)


const agent = await createWorkAgent()

let toolSteps = 0
let todos = []

for await (const event of agent.streamEvents(
    { messages: [{ role: 'user', content: task }] },
    { version: 'v2' }
)) {
    const mapped = normalizeEvent(event)

    if (!mapped) continue

    if (mapped.type === 'tool_call') {
        toolSteps++
        const { toolName, label, args } = mapped.data
        console.log(`\n[${toolSteps}] ${label}（${toolName}）`)

        if (args && Object.keys(args).length) {
            console.log(JSON.stringify(args, null, 2).slice(0, 500))

        }

        if (toolName === 'write_todos') {
            todos = args?.todos ?? todos
            console.log('todos is here', todos)
        }

    }

    if (mapped.type === 'tool_result') {
        console.log(`[完成] ${String(mapped.data.resultText ?? '').slice(0, 300)}`)
    }

    if (mapped.type === 'token') {
        process.stdout.write(mapped.data.token)
    }
}

console.log(`\n\n────────────`)
console.log(`工具调用次数：${toolSteps}`)

if (todos.length) {
    console.log('最终计划：')
    for (const t of todos) console.log(`  - [${t.status || '?'}] ${t.content || t.title || JSON.stringify(t)}`)
}