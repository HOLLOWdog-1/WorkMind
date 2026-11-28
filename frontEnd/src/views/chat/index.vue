<script setup lang="ts">
import axios from 'axios'
import { computed, nextTick, onBeforeUnmount, reactive, ref } from 'vue'

import MessageBubble from '@/components/chat/MessageBubble.vue'
import { easyChat, streamChat } from '@/stores/chat'

defineOptions({ name: 'ChatView' })

type MessageRole = 'user' | 'assistant'
type MessageStatus = 'ok' | 'pending' | 'error'
type ChatMode = 'simple' | 'stream'

interface ChatMessage {
  id: number
  role: MessageRole
  content: string
  status: MessageStatus
}

const MODE_KEY = 'workmind_chat_mode'
const SESSION_KEY = 'workmind_chat_session_id'

const messages = ref<ChatMessage[]>([])
const input = ref('')
const isSending = ref(false)
// 默认流式；用户上次的选择记在 localStorage
const mode = ref<ChatMode>(localStorage.getItem(MODE_KEY) === 'simple' ? 'simple' : 'stream')
const listRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLTextAreaElement | null>(null)

let nextId = 0
// 当前流式请求的控制器，用于「停止生成」
let streamController: AbortController | null = null
let scrollTimer = 0

// 会话 ID 持久化，刷新页面后流式对话仍能接上后端保存的历史
const sessionId = (() => {
  const saved = localStorage.getItem(SESSION_KEY)
  if (saved) return saved
  const id =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `s-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  localStorage.setItem(SESSION_KEY, id)
  return id
})()

const canSend = computed(() => input.value.trim() !== '' && !isSending.value)
const modeLabel = computed(() => (mode.value === 'stream' ? '流式对话' : '简单对话'))

// 生成过程中不允许切换模式，避免同一个占位消息收到两种来源的回复
function toggleMode() {
  if (isSending.value) return
  mode.value = mode.value === 'stream' ? 'simple' : 'stream'
  localStorage.setItem(MODE_KEY, mode.value)
  inputRef.value?.focus()
}

// 滚动到底部，保证最新消息可见
async function scrollToBottom() {
  await nextTick()
  const list = listRef.value
  if (list) list.scrollTop = list.scrollHeight
}

// 流式逐字刷新时滚动很频繁，合并到约 60ms 一次
function scheduleScroll() {
  if (scrollTimer) return
  scrollTimer = window.setTimeout(() => {
    scrollTimer = 0
    scrollToBottom()
  }, 60)
}

// 输入框随内容自动增高（最高 160px）
function resizeInput() {
  const el = inputRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`
}

function resetInputHeight() {
  const el = inputRef.value
  if (el) el.style.height = 'auto'
}

// 兼容多段式返回内容，统一转成纯文本
function normalizeContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join('')
  }
  return content == null ? '' : String(content)
}

function toErrorMessage(error: unknown): string {
  if (error instanceof TypeError) return '网络异常，请确认后端服务已启动'
  return error instanceof Error ? error.message : '请求失败，请稍后重试'
}

// 用户主动停止生成：断开连接，保留已收到的内容
function stopStreaming() {
  streamController?.abort()
}

// 简单对话：一次性返回
async function sendSimple(text: string, reply: ChatMessage) {
  try {
    const response = await easyChat({ message: text })
    reply.content = normalizeContent(response.data?.content) || '（没有收到回复内容）'
    reply.status = 'ok'
  } catch (error) {
    if (axios.isAxiosError(error)) {
      const data = error.response?.data as { error?: { message?: string } } | undefined
      reply.content =
        data?.error?.message ||
        (error.response ? '请求失败，请稍后重试' : '网络异常，请确认后端服务已启动')
    } else {
      reply.content = toErrorMessage(error)
    }
    reply.status = 'error'
  }
}

// 流式对话：边收边渲染
async function sendStream(text: string, reply: ChatMessage) {
  const controller = new AbortController()
  streamController = controller
  let serverError: string | null = null

  try {
    await streamChat({
      message: text,
      sessionId,
      signal: controller.signal,
      onToken(token: string) {
        reply.content += token
        // pending 状态下气泡只显示「正在思考」，收到首字后切到 ok 才渲染正文
        reply.status = 'ok'
        scheduleScroll()
      },
      // 服务端推送的 error 事件：保留已生成内容，再提示失败
      onError(data: unknown) {
        const payload = data as { message?: string } | undefined
        serverError = payload?.message || '生成失败，请稍后重试'
      },
    })

    if (serverError) {
      reply.status = 'error'
      reply.content = reply.content ? `${reply.content}\n\n（${serverError}）` : serverError
    } else if (!reply.content) {
      reply.status = 'error'
      reply.content = '（没有收到回复内容）'
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      // 用户点了停止：保留已生成的部分，没有内容则明确提示
      reply.status = reply.content ? 'ok' : 'error'
      if (!reply.content) reply.content = '（已停止生成）'
    } else {
      reply.status = 'error'
      reply.content = toErrorMessage(error)
    }
  } finally {
    if (streamController === controller) streamController = null
  }
}

async function send() {
  if (!canSend.value) return

  const text = input.value.trim()
  input.value = ''
  resetInputHeight()
  isSending.value = true

  // 先展示用户消息，再放一个「正在思考」的 AI 占位
  messages.value.push({ id: ++nextId, role: 'user', content: text, status: 'ok' })
  // 必须是 reactive 代理：直接改原始对象不会触发视图更新，逐字输出会退化成一闪而出
  const reply = reactive<ChatMessage>({
    id: ++nextId,
    role: 'assistant',
    content: '',
    status: 'pending',
  })
  messages.value.push(reply)
  await scrollToBottom()

  try {
    if (mode.value === 'stream') {
      await sendStream(text, reply)
    } else {
      await sendSimple(text, reply)
    }
  } finally {
    isSending.value = false
    await scrollToBottom()
    inputRef.value?.focus()
  }
}

