<script setup lang="ts">
import axios from 'axios'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'

import {
  getApproval,
  parseForm,
  startApproval,
  type ApprovalNode,
  type ApprovalTask,
  type FormType,
} from '@/stores/erp'

defineOptions({ name: 'ErpView' })

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  tone?: 'normal' | 'pending' | 'error'
  warnings?: string[]
}

const POLL_INTERVAL = 5000
const CONFIRM_WORDS = new Set([
  '提交',
  '确认',
  '可以',
  '好',
  '好的',
  '没问题',
  '提交审批',
  '发起审批',
  '开始审批',
  '就这样',
  '同意',
  '走流程',
])

const EXPENSE_TYPES: Record<string, string> = {
  travel: '差旅',
  meal: '餐饮',
  office: '办公用品',
  training: '培训',
  other: '其他',
}

const LEAVE_TYPES: Record<string, string> = {
  annual: '年假',
  personal: '事假',
  sick: '病假',
  compensatory: '调休',
  marriage: '婚假',
  maternity: '产假',
}

const NODE_LABELS: Record<ApprovalNode['status'], string> = {
  pending: '待审批',
  reviewing: '审批中',
  approved: '已通过',
  rejected: '已驳回',
  skipped: '已跳过',
}

const messages = ref<ChatMessage[]>([])
const input = ref('')
const parsing = ref(false)
const submitting = ref(false)
const task = ref<ApprovalTask | null>(null)
const draft = ref<{ formType: FormType; formData: Record<string, unknown> } | null>(null)

const listRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLTextAreaElement | null>(null)

let draftText = ''
let pollTimer = 0
let finishedNotified = false
let idSeed = 0

const running = computed(() => task.value?.status === 'running')
const busy = computed(() => parsing.value || submitting.value || running.value)
const canSend = computed(() => input.value.trim() !== '' && !busy.value)
const taskStatusLabel = computed(() => {
  if (!task.value) return ''
  return task.value.status === 'running' ? '审批中' : task.value.status === 'approved' ? '已通过' : '已驳回'
})
const taskSummary = computed<string[]>(() => {
  const current = task.value
  if (!current) return []
  const data = current.formData

  if (current.formType === 'expense') {
    return [
      `类型：${EXPENSE_TYPES[String(data.type)] ?? '其他'}报销`,
      `总金额：${Number(data.totalAmount) || 0} 元`,
      `事由：${typeof data.reason === 'string' ? data.reason : '—'}`,
    ]
  }

  return [
    `类型：${LEAVE_TYPES[String(data.type)] ?? '请假'}`,
    `时间：${String(data.startDate ?? '')} 至 ${String(data.endDate ?? '')}`,
    `天数：${Number(data.days) || 0} 天（${Number(data.workdays) || 0} 个工作日）`,
    `原因：${typeof data.reason === 'string' ? data.reason : '—'}`,
  ]
})
const taskWarnings = computed<string[]>(() => {
  const warnings = task.value?.formData.warnings
  return Array.isArray(warnings) ? (warnings as string[]) : []
})

function newId(): string {
  return `${Date.now().toString(36)}-${(++idSeed).toString(36)}`
}

function greeting(): ChatMessage {
  return {
    id: newId(),
    role: 'assistant',
    content: '你好，我是 ERP 审批助手。直接描述报销或请假内容，我会自动识别并帮你发起审批。',
  }
}

// ── 对话 ───────────────────────────────────────────────────────
function buildSummary(formType: FormType, formData: Record<string, unknown>): string {
  if (formType === 'expense') {
    const type = EXPENSE_TYPES[String(formData.type)] ?? '其他'
    const items = Array.isArray(formData.items) ? formData.items : []
    const total = Number(formData.totalAmount) || 0
    const reason = typeof formData.reason === 'string' ? formData.reason : ''
    const dept = typeof formData.dept === 'string' ? formData.dept : ''
    return [
      `已识别为${type}报销，共 ${items.length} 笔明细，总额 ${total} 元。`,
      reason ? `事由：${reason}` : '',
      dept ? `部门：${dept}` : '',
      '',
      '回复「提交」发起审批；如需修改，直接补充说明。',
    ]
      .filter((line, index, list) => line !== '' || (index > 0 && list[index - 1] !== ''))
      .join('\n')
  }

  const type = LEAVE_TYPES[String(formData.type)] ?? '请假'
  return [
    `已识别为${type}，${String(formData.startDate ?? '')} 至 ${String(formData.endDate ?? '')}，共 ${Number(formData.days) || 0} 天（${Number(formData.workdays) || 0} 个工作日）。`,
    typeof formData.reason === 'string' && formData.reason ? `原因：${formData.reason}` : '',
    '',
    '回复「提交」发起审批；如需修改，直接补充说明。',
  ]
    .filter(Boolean)
    .join('\n')
}

