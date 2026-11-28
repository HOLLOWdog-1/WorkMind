<script setup lang="ts">
import { onBeforeUnmount, reactive, ref, watch } from 'vue'
import { createPrompt as createPromptApi, deletePrompt as deletePromptApi } from '@/stores/chat'

interface PromptItem {
  id: string
  name: string
  description?: string
  content?: string
  builtin: boolean
  createdAt?: string
}

const props = defineProps<{
  open: boolean
  prompts: PromptItem[]
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'changed'): void
}>()

const form = reactive({ name: '', description: '', content: '' })
const submitting = ref(false)
const deletingId = ref('')
const errorText = ref('')

function resetForm() {
  form.name = ''
  form.description = ''
  form.content = ''
  errorText.value = ''
}

watch(
  () => props.open,
  (open) => {
    if (open) resetForm()
  },
)

async function submit() {
  if (submitting.value) return
  errorText.value = ''

  if (!form.name.trim()) {
    errorText.value = '请填写名称'
    return
  }
  if (!form.content.trim()) {
    errorText.value = '请填写 prompt 内容'
    return
  }

  submitting.value = true
  try {
    await createPromptApi({
      name: form.name.trim(),
      description: form.description.trim(),
      content: form.content.trim(),
    })
    resetForm()
    emit('changed')
  } catch (error: any) {
    errorText.value = error?.response?.data?.error?.message || error?.message || '新建失败，请稍后重试'
  } finally {
    submitting.value = false
  }
}

async function remove(prompt: PromptItem) {
  if (prompt.builtin || deletingId.value) return
  if (!window.confirm(`确定删除「${prompt.name}」吗？`)) return

  deletingId.value = prompt.id
  errorText.value = ''
  try {
    await deletePromptApi(prompt.id)
    emit('changed')
  } catch (error: any) {
    errorText.value = error?.response?.data?.error?.message || error?.message || '删除失败，请稍后重试'
  } finally {
    deletingId.value = ''
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.open) emit('close')
}

watch(
  () => props.open,
  (open) => {
    if (open) window.addEventListener('keydown', handleKeydown)
    else window.removeEventListener('keydown', handleKeydown)
  },
)

onBeforeUnmount(() => window.removeEventListener('keydown', handleKeydown))
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="prompt-mask" @click.self="emit('close')">
      <section class="prompt-dialog" role="dialog" aria-modal="true" aria-label="Prompt 管理">
        <header class="dialog-header">
          <div>
            <h3>Prompt 管理</h3>
            <p>内置 prompt 固定不可删除，自定义 prompt 会出现在对话的切换列表里</p>
          </div>
          <button class="icon-btn" type="button" aria-label="关闭" @click="emit('close')">✕</button>
        </header>

        <div class="dialog-body">
          <div class="list">
            <div v-for="prompt in prompts" :key="prompt.id" class="prompt-row">
              <div class="prompt-info">
                <span class="prompt-name">
                  {{ prompt.name }}
                  <span v-if="prompt.builtin" class="badge">内置</span>
                </span>
                <span class="prompt-desc">{{ prompt.description || '未填写描述' }}</span>
              </div>
              <button
                class="ghost-btn danger"
                type="button"
                :disabled="prompt.builtin || deletingId === prompt.id"
                @click="remove(prompt)"
              >
                {{ deletingId === prompt.id ? '删除中…' : '删除' }}
              </button>
            </div>
          </div>

          <form class="create-form" @submit.prevent="submit">
            <h4>新建 Prompt</h4>

            <label class="field">
              <span>名称</span>
              <input v-model="form.name" type="text" maxlength="40" placeholder="例如：周报助手" />
            </label>

            <label class="field">
              <span>描述（可选）</span>
              <input v-model="form.description" type="text" maxlength="120" placeholder="一句话说明用途" />
            </label>

            <label class="field">
              <span>内容</span>
              <textarea
                v-model="form.content"
                rows="4"
                maxlength="4000"
                placeholder="例如：你是一名周报助手，按「本周完成 / 风险 / 下周计划」三段输出…"
              ></textarea>
            </label>

            <p v-if="errorText" class="error-text">{{ errorText }}</p>

            <div class="form-actions">
              <button class="primary-btn" type="submit" :disabled="submitting">
                {{ submitting ? '保存中…' : '保存 Prompt' }}
              </button>
            </div>
          </form>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.prompt-mask {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-md);
  background: rgba(15, 23, 42, 0.45);
}

.prompt-dialog {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 640px;
  max-height: 86vh;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  box-shadow: 0 20px 50px rgba(15, 23, 42, 0.25);
  overflow: hidden;
}

.dialog-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-md);
  padding: var(--space-md) var(--space-lg);
  border-bottom: 1px solid var(--color-border);
}

.dialog-header h3 {
  font-size: 1rem;
  color: var(--color-text);
}

.dialog-header p {
  margin-top: 4px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.icon-btn {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-sm);
  color: var(--color-text-muted);
  font-size: 14px;
  transition: background var(--transition), color var(--transition);
}

.icon-btn:hover {
  background: var(--color-bg);
  color: var(--color-text);
}

.dialog-body {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-lg);
  padding: var(--space-lg);
  overflow-y: auto;
}

.list {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.prompt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
  padding: 10px 12px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.prompt-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
}

.prompt-name {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text);
}

.badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--color-primary-bg);
  color: var(--color-primary);
  font-size: 10px;
  font-weight: 500;
}

.prompt-desc {
  font-size: 12px;
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ghost-btn {
  flex-shrink: 0;
  padding: 4px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  font-size: 12px;
  transition: border-color var(--transition), color var(--transition);
}

.ghost-btn:hover:not(:disabled) {
  border-color: var(--color-danger);
  color: var(--color-danger);
}

.ghost-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.create-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  padding: var(--space-md);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg);
}

.create-form h4 {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.field input,
.field textarea {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 13px;
  font-family: inherit;
  resize: vertical;
}

.field input:focus,
.field textarea:focus {
  outline: none;
  border-color: var(--color-primary);
}

.error-text {
  font-size: 12px;
  color: var(--color-danger);
}

.form-actions {
  display: flex;
  justify-content: flex-end;
}

.primary-btn {
  padding: 8px 16px;
  border-radius: var(--radius-md);
  background: var(--color-primary);
  color: var(--color-text-invert);
  font-size: 13px;
  font-weight: 500;
}

.primary-btn:hover:not(:disabled) {
  background: var(--color-primary-light);
}

.primary-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

@media (max-width: 640px) {
  .dialog-body {
    grid-template-columns: 1fr;
  }
}
</style>