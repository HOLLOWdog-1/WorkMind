<script setup lang="ts">
import axios from 'axios'
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'

import {
  listWorkflowTemplates,
  resumeWorkflow,
  startWorkflow,
  type WorkflowEventPayload,
  type WorkflowTemplate,
} from '@/stores/workflow'

defineOptions({ name: 'WorkflowView' })

type Phase = 'idle' | 'running' | 'paused' | 'done' | 'error'
type StepStatus = 'pending' | 'running' | 'done' | 'review'

interface StepItem {
  label: string
  status: StepStatus
}

interface FieldConfig {
  field: string
  label: string
  placeholder: string
  rows?: number
}

const INPUT_FIELDS: Record<string, FieldConfig[]> = {
  weekly: [
    { field: 'points', label: '工作要点', placeholder: '列出本周完成的事项、数据、问题…', rows: 6 },
    { field: 'dept', label: '部门', placeholder: '研发部' },
  ],
  meeting: [
    { field: 'rawNote', label: '会议原始记录', placeholder: '粘贴会议记录、聊天记录或速记内容…', rows: 7 },
  ],
  email: [
    { field: 'draft', label: '邮件草稿', placeholder: '粘贴需要润色的邮件内容…', rows: 7 },
  ],
  prd: [
    { field: 'requirement', label: '用户需求', placeholder: '一句话描述要做的产品或功能…', rows: 5 },
  ],
}

const FINAL_FIELDS: Record<string, string> = {
  weekly: 'report',
  meeting: 'minutes',
  email: 'polished',
  prd: 'prd',
}

// 人工审核暂停时，展示当前节点已经产出的内容
const PREVIEW_FIELDS: Record<string, { field: string; label: string }[]> = {
  weekly: [
    { field: 'highlights', label: '本周亮点' },
    { field: 'risks', label: '风险与阻塞' },
  ],
  meeting: [
    { field: 'attendees', label: '参会人员' },
    { field: 'topics', label: '议题' },
    { field: 'conclusions', label: '讨论结论' },
    { field: 'actions', label: '行动项' },
  ],
  email: [
    { field: 'intent', label: '意图分析' },
    { field: 'issues', label: '问题清单' },
  ],
  prd: [
    { field: 'problem', label: '核心问题' },
    { field: 'features', label: '功能点' },
    { field: 'constraints', label: '边界与约束' },
  ],
}

const PHASE_LABELS: Record<Phase, string> = {
  idle: '待开始',
  running: '执行中',
  paused: '待人工审核',
  done: '已完成',
  error: '执行失败',
}

const templates = ref<WorkflowTemplate[]>([])
const templatesError = ref('')
const selectedId = ref('')
const phase = ref<Phase>('idle')
const steps = ref<StepItem[]>([])
const output = ref('')
const threadId = ref('')
const feedback = ref('')
const errorMsg = ref('')
const pausedState = ref<Record<string, unknown>>({})

const inputValues = reactive<Record<string, string>>({
  points: '',
  dept: '研发部',
  rawNote: '',
  draft: '',
  requirement: '',
})

let streamController: AbortController | null = null

const selected = computed(
  () => templates.value.find((item) => item.id === selectedId.value) ?? null,
)
const fields = computed(() => INPUT_FIELDS[selectedId.value] ?? [])
const canRun = computed(() => {
  const primary = fields.value[0]
  return Boolean(
    selected.value &&
      primary &&
      inputValues[primary.field]?.trim() &&
      phase.value !== 'running' &&
      phase.value !== 'paused',
  )
})
const previewItems = computed(() => {
  const config = PREVIEW_FIELDS[selectedId.value] ?? []
  return config
    .map((item) => {
      const value = pausedState.value[item.field]
      return { label: item.label, value: typeof value === 'string' ? value.trim() : '' }
    })
    .filter((item) => item.value)
})

async function loadTemplates() {
  try {
    const response = await listWorkflowTemplates()
    templates.value = (response.data?.templates ?? []) as WorkflowTemplate[]
    if (templates.value.length > 0) selectTemplate(templates.value[0]!.id)
  } catch {
    templatesError.value = '工作流模板加载失败'
  }
}

function resetSteps() {
  steps.value = (selected.value?.steps ?? []).map((label) => ({ label, status: 'pending' }))
}

function selectTemplate(id: string) {
  if (phase.value === 'running' || phase.value === 'paused') return

  selectedId.value = id
  phase.value = 'idle'
  output.value = ''
  threadId.value = ''
  feedback.value = ''
  errorMsg.value = ''
  resetSteps()
}

function buildInput(): Record<string, string> {
  const result: Record<string, string> = {}
  for (const field of fields.value) {
    result[field.field] = inputValues[field.field]?.trim() ?? ''
  }
  return result
}

function toErrorMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as { error?: { message?: string } } | undefined
    return data?.error?.message || (error.response ? '请求失败，请稍后重试' : '网络异常，请确认后端服务已启动')
  }
  return error instanceof Error ? error.message : '请求失败，请稍后重试'
}

function updateStep(label: string, status?: string) {
  const step = steps.value.find((item) => item.label === label)
  if (!step) return
  if (status === 'running') step.status = 'running'
  else if (status === 'done') step.status = 'done'
}

function readFinal(state?: Record<string, unknown>): string {
  const key = FINAL_FIELDS[selectedId.value]
  const value = key ? state?.[key] : undefined
  return typeof value === 'string' ? value : ''
}

function handleEvent(event: string, data: WorkflowEventPayload) {
  if (event === 'step') {
    updateStep(data.label ?? '', data.status)
    return
  }

  if (event === 'token') {
    output.value += data.token ?? ''
    return
  }

  if (event === 'paused') {
    threadId.value = data.threadId ?? ''
    pausedState.value = data.state ?? {}
    const review = steps.value.find((item) => item.label === '人工审核')
    if (review) review.status = 'review'
    phase.value = 'paused'
    return
  }

  if (event === 'done') {
    phase.value = 'done'
    steps.value.forEach((item) => {
      if (item.status === 'running' || item.status === 'review') item.status = 'done'
    })
    if (!output.value) output.value = readFinal(data.state)
    return
  }

  if (event === 'error') {
    phase.value = 'error'
    errorMsg.value = data.message || '工作流执行失败'
  }
}

function handleStreamError(error: unknown) {
  if (error instanceof DOMException && error.name === 'AbortError') {
    phase.value = 'error'
    errorMsg.value = '已停止执行'
    return
  }
  phase.value = 'error'
  errorMsg.value = toErrorMessage(error)
}

async function run() {
  if (!canRun.value || !selected.value) return

  output.value = ''
  threadId.value = ''
  feedback.value = ''
  errorMsg.value = ''
  pausedState.value = {}
  resetSteps()
  phase.value = 'running'

  const controller = new AbortController()
  streamController = controller

  try {
    await startWorkflow({
      type: selectedId.value,
      input: buildInput(),
      signal: controller.signal,
      onEvent: handleEvent,
    })

    if (phase.value === 'running') {
      phase.value = 'error'
      errorMsg.value = '工作流未返回结果'
    }
  } catch (error) {
    handleStreamError(error)
  } finally {
    if (streamController === controller) streamController = null
  }
}

async function resume() {
  if (phase.value !== 'paused' || !threadId.value) return

  phase.value = 'running'
  const review = steps.value.find((item) => item.label === '人工审核')
  if (review) review.status = 'running'
  errorMsg.value = ''

  const controller = new AbortController()
  streamController = controller

  try {
    await resumeWorkflow({
      type: selectedId.value,
      threadId: threadId.value,
      feedback: feedback.value.trim(),
      signal: controller.signal,
      onEvent: handleEvent,
    })
    feedback.value = ''

    if (phase.value === 'running') {
      phase.value = 'error'
      errorMsg.value = '工作流未返回结果'
    }
  } catch (error) {
    handleStreamError(error)
  } finally {
    if (streamController === controller) streamController = null
  }
}

function stop() {
  streamController?.abort()
}

function resetRun() {
  streamController?.abort()
  phase.value = 'idle'
  output.value = ''
  threadId.value = ''
  feedback.value = ''
  errorMsg.value = ''
  pausedState.value = {}
  resetSteps()
}

onMounted(loadTemplates)
onBeforeUnmount(() => streamController?.abort())
</script>