function isConfirm(text: string): boolean {
  return CONFIRM_WORDS.has(text.replace(/[\s，。！？、,.!?~～]/g, ''))
}

function toErrorMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as { error?: { message?: string } } | undefined
    return data?.error?.message || (error.response ? '请求失败，请稍后重试' : '网络异常，请确认后端服务已启动')
  }
  return error instanceof Error ? error.message : '请求失败，请稍后重试'
}

async function parseInput(text: string) {
  parsing.value = true
  const pending = reactive<ChatMessage>({
    id: newId(),
    role: 'assistant',
    content: '正在识别申请内容…',
    tone: 'pending',
  })
  messages.value.push(pending)
  await scrollToBottom()

  const nextText = draftText ? `${draftText}\n${text}` : text

  try {
    const response = await parseForm(nextText)
    const data = response.data as { formType: FormType; formData: Record<string, unknown> }

    draft.value = { formType: data.formType, formData: data.formData }
    draftText = nextText
    pending.tone = 'normal'
    pending.warnings = Array.isArray(data.formData.warnings) ? (data.formData.warnings as string[]) : []
    pending.content = buildSummary(data.formType, data.formData)
  } catch (error) {
    // 解析失败保留上一份草稿，方便用户继续补充
    pending.tone = 'error'
    pending.content = toErrorMessage(error)
  } finally {
    parsing.value = false
    await scrollToBottom()
  }
}

async function submitDraft() {
  const current = draft.value
  if (!current) return

  submitting.value = true
  const pending = reactive<ChatMessage>({
    id: newId(),
    role: 'assistant',
    content: '正在提交审批…',
    tone: 'pending',
  })
  messages.value.push(pending)
  await scrollToBottom()

  try {
    const response = await startApproval(current.formType, current.formData)
    const started = response.data?.task as ApprovalTask

    task.value = started
    draft.value = null
    draftText = ''
    finishedNotified = false

    pending.tone = 'normal'
    pending.content = '审批已发起，右侧可查看实时进度。'

    if (started.status === 'running') startPolling(started.id)
    else finishApproval()
  } catch (error) {
    pending.tone = 'error'
    pending.content = toErrorMessage(error)
  } finally {
    submitting.value = false
    await scrollToBottom()
  }
}

async function send() {
  const text = input.value.trim()
  if (!text || busy.value) return

  // 上一单已结束：下一条消息自动开启新审批
  if (task.value && task.value.status !== 'running') resetSession()

  input.value = ''
  resetInputHeight()
  messages.value.push({ id: newId(), role: 'user', content: text })
  await scrollToBottom()

  if (draft.value && isConfirm(text)) {
    await submitDraft()
  } else {
    await parseInput(text)
  }
}

function resetSession() {
  stopPolling()
  task.value = null
  draft.value = null
  draftText = ''
  finishedNotified = false
  messages.value = [greeting()]
}

// ── 轮询 ───────────────────────────────────────────────────────
function startPolling(id: string) {
  stopPolling()
  pollTimer = window.setInterval(async () => {
    try {
      const response = await getApproval(id)
      task.value = response.data?.task as ApprovalTask

      if (task.value?.status !== 'running') {
        stopPolling()
        finishApproval()
      }
    } catch {
      // 单次失败保留旧状态，下个周期重试
    }
  }, POLL_INTERVAL)
}

function stopPolling() {
  if (pollTimer) {
    window.clearInterval(pollTimer)
    pollTimer = 0
  }
}

