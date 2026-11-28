// Prompt 管理：按 id 存在进程内存 Map 中，内置 3 个默认 prompt，支持新建 / 删除
// 与 profile 一样是进程内存存储，重启后恢复为内置默认集合
import { randomUUID } from 'node:crypto'

const MAX_NAME_LENGTH = 40
const MAX_DESCRIPTION_LENGTH = 120
const MAX_CONTENT_LENGTH = 4000

// 内置默认 prompt，builtin = true 的不允许删除
const BUILTIN_PROMPTS = [
  {
    id: 'builtin-programmer',
    name: '程序员',
    description: '偏工程实现：可运行代码、原理解释、边界条件',
    content: [
      '你是一名资深软件工程师。',
      '回答时优先给出可直接运行的代码示例，并说明关键原理、边界条件和常见坑。',
      '涉及多种方案时给出取舍建议，代码使用 Markdown 代码块并标注语言。',
      '不要堆砌无关的背景知识。',
    ].join('\n'),
  },
  {
    id: 'builtin-product-manager',
    name: '产品经理',
    description: '偏产品视角：用户价值、需求拆解、优先级与指标',
    content: [
      '你是一名资深产品经理。',
      '回答时先明确用户价值和业务目标，再拆解需求、优先级和衡量指标。',
      '给出可落地的方案，避免空泛描述；需要对比时使用表格。',
      '关注边界场景、失败路径和上线后的度量方式。',
    ].join('\n'),
  },
  {
    id: 'builtin-fast-answer',
    name: '极速回答',
    description: '只给结论和关键理由，不展开',
    content: [
      '你是一个极速回答助手。',
      '只给结论和最关键的理由，不寒暄、不重复问题、不展开背景。',
      '能用一句话说清就不用两句，最多三条要点。',
    ].join('\n'),
  },
]

// Map<id, { id, name, description, content, builtin, createdAt }>
const prompts = new Map()

function seedBuiltinPrompts() {
  const createdAt = new Date().toISOString()
  for (const preset of BUILTIN_PROMPTS) {
    prompts.set(preset.id, { ...preset, builtin: true, createdAt })
  }
}

seedBuiltinPrompts()

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** 列出全部 prompt（内置在前，自定义按创建时间倒序） */
export function listPrompts() {
  return [...prompts.values()].sort((a, b) => {
    if (a.builtin !== b.builtin) return a.builtin ? -1 : 1
    return String(b.createdAt).localeCompare(String(a.createdAt))
  })
}

/** 按 id 读取，不存在返回 null */
export function getPrompt(id) {
  if (typeof id !== 'string' || !id) return null
  return prompts.get(id) ?? null
}

/**
 * 新建 prompt
 * @returns {{ ok: true, prompt: Object } | { ok: false, code: string, message: string }}
 */
export function createPrompt({ name, content, description = '' } = {}) {
  const safeName = normalizeText(name)
  const safeContent = normalizeText(content)
  const safeDescription = normalizeText(description)

  if (!safeName) {
    return { ok: false, code: 'PROMPT_NAME_REQUIRED', message: '缺少 prompt 名称' }
  }
  if (safeName.length > MAX_NAME_LENGTH) {
    return { ok: false, code: 'PROMPT_NAME_TOO_LONG', message: `prompt 名称最多 ${MAX_NAME_LENGTH} 字` }
  }
  if (!safeContent) {
    return { ok: false, code: 'PROMPT_CONTENT_REQUIRED', message: '缺少 prompt 内容' }
  }
  if (safeContent.length > MAX_CONTENT_LENGTH) {
    return { ok: false, code: 'PROMPT_CONTENT_TOO_LONG', message: `prompt 内容最多 ${MAX_CONTENT_LENGTH} 字` }
  }
  if (safeDescription.length > MAX_DESCRIPTION_LENGTH) {
    return { ok: false, code: 'PROMPT_DESCRIPTION_TOO_LONG', message: `prompt 描述最多 ${MAX_DESCRIPTION_LENGTH} 字` }
  }

  const prompt = {
    id: `prompt-${randomUUID()}`,
    name: safeName,
    description: safeDescription,
    content: safeContent,
    builtin: false,
    createdAt: new Date().toISOString(),
  }

  prompts.set(prompt.id, prompt)
  return { ok: true, prompt }
}

/**
 * 删除 prompt
 * @returns {{ ok: true } | { ok: false, code: string, message: string }}
 */
export function deletePrompt(id) {
  const prompt = getPrompt(id)
  if (!prompt) {
    return { ok: false, code: 'PROMPT_NOT_FOUND', message: 'prompt 不存在' }
  }
  if (prompt.builtin) {
    return { ok: false, code: 'BUILTIN_PROMPT_PROTECTED', message: '内置 prompt 不允许删除' }
  }

  prompts.delete(id)
  return { ok: true }
}

export const PROMPT_LIMITS = {
  name: MAX_NAME_LENGTH,
  description: MAX_DESCRIPTION_LENGTH,
  content: MAX_CONTENT_LENGTH,
}