<template>
  <div class="workflow-page">
    <!-- 左：模板列表 -->
    <aside class="template-pane">
      <header class="pane-head">
        <span class="pane-title">工作流模板</span>
        <span class="pane-count">{{ templates.length }}</span>
      </header>

      <div class="template-list">
        <button
          v-for="template in templates"
          :key="template.id"
          class="template-item"
          :class="{ active: template.id === selectedId }"
          type="button"
          :disabled="phase === 'running' || phase === 'paused'"
          @click="selectTemplate(template.id)"
        >
          <span class="template-name">{{ template.name }}</span>
          <span class="template-desc">{{ template.description }}</span>
          <span class="template-steps">{{ template.steps.length }} 个步骤</span>
        </button>

        <p v-if="templatesError" class="pane-empty">{{ templatesError }}</p>
        <p v-else-if="templates.length === 0" class="pane-empty">加载中…</p>
      </div>
    </aside>

    <!-- 右：工作台 -->
    <main class="workbench">
      <header class="workbench-head">
        <div class="workbench-heading">
          <h2 class="workbench-title">{{ selected?.name || '工作流' }}</h2>
          <p class="workbench-sub">{{ selected?.description || '选择一个模板开始' }}</p>
        </div>

        <div class="head-actions">
          <span class="phase-chip" :class="`phase-${phase}`">
            <span v-if="phase === 'running'" class="spinner"></span>
            {{ PHASE_LABELS[phase] }}
          </span>
          <button v-if="phase === 'running'" class="btn btn-danger" type="button" @click="stop">
            停止
          </button>
          <button
            v-if="phase === 'done' || phase === 'error'"
            class="btn btn-ghost"
            type="button"
            @click="resetRun"
          >
            重新开始
          </button>
        </div>
      </header>

      <div class="workbench-body">
        <!-- 输入区 -->
        <section v-if="phase === 'idle' || phase === 'done' || phase === 'error'" class="panel">
          <div v-for="field in fields" :key="field.field" class="field">
            <label class="field-label">{{ field.label }}</label>
            <textarea
              v-if="field.rows"
              v-model="inputValues[field.field]"
              class="input"
              :rows="field.rows"
              :placeholder="field.placeholder"
            ></textarea>
            <input
              v-else
              v-model="inputValues[field.field]"
              class="input"
              :placeholder="field.placeholder"
            />
          </div>

          <button class="btn btn-primary run-btn" type="button" :disabled="!canRun" @click="run">
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M8 5v14l11-7z" />
            </svg>
            开始执行
          </button>
        </section>

        <!-- 步骤条 -->
        <section v-if="steps.length" class="panel step-panel">
          <div class="steps">
            <div
              v-for="(step, index) in steps"
              :key="step.label"
              class="step"
              :class="`step-${step.status}`"
            >
              <span class="step-dot">
                <template v-if="step.status === 'done'">✓</template>
                <template v-else-if="step.status === 'review'">!</template>
                <span v-else-if="step.status === 'running'" class="dot-pulse"></span>
                <template v-else>{{ index + 1 }}</template>
              </span>
              <span class="step-label">{{ step.label }}</span>
            </div>
          </div>
        </section>

        <!-- 人工审核 -->
        <section v-if="phase === 'paused'" class="panel review-panel">
          <h3 class="panel-title">人工审核</h3>
          <p class="panel-desc">流程已暂停。填写修改意见后继续生成（可留空直接通过）。</p>

          <div v-if="previewItems.length" class="preview-list">
            <div v-for="item in previewItems" :key="item.label" class="preview-item">
              <span class="preview-label">{{ item.label }}</span>
              <pre class="preview-text">{{ item.value }}</pre>
            </div>
          </div>

          <textarea
            v-model="feedback"
            class="input feedback-input"
            rows="3"
            placeholder="例如：突出数据成果，语气更正式…"
          ></textarea>
          <button class="btn btn-primary" type="button" @click="resume">通过并继续</button>
        </section>

        <!-- 执行结果 -->
        <section v-if="output || phase === 'running'" class="panel output-panel">
          <h3 class="panel-title">执行结果</h3>
          <pre class="output">{{ output }}<span v-if="phase === 'running'" class="cursor-blink"></span></pre>
        </section>

        <p v-if="errorMsg" class="error-text">{{ errorMsg }}</p>
      </div>
    </main>
  </div>
</template>

<style scoped>
.workflow-page {
  display: flex;
  height: 100%;
  min-height: 460px;
  overflow: hidden;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
}

/* ── 左侧模板列表 ─────────────────────────────────────────── */
.template-pane {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  width: 250px;
  background: var(--color-surface);
  border-right: 1px solid var(--color-border);
}

.pane-head {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-md);
  border-bottom: 1px solid var(--color-border-light);
}

.pane-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text);
}

.pane-count {
  padding: 1px 8px;
  font-size: 11px;
  color: var(--color-text-muted);
  background: var(--color-border-light);
  border-radius: var(--radius-full);
}

.template-list {
  flex: 1;
  min-height: 0;
  padding: var(--space-sm);
  overflow-y: auto;
}

.template-item {
  display: flex;
  width: 100%;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 10px;
  margin-bottom: 4px;
  text-align: left;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  transition: background var(--transition), border-color var(--transition);
}

.template-item:hover:not(:disabled) {
  background: var(--color-border-light);
}

.template-item:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.template-item.active {
  background: var(--color-primary-bg);
  border-color: var(--color-primary);
}

.template-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text);
}

.template-item.active .template-name {
  color: var(--color-primary);
}

.template-desc {
  font-size: 11px;
  line-height: 1.6;
  color: var(--color-text-muted);
}

.template-steps {
  margin-top: 2px;
  font-size: 11px;
  color: var(--color-text-muted);
}

.pane-empty {
  padding: var(--space-lg);
  font-size: 12px;
  color: var(--color-text-muted);
  text-align: center;
}

/* ── 右侧工作台 ───────────────────────────────────────────── */
.workbench {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
}

