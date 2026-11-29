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