<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import ToolIcon from '@/components/agent/ToolIcon.vue'
import {
  listAgentExamples,
  listAgentTools,
  runAgent,
  type AgentEventPayload,
  type AgentExample,
  type AgentTool,
} from '@/stores/agent'

defineOptions({ name: 'AgentView' })

type MessageRole = 'user' | 'assistant'
type MessageStatus = 'ok' | 'pending' | 'streaming' | 'error' | 'stopped'

interface AgentStep {
  id: string
  step: number
  toolName: string
  label: string
  args: Record<string, unknown>
  result?: string
  status: 'running' | 'done'
}

interface AgentMessage {
  id: string
  role: MessageRole
  content: string
  steps: AgentStep[]
  status: MessageStatus
  error?: string
  createdAt: number
}

interface Conversation {
  id: string
  title: string
  messages: AgentMessage[]
  createdAt: number
  updatedAt: number
}

const STORAGE_KEY = 'workmind_agent_conversations'
const ACTIVE_KEY = 'workmind_agent_active_id'
const DEFAULT_TITLE = '新任务'
const MAX_CONVERSATIONS = 20

// ── 页面状态 ───────────────────────────────────────────────────
const tools = ref<AgentTool[]>([])
const toolsError = ref('')
const examples = ref<AgentExample[]>([])
const input = ref('')
const running = ref(false)

const conversations = ref<Conversation[]>(loadConversations())
const activeId = ref(localStorage.getItem(ACTIVE_KEY) || '')
const recordRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLTextAreaElement | null>(null)

const activeConversation = computed(
  () => conversations.value.find((item) => item.id === activeId.value) ?? null,
)
const messages = computed(() => activeConversation.value?.messages ?? [])
// 最近更新的排在最上面，但不打乱真实存储顺序
const sortedConversations = computed(() =>
  [...conversations.value].sort((a, b) => b.updatedAt - a.updatedAt),
)
const canSend = computed(() => input.value.trim() !== '' && !running.value)

let streamController: AbortController | null = null
let scrollTimer = 0
let saveTimer = 0
let idSeed = 0

function newId(): string {
  return `${Date.now().toString(36)}-${(++idSeed).toString(36)}`
}

// ── 本地缓存 ───────────────────────────────────────────────────
function loadConversations(): Conversation[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const data = JSON.parse(raw) as Conversation[]
    if (!Array.isArray(data)) return []

    return data
      .filter((item) => item && typeof item.id === 'string')
      .map((item) => ({
        id: item.id,
        title: typeof item.title === 'string' ? item.title : DEFAULT_TITLE,
        messages: Array.isArray(item.messages)
          ? item.messages.map((message) => ({
              ...message,
              steps: Array.isArray(message.steps) ? message.steps : [],
              // 页面关闭时可能停在执行中，恢复后按停止处理
              status:
                message.status === 'pending' || message.status === 'streaming'
                  ? message.content
                    ? ('ok' as MessageStatus)
                    : ('stopped' as MessageStatus)
                  : message.status,
            }))
          : [],
        createdAt: Number(item.createdAt) || Date.now(),
        updatedAt: Number(item.updatedAt) || Date.now(),
      }))
  } catch {
    return []
  }
}

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(conversations.value))
    localStorage.setItem(ACTIVE_KEY, activeId.value)
  } catch {
    // 缓存写满时忽略，不影响当前会话
  }
}

function schedulePersist() {
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(persist, 600)
}

watch(conversations, schedulePersist, { deep: true })
watch(activeId, (id) => localStorage.setItem(ACTIVE_KEY, id))

// ── 工具与示例 ─────────────────────────────────────────────────
async function loadTools() {
  try {
    const response = await listAgentTools()
    tools.value = (response.data?.tools ?? []) as AgentTool[]
  } catch {
    toolsError.value = '工具列表加载失败'
  }
}

async function loadExamples() {
  try {
    const response = await listAgentExamples()
    examples.value = (response.data?.examples ?? []) as AgentExample[]
  } catch {
    examples.value = []
  }
}