.workbench-head {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  padding: var(--space-md) var(--space-lg);
  border-bottom: 1px solid var(--color-border);
}

.workbench-title {
  font-size: 1rem;
  font-weight: 600;
  color: var(--color-text);
}

.workbench-sub {
  margin-top: 2px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.head-actions {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.phase-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  font-size: 11px;
  color: var(--color-text-muted);
  background: var(--color-border-light);
  border-radius: var(--radius-full);
  white-space: nowrap;
}

.phase-chip .spinner {
  width: 11px;
  height: 11px;
}

.phase-running {
  color: var(--color-primary);
  background: var(--color-primary-bg);
}

.phase-paused {
  color: var(--color-warning);
  background: rgba(245, 158, 11, 0.14);
}

.phase-done {
  color: var(--color-success);
  background: rgba(16, 185, 129, 0.12);
}

.phase-error {
  color: var(--color-danger);
  background: rgba(239, 68, 68, 0.12);
}

.workbench-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--space-md);
  min-height: 0;
  padding: var(--space-lg);
  overflow-y: auto;
  background: var(--color-bg);
}

.panel {
  padding: var(--space-lg);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
}

.panel-title {
  margin-bottom: var(--space-sm);
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text);
}

.panel-desc {
  margin-bottom: var(--space-sm);
  font-size: 12px;
  color: var(--color-text-muted);
}

.field {
  margin-bottom: var(--space-md);
}

.field-label {
  display: block;
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text-sub);
}

.field .input {
  font-size: 13px;
}

.run-btn {
  margin-top: var(--space-xs);
}

/* ── 步骤条 ───────────────────────────────────────────────── */
.step-panel {
  padding: var(--space-md) var(--space-lg);
}

.steps {
  display: flex;
  width: 100%;
}

.step {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.step::before {
  content: '';
  position: absolute;
  top: 11px;
  left: 50%;
  width: 100%;
  height: 2px;
  background: var(--color-border);
}

.step:last-child::before {
  display: none;
}

.step-done::before {
  background: var(--color-success);
}

.step-dot {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  font-size: 11px;
  color: var(--color-text-muted);
  background: var(--color-surface);
  border: 2px solid var(--color-border);
  border-radius: 50%;
}

.step-done .step-dot {
  color: #fff;
  background: var(--color-success);
  border-color: var(--color-success);
}

.step-running .step-dot {
  color: var(--color-primary);
  border-color: var(--color-primary);
}

.step-review .step-dot {
  color: #fff;
  background: var(--color-warning);
  border-color: var(--color-warning);
}

.dot-pulse {
  width: 8px;
  height: 8px;
  background: var(--color-primary);
  border-radius: 50%;
  animation: pulse 1s infinite;
}

.step-label {
  max-width: 100%;
  padding: 0 4px;
  font-size: 11px;
  color: var(--color-text-muted);
  text-align: center;
}

.step-done .step-label {
  color: var(--color-text-sub);
}

.step-running .step-label {
  font-weight: 500;
  color: var(--color-primary);
}

.step-review .step-label {
  font-weight: 500;
  color: var(--color-warning);
}

/* ── 输出 ─────────────────────────────────────────────────── */
.output {
  max-height: 420px;
  padding: var(--space-md);
  overflow-y: auto;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.8;
  color: var(--color-text);
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.preview-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  margin-bottom: var(--space-md);
}

.preview-item {
  padding: 10px 12px;
  background: var(--color-bg);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-md);
}

.preview-label {
  display: block;
  margin-bottom: 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-sub);
}

.preview-text {
  padding: 0;
  margin: 0;
  font-family: var(--font-sans);
  font-size: 12px;
  line-height: 1.7;
  color: var(--color-text);
  white-space: pre-wrap;
  word-break: break-word;
  background: transparent;
  border: none;
}

.feedback-input {
  margin-bottom: var(--space-sm);
  font-size: 13px;
}

.error-text {
  padding: 10px 12px;
  font-size: 12px;
  color: var(--color-danger);
  background: rgba(239, 68, 68, 0.06);
  border: 1px solid rgba(239, 68, 68, 0.3);
  border-radius: var(--radius-md);
}

/* ── 响应式 ───────────────────────────────────────────────── */
@media (max-width: 960px) {
  .workflow-page {
    flex-direction: column;
  }

  .template-pane {
    width: 100%;
    max-height: 180px;
    border-right: none;
    border-bottom: 1px solid var(--color-border);
  }

  .template-list {
    display: flex;
    gap: var(--space-sm);
    overflow-x: auto;
  }

  .template-item {
    flex-shrink: 0;
    width: 180px;
    margin-bottom: 0;
  }
}

@media (max-width: 768px) {
  .workbench-head,
  .workbench-body {
    padding: var(--space-md);
  }

  .workbench-sub {
    display: none;
  }

  .step-label {
    font-size: 10px;
  }
}
</style>