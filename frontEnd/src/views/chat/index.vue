<script setup lang="ts">
import axios from 'axios'
import { computed, nextTick, ref } from 'vue'

import MessageBubble from '@/components/chat/MessageBubble.vue'
import { easyChat } from '@/stores/chat'

defineOptions({ name: 'ChatView' })

type MessageRole = 'user' | 'assistant'
type MessageStatus = 'ok' | 'pending' | 'error'

interface ChatMessage {
  id: number
  role: MessageRole
  content: string
  status: MessageStatus
}

const messages = ref<ChatMessage[]>([])
const input = ref('')
const isSending = ref(false)
const listRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLTextAreaElement | null>(null)

let nextId = 0

const canSend = computed(() => input.value.trim() !== '' && !isSending.value)

// 滚动到底部，保证最新消息可见
async function scrollToBottom() {
  await nextTick()
  const list = listRef.value
  if (list) list.scrollTop = list.scrollHeight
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

async function send() {
  if (!canSend.value) return

  const text = input.value.trim()
  input.value = ''
  resetInputHeight()
  isSending.value = true

  // 先展示用户消息，再放一个「正在思考」的 AI 占位
  messages.value.push({ id: ++nextId, role: 'user', content: text, status: 'ok' })
  const reply: ChatMessage = { id: ++nextId, role: 'assistant', content: '', status: 'pending' }
  messages.value.push(reply)
  await scrollToBottom()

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
      reply.content = error instanceof Error ? error.message : '请求失败，请稍后重试'
    }
    reply.status = 'error'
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
</script>

<template>
  <div class="chat-page">
    <header class="chat-header">
      <div class="chat-heading">
        <h2 class="chat-title">智能对话</h2>
        <p class="chat-subtitle">WorkMind AI · 智能办公助手</p>
      </div>
      <button
        class="btn btn-ghost"
        type="button"
        :disabled="messages.length === 0 || isSending"
        @click="clearChat"
      >
        清空对话
      </button>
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
          placeholder="给 WorkMind AI 发送消息"
          :disabled="isSending"
          @input="resizeInput"
          @keydown="handleKeydown"
        ></textarea>
        <button class="send-btn" type="button" :disabled="!canSend" @click="send">
          <span v-if="isSending" class="spinner" aria-hidden="true"></span>
          <span v-else>发送</span>
        </button>
      </div>
      <p class="composer-hint">Enter 发送 · Shift + Enter 换行 · 内容由 AI 生成，请注意甄别</p>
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