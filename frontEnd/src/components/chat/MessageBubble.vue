<script setup lang="ts">
// 单条消息气泡：只负责展示，不处理业务逻辑
interface Props {
  /** 消息角色 */
  role: 'user' | 'assistant'
  /** 消息内容（纯文本） */
  content?: string
  /** 消息状态：ok 正常、pending 等待回复、error 请求失败 */
  status?: 'ok' | 'pending' | 'error'
}

withDefaults(defineProps<Props>(), {
  content: '',
  status: 'ok',
})
</script>

<template>
  <div class="message-row" :class="`row-${role}`">
    <span class="avatar" :class="`avatar-${role}`" aria-hidden="true">
      {{ role === 'user' ? '我' : 'AI' }}
    </span>

    <div class="bubble" :class="[`bubble-${role}`, { 'is-error': status === 'error' }]">
      <span v-if="status === 'pending'" class="thinking">
        <span class="spinner" aria-hidden="true"></span>
        正在思考…
      </span>
      <p v-else class="content">{{ content }}</p>
    </div>
  </div>
</template>

<style scoped>
.message-row {
  display: flex;
  align-items: flex-start;
  gap: var(--space-sm);
}

.row-user {
  flex-direction: row-reverse;
}

.avatar {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  font-size: 12px;
  font-weight: 600;
  user-select: none;
}

.avatar-user {
  background: var(--color-primary);
  color: var(--color-text-invert);
}

.avatar-assistant {
  background: var(--color-primary-bg);
  color: var(--color-primary);
}

.bubble {
  max-width: 72%;
  padding: 10px 14px;
  border-radius: var(--radius-lg);
  font-size: 14px;
  line-height: 1.7;
}

.bubble-user {
  background: var(--color-primary);
  color: var(--color-text-invert);
  border-bottom-right-radius: var(--radius-sm);
}

.bubble-assistant {
  background: var(--color-surface);
  color: var(--color-text);
  border: 1px solid var(--color-border);
  border-bottom-left-radius: var(--radius-sm);
}

.bubble-assistant.is-error {
  border-color: var(--color-danger);
  color: var(--color-danger);
}

.content {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}

.thinking {
  display: inline-flex;
  align-items: center;
  gap: var(--space-sm);
  color: var(--color-text-muted);
  font-size: 13px;
}

@media (max-width: 768px) {
  .bubble {
    max-width: 84%;
  }
}
</style>