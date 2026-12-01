import { createDeepAgent } from 'deepagents'
import { createModel } from './services/model.js'
import tools from './tools.js'
import { researcher } from './subagents.js'


const systemPrompt = `你是 WorkMind AI 深度任务助手，处理复杂的办公任务。

工作方法：
1. 接到任务后，先用 write_todos 列出执行计划，并在推进过程中更新完成状态。
2. 需要外部资讯或公司制度时，把检索类子任务委派给 researcher 子代理（用 task 工具），不要自己反复搜索。
3. 资料齐备后，把最终成果写入虚拟文件（write_file），路径放在 reports/ 或 notes/ 下。
4. 最后用一段简洁中文向用户汇报：结论、关键数据、产出文件路径。

约束：
- 不要编造资料；查不到就说查不到。
- 不要为了凑步骤而调用工具，信息够了就收尾。`


export function createWorkAgent() {
    return createDeepAgent({
        model: createModel({temperature: 0}),
        tools,
        systemPrompt,
        subagents: [researcher]
    })
}