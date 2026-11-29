// server/src/services/workflow/workflows.js
// 四个内置工作流模板：每个工作流是一系列固定步骤的 LangGraph 图
// 和 Agent 的区别：工作流步骤是开发者提前设计好的，不由模型自主决定

//● 周报：extract_highlights → identify_risks → human_review → generate_report
// ● 会议纪要：extract_attendees → extract_conclusions → extract_actions → human_review → generate_minutes
// ● 邮件润色：analyze_intent → check_issues → human_review → polish_email
// ● PRD：extract_features → identify_constraints → human_review → generate_prd
import { StateGraph, END, START, Annotation } from '@langchain/langgraph'
import { ChatPromptTemplate } from '@langchain/core/prompts'
import { StringOutputParser } from '@langchain/core/output_parsers'
import { MemorySaver } from '@langchain/langgraph'
import { createChatModel } from '../model.js'
import { logger } from '../../utils/logger.js'


const model = createChatModel({ temperature: 0.7, streaming: true })

const model0 = createChatModel({ temperature: 0 })

const parser = new StringOutputParser()

const checkpointer = new MemorySaver()

// 工作流1 周报生成
export function buildWeeklyReport() {
    const state = Annotation.Root({
        points: Annotation({ reducer: (_, n) => n, default: () => '' }), //用户填写的工作要点
        dept: Annotation({ reducer: (_, n) => n, default: () => '' }), // 部门名称
        highlights: Annotation({ reducer: (_, n) => n, default: () => '' }), // 工作亮点
        risks: Annotation({ reducer: (_, n) => n, default: () => '' }), // 风险
        nextPlan: Annotation({ reducer: (_, n) => n, default: () => '' }), // 下周计划
        report: Annotation({ reducer: (_, n) => n, default: () => '' }), // 最终周报
        humanFeedback: Annotation({ reducer: (_, n) => n, default: () => '' }), // 人工回复
    })

    // 节点1 提炼本周亮点
    async function extractHighlight(params) {
        logger.info('workflow: weekly -> extractHighlight')
        const chain = ChatPromptTemplate.fromMessages([
            ['system', '你是写作助手，从工作要点中提炼亮点。输出3-5条，每条一行，用"• "开头，不超过30字。'],
            ['human', '工作要点\n{points}']
        ]).pipe(model).pipe(parser)

        const highlights = await chain.invoke({ points: params.points })

        return { highlights }
    }
    // 节点2 识别风险和阻塞
    async function identifyRisks(params) {
        logger.info('workflow: weekly -> risks')

        const chain = ChatPromptTemplate.fromMessages([
            ['system', '从工作内容中识别风险和阻塞项。如果没有明显风险，输出"本周无明显风险项"。输出2-3条，每条一行。'],
            ['human', '工作内容\n{content}']
        ]).pipe(model0).pipe(parser)

        const content = `${params.points}\n${params.highlights}`
        const risks = await chain.invoke({ content })

        return { risks }

    }
    // 节点3  人工审核暂停点
    async function humanInLoop(params) {
        logger.info('workflow: weekly -> humanInLoop')
        return {}
    }

    // 节点4 生产完整周报
    async function generateReport(params) {
        logger.info('workflow: weekly -> final report')

        const feedbackNote = params.humanFeedback ? `\n\n注意事项: ${params.humanFeedback}` : ''

        const chain = ChatPromptTemplate.fromMessages([
            ['system', `你是专业的报告撰写助手，生成结构清晰的周报。${feedbackNote}`],
            ['human', `部门：{dept}
本周工作亮点：
{highlights}

风险与阻塞：
{risks}

请生成一份完整的周工作报告，格式：
## 本周工作总结
（整合亮点，用叙述方式）

## 主要成果
（具体成果，带数据更好）

## 风险与阻塞
（风险项及应对措施）

## 下周计划
（3-5条，具体可执行）`],
        ]).pipe(model).pipe(parser)

        const report = await chain.invoke({
            dept: params.dept || '研发部',
            highlights: params.highlights,
            risks: params.risks
        })

        return { report }
    }

    return new StateGraph(state)
    .addNode('extractHighlight', extractHighlight)
    .addNode('identifyRisks', identifyRisks)
    .addNode('humanInLoop', humanInLoop)
    .addNode('generateReport', generateReport)
    .addEdge(START, 'extractHighlight')
    .addEdge('extractHighlight', 'identifyRisks')
    .addEdge('identifyRisks', 'humanInLoop')
    .addEdge('humanInLoop', 'generateReport')
    .addEdge('generateReport', END)
    .compile({
        checkpointer,
        interruptBefore: ['humanInLoop']
    })

}

