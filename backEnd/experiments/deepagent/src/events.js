const TOOL_LABELS = {
  // Deep Agents 内置
  task:        '委派子任务',
  write_todos: '更新任务计划',
  read_file:   '读取文件',
  write_file:  '写入文件',
  edit_file:   '编辑文件',
  ls:          '浏览目录',
  glob:        '查找文件',
  grep:        '搜索文件内容',
  // 业务工具
  webSearch:   '联网搜索',
  readKnowledgeBase:    '检索知识库',
  calculate:   '数学计算',
}

export function toolLabel(name) {
    return TOOL_LABELS[name] || name
}


export function normalizeEvent(event, {onlyNodes} = {}) {
    const {event: type, name, data, metadata} = event
    const node = metadata?.langgraph_node

    if (onlyNodes?.length && node && !onlyNodes.includes(node)) return null


    if(type === 'on_tool_start') {
        return {
            type: 'tool_call',
            data: {
                toolName: name,
                label: toolLabel(name),
                args: data?.input,
                node
            }
        }
    }

    if(type === 'on_tool_end') {
        let result = data?.output?.content ?? data?.output
        if(typeof result === 'string') {
            try {
                result = JSON.parse(result)
            } catch (error) { }
        }
        const resultText = typeof result === 'string' ? result : JSON.stringify(result)

        return {
            type: 'tool_result',
            data: { toolName: name, result, resultText, node },
        }
    }

    if(type === 'on_chat_model_stream') {
        const chunk = data?.chunk
        // 工具调用的参数块不算正文
        if (chunk?.tool_call_chunks?.length) return null

        const text = typeof chunk?.content === 'string'
            ? chunk.content
            : Array.isArray(chunk?.content)
                ? chunk.content.filter(c => c?.type === 'text').map(c => c.text).join('')
                : ''

        if (text) {
            return {
                type: 'token',
                data: {token: text, node}
            }
        }
    }

    return null
}