function finishApproval() {
  if (!task.value || finishedNotified) return
  finishedNotified = true

  const approved = task.value.status === 'approved'
  const rejectedNode = task.value.nodes.find((node) => node.status === 'rejected')

  messages.value.push({
    id: newId(),
    role: 'assistant',
    tone: approved ? 'normal' : 'error',
    content: approved
      ? '审批已全部通过 ✅ 需要继续发起新的审批，直接描述即可。'
      : `审批未通过：${rejectedNode?.name ?? '审批人'} 已驳回。${rejectedNode?.comment ? `原因：${rejectedNode.comment}` : ''}需要重新发起审批，直接描述即可。`,
  })
  nextTick(scrollToBottom)
}

// ── 展示辅助 ───────────────────────────────────────────────────
function nodeStatusLabel(status: ApprovalNode['status']): string {
  return NODE_LABELS[status]
}

function nodeStyle(node: ApprovalNode) {
  return { color: node.color, background: `${node.color}14` }
}

function lineClass(node: ApprovalNode): string {
  if (node.status === 'approved') return 'line-approved'
  if (node.status === 'rejected') return 'line-rejected'
  return ''
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

async function scrollToBottom() {
  await nextTick()
  const list = listRef.value
  if (list) list.scrollTop = list.scrollHeight
}

function resizeInput() {
  const el = inputRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 120)}px`
}

function resetInputHeight() {
  const el = inputRef.value
  if (el) el.style.height = 'auto'
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    send()
  }
}

onMounted(() => {
  messages.value = [greeting()]
  nextTick(() => inputRef.value?.focus())
})

onBeforeUnmount(stopPolling)
</script>

<template>
  <div class="erp-page">
    <!-- 左：AI 对话 -->
    <section class="chat-pane">
      <header class="chat-head">
        <span class="chat-avatar">AI</span>
        <div class="chat-heading">
          <h2 class="chat-title">ERP 审批助手</h2>
          <p class="chat-sub">直接描述报销或请假，我会自动识别并发起审批</p>
        </div>
      </header>

      <div ref="listRef" class="chat-list" aria-live="polite">
        <div
          v-for="message in messages"
          :key="message.id"
          class="message"
          :class="message.role"
        >
          <div class="bubble" :class="message.tone || 'normal'">
            <p class="bubble-text">{{ message.content }}</p>

            <ul v-if="message.warnings?.length" class="warn-list">
              <li v-for="(warn, index) in message.warnings" :key="index">⚠ {{ warn }}</li>
            </ul>

            <span v-if="message.tone === 'pending'" class="spinner"></span>
          </div>
        </div>
      </div>

      <footer class="chat-composer">
        <textarea
          ref="inputRef"
          v-model="input"
          class="chat-input"
          rows="2"
          :placeholder="
            running
              ? '审批进行中，请稍候…'
              : '例如：上周去北京出差，高铁 553 元，住宿两晚 800 元'
          "
          :disabled="busy"
          @input="resizeInput"
          @keydown="handleKeydown"
        ></textarea>
        <button class="send-btn" type="button" :disabled="!canSend" @click="send">发送</button>
      </footer>
    </section>

    <!-- 右：审批流 -->
    <aside class="flow-pane">
      <header class="flow-head">
        <span class="flow-title">审批进度</span>
        <span v-if="task" class="status-chip" :class="`status-${task.status}`">
          <span v-if="running" class="spinner"></span>
          {{ taskStatusLabel }}
        </span>
      </header>

      <div v-if="!task" class="flow-empty">
        <svg
          width="44"
          height="44"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M9 11l3 3 8-8" />
          <path d="M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9" />
        </svg>
        <p class="flow-empty-title">暂无审批</p>
        <p class="flow-empty-desc">
          在左侧对话中提交申请后，这里会展示每个审批节点的状态和意见。
        </p>
      </div>

      <div v-else class="flow-body">
        <div class="task-summary">
          <p v-for="line in taskSummary" :key="line" class="summary-line">{{ line }}</p>
          <ul v-if="taskWarnings.length" class="warn-list">
            <li v-for="(warn, index) in taskWarnings" :key="index">⚠ {{ warn }}</li>
          </ul>
        </div>

        <ol class="flow-steps">
          <li
            v-for="(node, index) in task.nodes"
            :key="node.id"
            class="flow-node"
            :class="`node-${node.status}`"
          >
            <div class="flow-rail">
              <span class="flow-dot" :class="`dot-${node.status}`">
                <template v-if="node.status === 'approved'">✓</template>
                <template v-else-if="node.status === 'rejected'">✕</template>
                <span v-else-if="node.status === 'reviewing'" class="dot-pulse"></span>
              </span>
              <span
                v-if="index < task.nodes.length - 1"
                class="flow-line"
                :class="lineClass(node)"
              ></span>
            </div>

            <div class="flow-card">
              <div class="flow-card-head">
                <span class="node-emoji" :style="nodeStyle(node)">{{ node.icon }}</span>
                <span class="node-name">{{ node.name }}</span>
                <span class="node-status" :class="`text-${node.status}`">
                  {{ nodeStatusLabel(node.status) }}
                </span>
              </div>

              <p v-if="node.comment" class="node-comment">{{ node.comment }}</p>
              <span v-if="node.decidedAt" class="node-time">{{ formatTime(node.decidedAt) }}</span>
            </div>
          </li>
        </ol>

        <p v-if="running" class="poll-hint">
          <span class="spinner"></span>
          每 5 秒自动刷新审批进度
        </p>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.erp-page {
  display: flex;
  height: 100%;
  min-height: 460px;
  overflow: hidden;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
}

/* ── 左侧对话 ─────────────────────────────────────────────── */
.chat-pane {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
}

.chat-head {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-md) var(--space-lg);
  border-bottom: 1px solid var(--color-border);
}

.chat-avatar {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  font-size: 12px;
  font-weight: 700;
  color: var(--color-primary);
  background: var(--color-primary-bg);
  border-radius: var(--radius-md);
}

.chat-title {
  font-size: 1rem;
  font-weight: 600;
  color: var(--color-text);
}

.chat-sub {
  margin-top: 2px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.chat-list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--space-md);
  min-height: 0;
  padding: var(--space-lg);
  overflow-y: auto;
  background: var(--color-bg);
}

.message {
  display: flex;
}

.message.user {
  justify-content: flex-end;
}

.bubble {
  max-width: 80%;
  padding: 10px 14px;
  font-size: 13px;
  line-height: 1.75;
  color: var(--color-text);
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg) var(--radius-lg) var(--radius-lg) 4px;
}

.message.user .bubble {
  color: var(--color-text-invert);
  background: var(--color-primary);
  border-color: transparent;
  border-radius: var(--radius-lg) var(--radius-lg) 4px var(--radius-lg);
}

.bubble.pending {
  color: var(--color-text-muted);
}

.bubble.error {
  color: var(--color-danger);
  background: rgba(239, 68, 68, 0.06);
  border-color: rgba(239, 68, 68, 0.35);
}

.bubble .spinner {
  margin-top: 8px;
}

.bubble-text {
  margin: 0;
}

.warn-list {
  padding-left: 0;
  margin: var(--space-sm) 0 0;
  list-style: none;
}

.warn-list li {
  font-size: 11px;
  line-height: 1.7;
  color: var(--color-warning);
}

.chat-composer {
  display: flex;
  flex-shrink: 0;
  align-items: flex-end;
  gap: var(--space-sm);
  padding: var(--space-md) var(--space-lg);
  border-top: 1px solid var(--color-border);
}

.chat-input {
  flex: 1;
  min-height: 44px;
  max-height: 120px;
  padding: 10px 12px;
  font-size: 14px;
  line-height: 1.6;
  color: var(--color-text);
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  resize: none;
  transition: border-color var(--transition);
}

.chat-input:focus {
  border-color: var(--color-primary);
}

.chat-input::placeholder {
  color: var(--color-text-muted);
}

.send-btn {
  flex-shrink: 0;
  height: 44px;
  padding: 0 18px;
  font-size: 13px;
  font-weight: 500;
  color: var(--color-text-invert);
  background: var(--color-primary);
  border-radius: var(--radius-md);
  transition: background var(--transition), opacity var(--transition);
}

.send-btn:hover:not(:disabled) {
  background: var(--color-primary-light);
}

.send-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* ── 右侧审批流 ───────────────────────────────────────────── */
.flow-pane {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  width: 360px;
  background: var(--color-surface);
  border-left: 1px solid var(--color-border);
}

.flow-head {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
  padding: var(--space-md) var(--space-lg);
  border-bottom: 1px solid var(--color-border);
}

.flow-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text);
}

.status-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  font-size: 11px;
  border-radius: var(--radius-full);
}

.status-chip .spinner {
  width: 11px;
  height: 11px;
}

.status-running {
  color: var(--color-primary);
  background: var(--color-primary-bg);
}

.status-approved {
  color: var(--color-success);
  background: rgba(16, 185, 129, 0.12);
}

.status-rejected {
  color: var(--color-danger);
  background: rgba(239, 68, 68, 0.12);
}

.flow-empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-sm);
  padding: var(--space-2xl);
  color: var(--color-text-muted);
  text-align: center;
}

.flow-empty svg {
  color: var(--color-border);
}

.flow-empty-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text-sub);
}

.flow-empty-desc {
  max-width: 240px;
  font-size: 12px;
  line-height: 1.7;
}

.flow-body {
  flex: 1;
  min-height: 0;
  padding: var(--space-lg);
  overflow-y: auto;
}

.task-summary {
  padding: var(--space-md);
  margin-bottom: var(--space-lg);
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.summary-line {
  font-size: 12px;
  line-height: 1.8;
  color: var(--color-text-sub);
}

.flow-steps {
  padding: 0;
  margin: 0;
  list-style: none;
}

.flow-node {
  display: flex;
  gap: var(--space-md);
}

.flow-rail {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  align-items: center;
  width: 22px;
}

.flow-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  font-size: 11px;
  color: var(--color-text-muted);
  background: var(--color-surface);
  border: 2px solid var(--color-border);
  border-radius: 50%;
}

.dot-approved {
  color: #fff;
  background: var(--color-success);
  border-color: var(--color-success);
}

.dot-rejected {
  color: #fff;
  background: var(--color-danger);
  border-color: var(--color-danger);
}

.dot-reviewing {
  color: var(--color-primary);
  border-color: var(--color-primary);
}

.dot-pulse {
  width: 8px;
  height: 8px;
  background: var(--color-primary);
  border-radius: 50%;
  animation: pulse 1s infinite;
}

.dot-skipped {
  border-style: dashed;
  opacity: 0.55;
}

.flow-line {
  flex: 1;
  width: 2px;
  min-height: 26px;
  margin: 4px 0;
  background: var(--color-border);
}

.line-approved {
  background: var(--color-success);
}

.line-rejected {
  background: var(--color-danger);
}

.flow-card {
  flex: 1;
  min-width: 0;
  padding-bottom: var(--space-lg);
}

.flow-card-head {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.node-emoji {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  font-size: 13px;
  border-radius: var(--radius-sm);
}

.node-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text);
}

.node-status {
  margin-left: auto;
  font-size: 11px;
  color: var(--color-text-muted);
}

.text-approved {
  color: var(--color-success);
}

.text-rejected {
  color: var(--color-danger);
}

.text-reviewing {
  color: var(--color-primary);
}

.node-comment {
  padding: 8px 10px;
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--color-text-sub);
  background: var(--color-bg);
  border-radius: var(--radius-sm);
}

.node-time {
  display: block;
  margin-top: 6px;
  font-size: 11px;
  color: var(--color-text-muted);
}

.poll-hint {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin-top: var(--space-md);
  font-size: 11px;
  color: var(--color-text-muted);
}

.poll-hint .spinner {
  width: 11px;
  height: 11px;
}

/* ── 响应式 ───────────────────────────────────────────────── */
@media (max-width: 960px) {
  .erp-page {
    flex-direction: column;
  }

  .flow-pane {
    width: 100%;
    max-height: 46%;
    border-top: 1px solid var(--color-border);
    border-left: none;
  }
}

@media (max-width: 768px) {
  .chat-head,
  .chat-list,
  .chat-composer,
  .flow-head,
  .flow-body {
    padding: var(--space-md);
  }

  .chat-sub {
    display: none;
  }

  .bubble {
    max-width: 88%;
  }
}
</style>