// 工作流2 会议纪要
// 流程：原始记录 -> 提取参会人议题 -> 提取结论 -> 整理行动项 -> 人工审核 -> 生成纪要
export function buildMeetingMinutes() {
    const state = Annotation.Root({
        rawNote: Annotation({ reducer: (_, n) => n, default: () => '' }), // 原始会议记录
        attendees: Annotation({ reducer: (_, n) => n, default: () => '' }), // 参会人
        topics: Annotation({ reducer: (_, n) => n, default: () => '' }), // 议题
        conclusions: Annotation({ reducer: (_, n) => n, default: () => '' }), // 结论
        actions: Annotation({ reducer: (_, n) => n, default: () => '' }), // 行动项
        minutes: Annotation({ reducer: (_, n) => n, default: () => '' }), // 最终纪要
        humanFeedback: Annotation({ reducer: (_, n) => n, default: () => '' }),
    })

    // 节点1 提取参会人与议题
    async function extractAttendees(params) {
        logger.info('workflow: meeting -> extractAttendees')

        const attendeesChain = ChatPromptTemplate.fromMessages([
            ['system', '从会议记录中提取参会人员，一行一个；没有提到就输出"未提及"。'],
            ['human', '会议记录\n{rawNote}']
        ]).pipe(model0).pipe(parser)

        const topicsChain = ChatPromptTemplate.fromMessages([
            ['system', '从会议记录中提取讨论议题，1-3 条，每条一行。'],
            ['human', '会议记录\n{rawNote}']
        ]).pipe(model0).pipe(parser)

        const [attendees, topics] = await Promise.all([
            attendeesChain.invoke({ rawNote: params.rawNote }),
            topicsChain.invoke({ rawNote: params.rawNote }),
        ])

        return { attendees, topics }
    }

    // 节点2 提取结论
    async function extractConclusions(params) {
        logger.info('workflow: meeting -> extractConclusions')

        const chain = ChatPromptTemplate.fromMessages([
            ['system', '根据会议记录和议题提取明确结论，每条一行；没有结论就输出"无明确结论"。'],
            ['human', '会议记录\n{rawNote}\n\n议题\n{topics}']
        ]).pipe(model0).pipe(parser)

        const conclusions = await chain.invoke({
            rawNote: params.rawNote,
            topics: params.topics
        })

        return { conclusions }
    }

    // 节点3 整理行动项
    async function extractActions(params) {
        logger.info('workflow: meeting -> extractActions')

        const chain = ChatPromptTemplate.fromMessages([
            ['system', '把结论整理成行动项。每行格式：负责人 ｜ 事项 ｜ 截止时间，未知写"待定"。'],
            ['human', '结论\n{conclusions}']
        ]).pipe(model0).pipe(parser)

        const actions = await chain.invoke({ conclusions: params.conclusions })

        return { actions }
    }

    // 节点4 人工审核暂停点
    async function humanInLoop(params) {
        logger.info('workflow: meeting -> humanInLoop')
        return {}
    }

    // 节点5 生成完整纪要
    async function generateMinutes(params) {
        logger.info('workflow: meeting -> final minutes')

        const feedbackNote = params.humanFeedback ? `\n\n注意事项: ${params.humanFeedback}` : ''

        const chain = ChatPromptTemplate.fromMessages([
            ['system', `你是会议纪要撰写助手，输出结构清晰的 Markdown。${feedbackNote}`],
            ['human', `会议原始记录：
{rawNote}

参会人员：
{attendees}

议题：
{topics}

结论：
{conclusions}

行动项：
{actions}

请生成完整会议纪要，格式：
# 会议纪要
## 参会人员
## 议题
## 讨论结论
## 行动项`]
        ]).pipe(model).pipe(parser)

        const minutes = await chain.invoke({
            rawNote: params.rawNote,
            attendees: params.attendees,
            topics: params.topics,
            conclusions: params.conclusions,
            actions: params.actions
        })

        return { minutes }
    }

    return new StateGraph(state)
    .addNode('extractAttendees', extractAttendees)
    .addNode('extractConclusions', extractConclusions)
    .addNode('extractActions', extractActions)
    .addNode('humanInLoop', humanInLoop)
    .addNode('generateMinutes', generateMinutes)
    .addEdge(START, 'extractAttendees')
    .addEdge('extractAttendees', 'extractConclusions')
    .addEdge('extractConclusions', 'extractActions')
    .addEdge('extractActions', 'humanInLoop')
    .addEdge('humanInLoop', 'generateMinutes')
    .addEdge('generateMinutes', END)
    .compile({
        checkpointer,
        interruptBefore: ['humanInLoop']
    })
}