// Enter 发送，Shift + Enter 换行；输入法组合中的 Enter 不发送
function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    send()
  }
}

function clearChat() {
  if (isSending.value) return
  messages.value = []
}

// 离开页面时断开未完成的流，避免后台继续生成
onBeforeUnmount(() => {
  streamController?.abort()
  if (scrollTimer) window.clearTimeout(scrollTimer)
})
</script>

<template>
  <div class="chat-page">
    <header class="chat-header">
      <div class="chat-heading">
        <h2 class="chat-title">智能对话</h2>
        <p class="chat-subtitle">WorkMind AI · 智能办公助手</p>
      </div>
      <div class="chat-actions">
        <button
          class="mode-toggle"
          type="button"
          :disabled="isSending"
          :title="mode === 'stream' ? '点击切换为简单对话' : '点击切换为流式对话'"
          @click="toggleMode"
        >
          <span
            class="mode-dot"
            :class="mode === 'stream' ? 'is-stream' : 'is-simple'"
            aria-hidden="true"
          ></span>
          {{ modeLabel }}
        </button>
        <button
          class="btn btn-ghost"
          type="button"
          :disabled="messages.length === 0 || isSending"
          @click="clearChat"
        >
          清空对话
        </button>
      </div>
    </header>

    <div ref="listRef" class="message-list" aria-live="polite">
      <div v-if="messages.length === 0" class="empty-state">
        <div class="icon" aria-hidden="true">💬</div>
        <p class="empty-title">你好，我是 WorkMind AI</p>
        <p>可以让我写总结、改文案、解释代码，或者聊聊任何问题。</p>
      </div>

      <MessageBubble
        v-for="message in messages"
        :key="message.id"
        :role="message.role"
        :content="message.content"
        :status="message.status"
      />
    </div>

    <footer class="composer">
      <div class="composer-box">
        <textarea
          ref="inputRef"
          v-model="input"
          class="composer-input"
          rows="1"
          :placeholder="mode === 'stream' ? '给 WorkMind AI 发送消息（流式）' : '给 WorkMind AI 发送消息'"
          :disabled="isSending"
          @input="resizeInput"
          @keydown="handleKeydown"
        ></textarea>
        <button
          class="send-btn"
          :class="{ 'is-stop': isSending && mode === 'stream' }"
          type="button"
          :disabled="isSending ? mode !== 'stream' : !canSend"
          @click="isSending ? stopStreaming() : send()"
        >
          <span v-if="isSending && mode === 'stream'">停止</span>
          <span v-else-if="isSending" class="spinner" aria-hidden="true"></span>
          <span v-else>发送</span>
        </button>
      </div>
      <p class="composer-hint">
        {{ mode === 'stream' ? '流式对话 · 逐字实时回复' : '简单对话 · 一次性返回' }} · Enter 发送 ·
        Shift + Enter 换行 · 内容由 AI 生成，请注意甄别
      </p>
    </footer>
  </div>
</template>

<style scoped>
.chat-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 420px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  overflow: hidden;
}

.chat-header {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  padding: var(--space-md) var(--space-lg);
  border-bottom: 1px solid var(--color-border);
}

.chat-title {
  font-size: 1rem;
  font-weight: 600;
  color: var(--color-text);
}

.chat-subtitle {
  margin-top: 2px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.chat-actions {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

/* 模式切换按钮：一个小圆点 + 当前模式名 */
.mode-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  background: var(--color-bg);
  color: var(--color-text-muted);
  font-size: 12px;
  white-space: nowrap;
  transition: border-color var(--transition), color var(--transition);
}

.mode-toggle:hover:not(:disabled) {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.mode-toggle:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.mode-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-text-muted);
  transition: background var(--transition), box-shadow var(--transition);
}

.mode-dot.is-stream {
  background: var(--color-primary);
  box-shadow: 0 0 0 3px var(--color-primary-bg);
}

.mode-dot.is-simple {
  background: var(--color-text-muted);
}

.chat-header .btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.message-list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--space-md);
  min-height: 0;
  padding: var(--space-lg);
  overflow-y: auto;
  background: var(--color-bg);
}

/* 空状态占满消息区，保持居中 */
.message-list > .empty-state {
  flex: 1;
}

.empty-title {
  font-size: 1rem;
  font-weight: 600;
  color: var(--color-text);
}

.composer {
  flex-shrink: 0;
  padding: var(--space-md) var(--space-lg) var(--space-sm);
  border-top: 1px solid var(--color-border);
  background: var(--color-surface);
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
  min-height: 36px;
  max-height: 160px;
  padding: 8px 6px;
  border: none;
  background: transparent;
  color: var(--color-text);
  font-size: 14px;
  line-height: 1.6;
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
  min-width: 64px;
  height: 36px;
  padding: 0 16px;
  border-radius: var(--radius-md);
  background: var(--color-primary);
  color: var(--color-text-invert);
  font-size: 13px;
  font-weight: 500;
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

.send-btn .spinner {
  width: 14px;
  height: 14px;
  border-color: rgba(255, 255, 255, 0.35);
  border-top-color: #fff;
}

.composer-hint {
  margin-top: var(--space-xs);
  text-align: center;
  font-size: 11px;
  color: var(--color-text-muted);
}

@media (max-width: 768px) {
  .chat-header {
    padding: var(--space-sm) var(--space-md);
  }

  .chat-subtitle {
    display: none;
  }

  .message-list {
    padding: var(--space-md);
  }

  .composer {
    padding: var(--space-sm) var(--space-md);
  }

  .composer-hint {
    display: none;
  }
}
</style>