// ── 会话管理 ───────────────────────────────────────────────────
function createConversation(): Conversation {
  const conversation: Conversation = {
    id: newId(),
    title: DEFAULT_TITLE,
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }

  conversations.value.unshift(conversation)
  if (conversations.value.length > MAX_CONVERSATIONS) {
    conversations.value.splice(MAX_CONVERSATIONS)
  }

  activeId.value = conversation.id
  persist()
  return conversation
}

function newConversation() {
  if (running.value) stop()

  // 当前已经是空会话就不重复创建
  if (activeConversation.value && activeConversation.value.messages.length === 0) {
    inputRef.value?.focus()
    return
  }

  createConversation()
  input.value = ''
  nextTick(() => inputRef.value?.focus())
}

function switchConversation(id: string) {
  if (id === activeId.value) return
  if (running.value) stop()
  activeId.value = id
  input.value = ''
  scrollToBottom()
}

function deleteConversation(id: string) {
  const target = conversations.value.find((item) => item.id === id)
  if (!target) return
  if (!window.confirm(`删除对话「${target.title}」？`)) return

  if (running.value && activeId.value === id) stop()
  conversations.value = conversations.value.filter((item) => item.id !== id)

  if (activeId.value === id) {
    const next = conversations.value[0]
    if (next) activeId.value = next.id
    else createConversation()
  }

  persist()
}

function conversationState(conversation: Conversation): string {
  if (running.value && conversation.id === activeId.value) return 'running'
  const lastAssistant = [...conversation.messages].reverse().find((item) => item.role === 'assistant')
  if (!lastAssistant) return 'wait'
  return lastAssistant.status === 'error' ? 'error' : 'done'
}

// ── 执行任务 ───────────────────────────────────────────────────
async function send(text?: string) {
  const task = (text ?? input.value).trim()
  if (!task || running.value) return

  const conversation = activeConversation.value ?? createConversation()

  input.value = ''
  resetInputHeight()

  const userMessage: AgentMessage = {
    id: newId(),
    role: 'user',
    content: task,
    steps: [],
    status: 'ok',
    createdAt: Date.now(),
  }
  const reply: AgentMessage = {
    id: newId(),
    role: 'assistant',
    content: '',
    steps: [],
    status: 'pending',
    createdAt: Date.now(),
  }

  conversation.messages.push(userMessage, reply)
  if (conversation.title === DEFAULT_TITLE) conversation.title = task.slice(0, 18)
  conversation.updatedAt = Date.now()
  running.value = true
  await scrollToBottom()

  const controller = new AbortController()
  streamController = controller

  try {
    await runAgent({
      task,
      signal: controller.signal,
      onEvent: (event, data) => handleAgentEvent(reply, event, data),
    })

    // 流正常结束但没收到 done 事件时的兜底
    if (reply.status === 'pending' || reply.status === 'streaming') {
      if (reply.content) {
        reply.status = 'ok'
      } else {
        reply.status = 'error'
        reply.error = '没有收到回答'
      }
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      reply.status = reply.content || reply.steps.length > 0 ? 'stopped' : 'error'
      if (!reply.content && !reply.error) reply.error = '已停止执行'
    } else {
      reply.status = 'error'
      reply.error = error instanceof Error ? error.message : '执行失败，请稍后重试'
    }
  } finally {
    running.value = false
    if (streamController === controller) streamController = null
    conversation.updatedAt = Date.now()
    persist()
    await scrollToBottom()
    inputRef.value?.focus()
  }
}

function handleAgentEvent(reply: AgentMessage, event: string, data: AgentEventPayload) {
  if (event === 'tool_call') {
    reply.steps.push({
      id: newId(),
      step: data.step ?? reply.steps.length + 1,
      toolName: data.toolName ?? 'tool',
      label: data.label || data.toolName || '工具调用',
      args: data.args ?? {},
      status: 'running',
    })
    scheduleScroll()
    return
  }

  if (event === 'tool_result') {
    const target = [...reply.steps].reverse().find((item) => item.step === data.step)
    if (target) {
      target.status = 'done'
      target.result = data.result ?? ''
    }
    scheduleScroll()
    return
  }

  if (event === 'token') {
    reply.content += data.token ?? ''
    if (reply.status === 'pending') reply.status = 'streaming'
    scheduleScroll()
    return
  }

  if (event === 'done') {
    reply.steps.forEach((item) => {
      if (item.status === 'running') item.status = 'done'
    })
    reply.status = reply.content ? 'ok' : 'error'
    if (!reply.content) reply.error = '没有收到回答'
    return
  }

  if (event === 'error') {
    reply.status = 'error'
    reply.error = data.message || '执行失败，请稍后重试'
  }
}