// 工作流3 邮件润色
// 流程：草稿 -> 分析目的与语气 -> 检查问题 -> 人工审核 -> 润色成稿
export function buildEmailPolish() {
    const state = Annotation.Root({
        draft: Annotation({ reducer: (_, n) => n, default: () => '' }), // 邮件草稿
        intent: Annotation({ reducer: (_, n) => n, default: () => '' }), // 主题 / 目的 / 语气
        issues: Annotation({ reducer: (_, n) => n, default: () => '' }), // 发现的问题
        polished: Annotation({ reducer: (_, n) => n, default: () => '' }), // 润色成稿
        humanFeedback: Annotation({ reducer: (_, n) => n, default: () => '' }),
    })

    // 节点1 分析主题、目的、语气
    async function analyzeIntent(params) {
        logger.info('workflow: email -> analyzeIntent')

        const chain = ChatPromptTemplate.fromMessages([
            ['system', '分析邮件草稿的主题、目的、收件对象和期望语气，用 2-4 条要点说明。'],
            ['human', '邮件草稿\n{draft}']
        ]).pipe(model0).pipe(parser)

        const intent = await chain.invoke({ draft: params.draft })

        return { intent }
    }

    // 节点2 检查逻辑与表达问题
    async function checkIssues(params) {
        logger.info('workflow: email -> checkIssues')

        const chain = ChatPromptTemplate.fromMessages([
            ['system', '检查邮件草稿的逻辑、语气和表达问题，逐条列出问题与修改建议；没有明显问题就输出"无明显问题"。'],
            ['human', '邮件草稿\n{draft}\n\n写作意图\n{intent}']
        ]).pipe(model0).pipe(parser)

        const issues = await chain.invoke({
            draft: params.draft,
            intent: params.intent
        })

        return { issues }
    }

    // 节点3 人工审核暂停点
    async function humanInLoop(params) {
        logger.info('workflow: email -> humanInLoop')
        return {}
    }

    // 节点4 润色成稿
    async function polishEmail(params) {
        logger.info('workflow: email -> final email')

        const feedbackNote = params.humanFeedback ? `\n\n注意事项: ${params.humanFeedback}` : ''

        const chain = ChatPromptTemplate.fromMessages([
            ['system', `你是资深商务邮件编辑。${feedbackNote}`],
            ['human', `邮件草稿：
{draft}

写作意图：
{intent}

需要修正的问题：
{issues}

请输出润色后的完整邮件，保留原意，语气得体。`]
        ]).pipe(model).pipe(parser)

        const polished = await chain.invoke({
            draft: params.draft,
            intent: params.intent,
            issues: params.issues
        })

        return { polished }
    }

    return new StateGraph(state)
    .addNode('analyzeIntent', analyzeIntent)
    .addNode('checkIssues', checkIssues)
    .addNode('humanInLoop', humanInLoop)
    .addNode('polishEmail', polishEmail)
    .addEdge(START, 'analyzeIntent')
    .addEdge('analyzeIntent', 'checkIssues')
    .addEdge('checkIssues', 'humanInLoop')
    .addEdge('humanInLoop', 'polishEmail')
    .addEdge('polishEmail', END)
    .compile({
        checkpointer,
        interruptBefore: ['humanInLoop']
    })
}

// 工作流4 PRD 骨架生成
// 流程：用户表述 -> 提取问题 -> 提取功能点 -> 明确边界 -> 人工审核 -> 生成 PRD
export function buildPrd() {
    const state = Annotation.Root({
        requirement: Annotation({ reducer: (_, n) => n, default: () => '' }), // 用户表述
        problem: Annotation({ reducer: (_, n) => n, default: () => '' }), // 核心问题
        features: Annotation({ reducer: (_, n) => n, default: () => '' }), // 功能点
        constraints: Annotation({ reducer: (_, n) => n, default: () => '' }), // 边界与约束
        prd: Annotation({ reducer: (_, n) => n, default: () => '' }), // 最终 PRD
        humanFeedback: Annotation({ reducer: (_, n) => n, default: () => '' }),
    })

    // 节点1 提取核心问题
    async function extractProblem(params) {
        logger.info('workflow: prd -> extractProblem')

        const chain = ChatPromptTemplate.fromMessages([
            ['system', '从用户需求中提炼要解决的核心问题和目标用户，用 2-4 条要点说明。'],
            ['human', '用户需求\n{requirement}']
        ]).pipe(model0).pipe(parser)

        const problem = await chain.invoke({ requirement: params.requirement })

        return { problem }
    }

    // 节点2 提取功能点
    async function extractFeatures(params) {
        logger.info('workflow: prd -> extractFeatures')

        const chain = ChatPromptTemplate.fromMessages([
            ['system', '基于问题和需求提取功能点清单，每条一行，用"• "开头，并标注优先级 P0/P1/P2。'],
            ['human', '用户需求\n{requirement}\n\n核心问题\n{problem}']
        ]).pipe(model0).pipe(parser)

        const features = await chain.invoke({
            requirement: params.requirement,
            problem: params.problem
        })

        return { features }
    }

    // 节点3 明确边界与约束
    async function identifyConstraints(params) {
        logger.info('workflow: prd -> identifyConstraints')

        const chain = ChatPromptTemplate.fromMessages([
            ['system', '明确产品边界与约束：不做什么、依赖条件、非功能要求。每条一行。'],
            ['human', '用户需求\n{requirement}\n\n功能点\n{features}']
        ]).pipe(model0).pipe(parser)

        const constraints = await chain.invoke({
            requirement: params.requirement,
            features: params.features
        })

        return { constraints }
    }

    // 节点4 人工审核暂停点
    async function humanInLoop(params) {
        logger.info('workflow: prd -> humanInLoop')
        return {}
    }

    // 节点5 生成 PRD
    async function generatePrd(params) {
        logger.info('workflow: prd -> final prd')

        const feedbackNote = params.humanFeedback ? `\n\n注意事项: ${params.humanFeedback}` : ''

        const chain = ChatPromptTemplate.fromMessages([
            ['system', `你是资深产品经理，输出结构清晰的 Markdown PRD。${feedbackNote}`],
            ['human', `用户需求：
{requirement}

核心问题：
{problem}

功能点：
{features}

边界与约束：
{constraints}

请生成 PRD，格式：
# 产品需求文档
## 背景与问题
## 目标用户
## 功能需求
## 边界与约束
## 验收标准`]
        ]).pipe(model).pipe(parser)

        const prd = await chain.invoke({
            requirement: params.requirement,
            problem: params.problem,
            features: params.features,
            constraints: params.constraints
        })

        return { prd }
    }

    return new StateGraph(state)
    .addNode('extractProblem', extractProblem)
    .addNode('extractFeatures', extractFeatures)
    .addNode('identifyConstraints', identifyConstraints)
    .addNode('humanInLoop', humanInLoop)
    .addNode('generatePrd', generatePrd)
    .addEdge(START, 'extractProblem')
    .addEdge('extractProblem', 'extractFeatures')
    .addEdge('extractFeatures', 'identifyConstraints')
    .addEdge('identifyConstraints', 'humanInLoop')
    .addEdge('humanInLoop', 'generatePrd')
    .addEdge('generatePrd', END)
    .compile({
        checkpointer,
        interruptBefore: ['humanInLoop']
    })
}

// 前端展示用的工作流元数据
export const WORKFLOW_META = [
    {
        id: 'weekly',
        name: '周报生成',
        description: '把零散的工作要点整理成结构化周报',
        steps: ['提炼亮点', '识别风险', '人工审核', '生成周报']
    },
    {
        id: 'meeting',
        name: '会议纪要',
        description: '把原始会议记录整理成参会人、结论和行动项',
        steps: ['提取参会人与议题', '提取结论', '整理行动项', '人工审核', '生成纪要']
    },
    {
        id: 'email',
        name: '邮件润色',
        description: '分析邮件目的与表达问题后润色成稿',
        steps: ['分析意图', '检查问题', '人工审核', '润色成稿']
    },
    {
        id: 'prd',
        name: 'PRD 生成',
        description: '从一句需求生成结构化的 PRD 骨架',
        steps: ['提取问题', '提取功能点', '明确边界', '人工审核', '生成 PRD']
    },
]

// 工作流2 会议纪要
// 流程： 原始记录rawNote -> 提取参会人议题 —> 提取结论 -> 整理实际行动方法 -> 人工审核 ->整合成完整会议纪要

// 工作流3 邮件润色
// 流程： 草稿 -> 分析主题、目的、语气 -> 整理逻辑 ->最终成稿 ->   人工审核 -> 如果通过则发送/失败则返回润色流程基于feedback重新润色

// 工作流4 prd骨架生成
// 流程： 用户表述 -> 提取问题 -> 提取功能点 -> 明确界限 -> 人工审核 -> 通过:成稿/不通过:基于feedback重写 -> 生成prd

// 基于工作流 生成用于前端展示的工作流元数据，工作流名称、用途、内部具体流程等