function stop() {
  streamController?.abort()
}

// ── 滚动 / 输入框 ──────────────────────────────────────────────
async function scrollToBottom() {
  await nextTick()
  const area = recordRef.value
  if (area) area.scrollTop = area.scrollHeight
}

// 流式逐字刷新时滚动很频繁，合并到约 60ms 一次
function scheduleScroll() {
  if (scrollTimer) return
  scrollTimer = window.setTimeout(() => {
    scrollTimer = 0
    scrollToBottom()
  }, 60)
}

function resizeInput() {
  const el = inputRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 120)}px`
}

// 示例只填充输入框，由用户确认后再发送
function fillExample(example: AgentExample) {
  if (running.value) return
  input.value = example.task

  nextTick(() => {
    resizeInput()
    const el = inputRef.value
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  })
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

// ── 展示格式化 ─────────────────────────────────────────────────
function formatArgs(args: Record<string, unknown>): string {
  const text = JSON.stringify(args ?? {})
  if (!text || text === '{}') return '无参数'
  return text.length > 120 ? `${text.slice(0, 120)}…` : text
}

function statusText(status: MessageStatus): string {
  const map: Record<MessageStatus, string> = {
    pending: '规划中',
    streaming: '执行中',
    ok: '已完成',
    error: '失败',
    stopped: '已停止',
  }
  return map[status]
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp)
  const now = Date.now()
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })

  if (now - timestamp < 86400000) return time
  return `${date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })} ${time}`
}

// ── 生命周期 ───────────────────────────────────────────────────
onMounted(() => {
  loadTools()
  loadExamples()

  if (conversations.value.length === 0) {
    createConversation()
  } else if (!conversations.value.some((item) => item.id === activeId.value)) {
    activeId.value = conversations.value[0]!.id
  }

  nextTick(() => inputRef.value?.focus())
})

onBeforeUnmount(() => {
  streamController?.abort()
  window.clearTimeout(scrollTimer)
  window.clearTimeout(saveTimer)
  persist()
})
</script>

<template>
  <div class="agent-page">
    <!-- 左侧：对话记录 -->
    <aside class="history-panel">
      <div class="history-head">
        <span class="brand-mark">
          <ToolIcon name="sparkles" :size="18" />
        </span>
        <div class="brand-text">
          <span class="brand-name">智能体工作流</span>
          <span class="brand-sub">WorkMind AI</span>
        </div>
      </div>

      <div class="history-list">
        <div
          v-for="conversation in sortedConversations"
          :key="conversation.id"
          class="history-item"
          :class="{ active: conversation.id === activeId }"
          role="button"
          tabindex="0"
          @click="switchConversation(conversation.id)"
          @keydown.enter="switchConversation(conversation.id)"
        >
          <span
            class="history-dot"
            :class="`dot-${conversationState(conversation)}`"
            aria-hidden="true"
          ></span>

          <div class="history-main">
            <span class="history-name">{{ conversation.title }}</span>
            <span class="history-time">{{ formatTime(conversation.updatedAt) }}</span>
          </div>

          <button
            class="history-delete"
            type="button"
            title="删除对话"
            aria-label="删除对话"
            @click.stop="deleteConversation(conversation.id)"
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <polyline points="3 6 5 6 21 6" />
              <path
                d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"
              />
            </svg>
          </button>
        </div>

        <p v-if="sortedConversations.length === 0" class="history-empty">暂无记录</p>
      </div>

      <div class="history-foot">
        <span v-if="running" class="running-badge">
          <span class="spinner"></span>
          执行中
        </span>
        <button class="btn btn-primary new-task-btn" type="button" @click="newConversation">
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
          新建任务
        </button>
      </div>
    </aside>

    <!-- 右侧：内容区 -->
    <div class="content-area">
      <!-- 工具列表 -->
      <section class="tool-strip" aria-label="可用工具">
        <span class="tool-strip-label">工具</span>
        <div v-if="tools.length" class="tool-list">
          <div v-for="tool in tools" :key="tool.name" class="tool-chip" :title="tool.description">
            <ToolIcon :name="tool.name" :size="15" />
            <span>{{ tool.label }}</span>
          </div>
        </div>
        <span v-else class="tool-strip-empty">{{ toolsError || '加载中…' }}</span>
      </section>

      <!-- 对话记录 -->
      <main ref="recordRef" class="record-area" aria-live="polite">
        <div class="record-stream">
          <div v-if="messages.length === 0" class="empty-state">
            <ToolIcon name="sparkles" :size="42" class="empty-icon" />
            <p class="empty-title">开始一个智能体任务</p>
            <p class="empty-desc">
              Agent 会自己调用搜索、知识库、计算、日期、报告、通知等工具，并把每一步执行过程展示在这里。
            </p>
          </div>

          <template v-for="message in messages" :key="message.id">
            <!-- 用户消息 -->
            <div v-if="message.role === 'user'" class="msg-user">
              <div class="bubble-user">{{ message.content }}</div>
            </div>

            <!-- Agent 回复：步骤时间线 + 最终回答 -->
            <article v-else class="msg-assistant">
              <header class="assistant-head">
                <span class="assistant-avatar">
                  <ToolIcon name="sparkles" :size="16" />
                </span>
                <span class="assistant-name">WorkMind Agent</span>
                <span class="assistant-state" :class="`state-${message.status}`">
                  {{ statusText(message.status) }}
                </span>
              </header>

              <div v-if="message.steps.length" class="step-list">
                <div v-for="step in message.steps" :key="step.id" class="step-item">
                  <div class="step-head">
                    <span
                      class="step-dot"
                      :class="step.status === 'done' ? 'dot-done' : 'dot-running'"
                    ></span>
                    <ToolIcon :name="step.toolName" :size="14" class="step-icon" />
                    <span class="step-label">{{ step.label }}</span>
                    <code class="step-args">{{ formatArgs(step.args) }}</code>
                  </div>
                  <pre v-if="step.result" class="step-result">{{ step.result }}</pre>
                </div>
              </div>

              <p v-if="message.content" class="assistant-content">
                {{ message.content }}<span
                  v-if="message.status === 'streaming'"
                  class="cursor-blink"
                ></span>
              </p>

              <div v-else-if="message.status === 'pending'" class="assistant-pending">
                <span class="spinner"></span>
                正在规划步骤…
              </div>

              <p v-if="message.error" class="assistant-error">{{ message.error }}</p>
            </article>
          </template>
        </div>
      </main>

      <!-- 对话框（底部） -->
      <footer class="composer-area">
        <div v-if="examples.length" class="example-row">
          <span class="example-label">
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z" />
            </svg>
            示例
          </span>
          <button
            v-for="example in examples"
            :key="example.id"
            class="example-chip"
            type="button"
            :disabled="running"
            :title="example.task"
            @click="fillExample(example)"
          >
            {{ example.title }}
          </button>
        </div>

        <div class="composer-box">
          <textarea
            ref="inputRef"
            v-model="input"
            class="composer-input"
            rows="2"
            placeholder="描述一个任务，Agent 会自动选择工具完成，例如：计算 (25+15)*3 等于多少"
            :disabled="running"
            @input="resizeInput"
            @keydown="handleKeydown"
          ></textarea>

          <button
            class="send-btn"
            :class="{ 'is-stop': running }"
            type="button"
            :disabled="running ? false : !canSend"
            @click="running ? stop() : send()"
          >
            <template v-if="running">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <rect x="7" y="7" width="10" height="10" rx="2" />
              </svg>
              停止
            </template>
            <template v-else>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M22 2 11 13" />
                <path d="M22 2 15 22 11 13 2 9z" />
              </svg>
              执行
            </template>
          </button>
        </div>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.agent-page {
  display: flex;
  height: 100%;
  min-height: 460px;
  overflow: hidden;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
}

/* ── 左侧会话列表 ─────────────────────────────────────────── */
.history-panel {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  width: 248px;
  background: var(--color-surface);
  border-right: 1px solid var(--color-border);
}

.history-head {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-md);
  border-bottom: 1px solid var(--color-border-light);
}

.brand-mark {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  color: var(--color-primary);
  background: var(--color-primary-bg);
  border-radius: var(--radius-md);
}

.brand-text {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.brand-name {
  overflow: hidden;
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.brand-sub {
  font-size: 11px;
  color: var(--color-text-muted);
}

.history-list {
  flex: 1;
  min-height: 0;
  padding: var(--space-sm);
  overflow-y: auto;
}

.history-item {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: 9px 10px;
  margin-bottom: 4px;
  cursor: pointer;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  transition: background var(--transition), border-color var(--transition);
}

.history-item:hover {
  background: var(--color-border-light);
}

.history-item:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: -2px;
}

.history-item.active {
  background: var(--color-primary-bg);
  border-color: var(--color-primary);
}

.history-dot {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}

.history-main {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
}

.history-name {
  overflow: hidden;
  font-size: 13px;
  color: var(--color-text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-item.active .history-name {
  font-weight: 500;
  color: var(--color-primary);
}

.history-time {
  margin-top: 1px;
  font-size: 11px;
  color: var(--color-text-muted);
}

.history-delete {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  color: var(--color-text-muted);
  background: transparent;
  border-radius: var(--radius-sm);
  opacity: 0;
  transition: opacity var(--transition), color var(--transition), background var(--transition);
}

.history-item:hover .history-delete,
.history-item.active .history-delete,
.history-delete:focus-visible {
  opacity: 1;
}

.history-delete:hover {
  color: var(--color-danger);
  background: rgba(239, 68, 68, 0.12);
}

.history-empty {
  padding: var(--space-lg);
  font-size: 12px;
  color: var(--color-text-muted);
  text-align: center;
}

.history-foot {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  gap: var(--space-sm);
  padding: var(--space-md);
  border-top: 1px solid var(--color-border-light);
}

.new-task-btn {
  justify-content: center;
  width: 100%;
}

.running-badge {
  display: inline-flex;
  align-self: center;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  font-size: 12px;
  color: var(--color-primary);
  background: var(--color-primary-bg);
  border-radius: var(--radius-full);
}

.running-badge .spinner {
  width: 12px;
  height: 12px;
}

/* ── 右侧内容区 ───────────────────────────────────────────── */
.content-area {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
}

/* 工具条 */
.tool-strip {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: var(--space-sm);
  padding: 10px var(--space-lg);
  overflow-x: auto;
  background: var(--color-bg);
  border-bottom: 1px solid var(--color-border);
}

.tool-strip-label {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--color-text-muted);
  text-transform: uppercase;
}

.tool-list {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.tool-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  white-space: nowrap;
  font-size: 12px;
  color: var(--color-text-sub);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-full);
  transition: border-color var(--transition), color var(--transition);
}

.tool-chip svg {
  color: var(--color-primary);
}

.tool-chip:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.tool-strip-empty {
  font-size: 12px;
  color: var(--color-text-muted);
}

/* ── 对话记录 ─────────────────────────────────────────────── */
.record-area {
  flex: 1;
  min-height: 0;
  padding: var(--space-lg);
  overflow-y: auto;
  background: var(--color-bg);
}

.record-stream {
  display: flex;
  flex-direction: column;
  gap: 18px;
  width: 100%;
  max-width: 900px;
  min-height: 100%;
  margin: 0 auto;
}

.record-stream > .empty-state {
  flex: 1;
}

.empty-icon {
  color: var(--color-primary);
  opacity: 0.8;
}

.empty-title {
  font-size: 1rem;
  font-weight: 600;
  color: var(--color-text);
}

.empty-desc {
  max-width: 440px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--color-text-muted);
  text-align: center;
}

/* 用户消息 */
.msg-user {
  display: flex;
  justify-content: flex-end;
}

.bubble-user {
  max-width: 78%;
  padding: 10px 14px;
  font-size: 14px;
  line-height: 1.7;
  color: var(--color-text-invert);
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--color-primary);
  border-radius: var(--radius-lg) var(--radius-lg) 4px var(--radius-lg);
}

/* Agent 消息 */
.msg-assistant {
  padding: var(--space-md);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
}

.assistant-head {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin-bottom: var(--space-sm);
}

.assistant-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  color: var(--color-primary);
  background: var(--color-primary-bg);
  border-radius: var(--radius-full);
}

.assistant-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text);
}

.assistant-state {
  margin-left: auto;
  padding: 2px 8px;
  font-size: 11px;
  border-radius: var(--radius-full);
  background: var(--color-border-light);
  color: var(--color-text-muted);
}

.assistant-state.state-ok {
  color: var(--color-success);
  background: rgba(16, 185, 129, 0.12);
}

.assistant-state.state-streaming,
.assistant-state.state-pending {
  color: var(--color-primary);
  background: var(--color-primary-bg);
}

.assistant-state.state-error {
  color: var(--color-danger);
  background: rgba(239, 68, 68, 0.12);
}

.assistant-state.state-stopped {
  color: var(--color-warning);
  background: rgba(245, 158, 11, 0.14);
}

/* 步骤时间线 */
.step-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  margin-bottom: var(--space-md);
  padding-left: 4px;
}

.step-item {
  padding: 8px 10px;
  background: var(--color-bg);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-md);
}

.step-head {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  font-size: 12px;
  color: var(--color-text-sub);
}

.step-dot {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}

.step-icon {
  flex-shrink: 0;
  color: var(--color-primary);
}

.step-label {
  flex-shrink: 0;
  font-weight: 500;
  color: var(--color-text);
}

.step-args {
  min-width: 0;
  padding: 0;
  overflow: hidden;
  font-size: 11px;
  color: var(--color-text-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
  background: transparent;
}

.step-result {
  max-height: 160px;
  padding: 8px 10px;
  margin-top: 8px;
  overflow: auto;
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.6;
  color: var(--color-text-sub);
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
}

.assistant-content {
  font-size: 14px;
  line-height: 1.8;
  color: var(--color-text);
  white-space: pre-wrap;
  word-break: break-word;
}

.assistant-pending {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: 13px;
  color: var(--color-text-muted);
}

.assistant-error {
  margin-top: var(--space-sm);
  font-size: 12px;
  color: var(--color-danger);
}

/* ── 底部对话框 ───────────────────────────────────────────── */
.composer-area {
  flex-shrink: 0;
  padding: var(--space-md) var(--space-lg);
  background: var(--color-surface);
  border-top: 1px solid var(--color-border);
}

.example-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
  margin-bottom: 10px;
}

.example-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--color-text-muted);
}

.example-chip {
  padding: 4px 10px;
  font-size: 12px;
  color: var(--color-text-sub);
  background: transparent;
  border: 1px dashed var(--color-border);
  border-radius: var(--radius-full);
  transition: border-color var(--transition), color var(--transition), background var(--transition);
}

.example-chip:hover:not(:disabled) {
  color: var(--color-primary);
  background: var(--color-primary-bg);
  border-color: var(--color-primary);
}

.example-chip:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.composer-box {
  display: flex;
  align-items: flex-end;
  gap: var(--space-sm);
  padding: var(--space-sm);
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  transition: border-color var(--transition);
}

.composer-box:focus-within {
  border-color: var(--color-primary);
}

.composer-input {
  flex: 1;
  min-height: 44px;
  max-height: 120px;
  padding: 8px 6px;
  font-size: 14px;
  line-height: 1.6;
  color: var(--color-text);
  background: transparent;
  border: none;
  resize: none;
}

.composer-input::placeholder {
  color: var(--color-text-muted);
}

.send-btn {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 76px;
  height: 40px;
  padding: 0 14px;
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

.send-btn.is-stop {
  background: var(--color-danger);
}

.send-btn.is-stop:hover:not(:disabled) {
  background: var(--color-danger);
  opacity: 0.88;
}

/* ── 响应式 ───────────────────────────────────────────────── */
@media (max-width: 960px) {
  .agent-page {
    flex-direction: column;
  }

  .history-panel {
    width: 100%;
    max-height: 190px;
    border-right: none;
    border-bottom: 1px solid var(--color-border);
  }

  .history-head {
    padding: 10px var(--space-md);
  }

  .history-foot {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    padding: 8px var(--space-md);
  }

  .new-task-btn {
    width: auto;
  }
}

@media (max-width: 768px) {
  .composer-area,
  .record-area {
    padding: var(--space-md);
  }

  .tool-strip {
    padding: 8px var(--space-md);
  }

  .bubble-user {
    max-width: 88%;
  }
}
</style>