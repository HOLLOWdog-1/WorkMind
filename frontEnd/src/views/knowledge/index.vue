<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import {
  addTextDocument,
  clearCache as clearCacheApi,
  deleteDocument,
  getDocument,
  listDocuments,
  searchKnowledge,
  uploadDocument,
} from '@/stores/rag'

defineOptions({ name: 'KnowledgeView' })

type Tab = 'text' | 'file'

interface RagDocument {
  id: string
  title: string
  source: string
  chunkSize: number
  chunkCount: number
  createdAt: string
  updatedAt: string
}

interface SearchResult {
  docId: string
  title: string
  source: string
  index: number
  text: string
  score: number
}

interface Chunk {
  index: number
  text: string
}

interface Stats {
  documents: number
  chunks: number
  dimension: number
}

const documents = ref<RagDocument[]>([])
const stats = ref<Stats>({ documents: 0, chunks: 0, dimension: 0 })
const loading = ref(false)

const tab = ref<Tab>('text')
const form = reactive({ title: '', id: '', text: '', chunkSize: 500, overlap: 80 })
const selectedFile = ref<File | null>(null)
const dragging = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const submitting = ref(false)
const errorText = ref('')
const successText = ref('')

const query = ref('')
const results = ref<SearchResult[]>([])
const searching = ref(false)
const searched = ref(false)

const expandedId = ref('')
const detailChunks = ref<Chunk[]>([])
const detailLoading = ref(false)

const estimatedChunks = computed(() => {
  const length = form.text.trim().length
  if (!length) return 0
  const step = Math.max(1, (Number(form.chunkSize) || 500) - (Number(form.overlap) || 0))
  return Math.max(1, Math.ceil(length / step))
})

function errMessage(error: any): string {
  return error?.response?.data?.error?.message || error?.message || '操作失败，请稍后重试'
}

function formatDate(value: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

async function refresh() {
  loading.value = true
  try {
    const response = await listDocuments()
    documents.value = response.data?.documents ?? []
    stats.value = response.data?.stats ?? { documents: 0, chunks: 0, dimension: 0 }
  } catch (error) {
    errorText.value = errMessage(error)
  } finally {
    loading.value = false
  }
}

onMounted(refresh)

// ── 文件选择 ───────────────────────────────────────────────────
const ACCEPT_EXT = /\.(md|markdown|txt|text)$/i
const MAX_FILE_SIZE = 5 * 1024 * 1024

function pickFile(file: File | null) {
  if (!file) return
  if (!ACCEPT_EXT.test(file.name)) {
    errorText.value = '仅支持 .md / .markdown / .txt 文件'
    return
  }
  if (file.size > MAX_FILE_SIZE) {
    errorText.value = '文件超过 5MB 限制'
    return
  }
  errorText.value = ''
  selectedFile.value = file
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  pickFile(input.files?.[0] ?? null)
  input.value = ''
}

function onDrop(event: DragEvent) {
  dragging.value = false
  pickFile(event.dataTransfer?.files?.[0] ?? null)
}

function clearFile() {
  selectedFile.value = null
}

// ── 入库 ───────────────────────────────────────────────────────
async function submit() {
  if (submitting.value) return
  errorText.value = ''
  successText.value = ''

  if (tab.value === 'text' && !form.text.trim()) {
    errorText.value = '请先输入要入库的内容'
    return
  }
  if (tab.value === 'file' && !selectedFile.value) {
    errorText.value = '请选择一个 .md / .txt 文件'
    return
  }

  submitting.value = true
  try {
    if (tab.value === 'text') {
      const response = await addTextDocument({
        text: form.text,
        title: form.title.trim() || undefined,
        id: form.id.trim() || undefined,
        chunkSize: form.chunkSize,
        overlap: form.overlap,
      })
      const doc = response.data?.document
      successText.value = `已入库「${doc?.title ?? '文档'}」，生成 ${doc?.chunkCount ?? 0} 个切片`
      form.text = ''
    } else {
      const data = new FormData()
      data.append('file', selectedFile.value as File)
      if (form.title.trim()) data.append('title', form.title.trim())
      if (form.id.trim()) data.append('id', form.id.trim())
      data.append('chunkSize', String(form.chunkSize))
      data.append('overlap', String(form.overlap))

      const response = await uploadDocument(data)
      const doc = response.data?.document
      successText.value = `已上传「${selectedFile.value?.name}」，生成 ${doc?.chunkCount ?? 0} 个切片`
      clearFile()
    }

    form.title = ''
    form.id = ''
    await refresh()
  } catch (error) {
    errorText.value = errMessage(error)
  } finally {
    submitting.value = false
  }
}

// ── 文档操作 ───────────────────────────────────────────────────
async function toggleDetail(id: string) {
  if (expandedId.value === id) {
    expandedId.value = ''
    detailChunks.value = []
    return
  }

  detailLoading.value = true
  try {
    const response = await getDocument(id)
    detailChunks.value = response.data?.document?.chunks ?? []
    expandedId.value = id
  } catch (error) {
    errorText.value = errMessage(error)
  } finally {
    detailLoading.value = false
  }
}

async function removeDoc(doc: RagDocument) {
  if (!window.confirm(`确定删除「${doc.title}」吗？`)) return
  try {
    await deleteDocument(doc.id)
    if (expandedId.value === doc.id) {
      expandedId.value = ''
      detailChunks.value = []
    }
    await refresh()
  } catch (error) {
    errorText.value = errMessage(error)
  }
}

async function clearAll() {
  if (!window.confirm('确定清空全部知识库缓存吗？')) return
  try {
    await clearCacheApi()
    results.value = []
    searched.value = false
    expandedId.value = ''
    detailChunks.value = []
    await refresh()
  } catch (error) {
    errorText.value = errMessage(error)
  }
}

// ── 检索 ───────────────────────────────────────────────────────
async function doSearch() {
  if (searching.value || !query.value.trim()) return
  errorText.value = ''
  searching.value = true
  try {
    const response = await searchKnowledge({ query: query.value.trim(), topK: 5 })
    results.value = response.data?.results ?? []
    searched.value = true
  } catch (error) {
    errorText.value = errMessage(error)
  } finally {
    searching.value = false
  }
}

function scoreLevel(score: number): string {
  if (score >= 0.6) return 'high'
  if (score >= 0.4) return 'mid'
  return 'low'
}
</script>

<template>
  <div class="knowledge-page">
    <header class="page-header">
      <div>
        <h2 class="page-title">知识库</h2>
        <p class="page-subtitle">粘贴文本或上传 Markdown，自动切片并向量化，支持相似度检索</p>
      </div>
      <div class="stats">
        <span class="stat"><b>{{ stats.documents }}</b> 文档</span>
        <span class="stat"><b>{{ stats.chunks }}</b> 切片</span>
        <span class="stat"><b>{{ stats.dimension }}</b> 维</span>
        <button class="btn btn-ghost" type="button" :disabled="loading" @click="refresh">
          刷新
        </button>
      </div>
    </header>

    <p v-if="errorText" class="alert error">{{ errorText }}</p>
    <p v-if="successText" class="alert success">{{ successText }}</p>

    <div class="layout">
      <!-- 左：入库 -->
      <section class="card panel">
        <header class="panel-header">
          <h3>添加知识</h3>
          <div class="tabs" role="tablist">
            <button
              class="tab"
              :class="{ active: tab === 'text' }"
              type="button"
              role="tab"
              :aria-selected="tab === 'text'"
              @click="tab = 'text'"
            >
              粘贴文本
            </button>
            <button
              class="tab"
              :class="{ active: tab === 'file' }"
              type="button"
              role="tab"
              :aria-selected="tab === 'file'"
              @click="tab = 'file'"
            >
              上传文件
            </button>
          </div>
        </header>

        <div class="field-row">
          <label class="field">
            <span>标题（可选）</span>
            <input v-model="form.title" class="input" type="text" placeholder="例如：员工手册" />
          </label>
          <label class="field">
            <span>文档 ID（可选）</span>
            <input v-model="form.id" class="input" type="text" placeholder="留空自动生成" />
          </label>
        </div>

        <template v-if="tab === 'text'">
          <textarea
            v-model="form.text"
            class="input editor"
            rows="12"
            placeholder="# 标题&#10;&#10;正文内容，支持纯文本或 Markdown，会原样切片入库"
          ></textarea>
          <div class="hint-row">
            <span>已输入 {{ form.text.length }} 字符</span>
            <span v-if="form.text.trim()">预计 {{ estimatedChunks }} 个切片</span>
          </div>
        </template>

        <template v-else>
          <div
            class="dropzone"
            :class="{ active: dragging }"
            @dragover.prevent="dragging = true"
            @dragleave.prevent="dragging = false"
            @drop.prevent="onDrop"
          >
            <input
              ref="fileInput"
              type="file"
              accept=".md,.markdown,.txt,text/markdown,text/plain"
              hidden
              @change="onFileChange"
            />
            <template v-if="selectedFile">
              <div class="file-info">
                <span class="file-name">{{ selectedFile.name }}</span>
                <span class="file-size">{{ formatSize(selectedFile.size) }}</span>
              </div>
              <button class="link-btn" type="button" @click="clearFile">移除</button>
            </template>
            <template v-else>
              <p>拖拽 .md / .markdown / .txt 文件到这里</p>
              <button class="link-btn" type="button" @click="fileInput?.click()">点击选择文件</button>
              <span class="drop-hint">单个文件不超过 5MB</span>
            </template>
          </div>
        </template>

        <details class="advanced">
          <summary>高级选项</summary>
          <div class="field-row">
            <label class="field">
              <span>切片大小（字符）</span>
              <input v-model.number="form.chunkSize" class="input" type="number" min="50" max="2000" />
            </label>
            <label class="field">
              <span>切片重叠（字符）</span>
              <input v-model.number="form.overlap" class="input" type="number" min="0" max="500" />
            </label>
          </div>
        </details>

        <button class="btn btn-primary submit" type="button" :disabled="submitting" @click="submit">
          <span v-if="submitting" class="spinner" aria-hidden="true"></span>
          {{ submitting ? '处理中…' : tab === 'text' ? '切片并入库' : '上传并入库' }}
        </button>
      </section>

      <!-- 右：检索 -->
      <section class="card panel">
        <header class="panel-header">
          <h3>检索测试</h3>
          <span class="panel-hint">余弦相似度 Top 5</span>
        </header>

        <div class="search-row">
          <input
            v-model="query"
            class="input"
            type="text"
            placeholder="输入问题，例如：年假怎么算？"
            @keyup.enter="doSearch"
          />
          <button
            class="btn btn-primary"
            type="button"
            :disabled="searching || !query.trim()"
            @click="doSearch"
          >
            {{ searching ? '检索中…' : '检索' }}
          </button>
        </div>

        <div v-if="results.length" class="results">
          <article v-for="item in results" :key="`${item.docId}-${item.index}`" class="result">
            <div class="result-head">
              <span class="score" :class="scoreLevel(item.score)">
                {{ (item.score * 100).toFixed(0) }}%
              </span>
              <span class="result-title">{{ item.title }}</span>
              <span class="result-index">#{{ item.index + 1 }}</span>
            </div>
            <p class="result-text">{{ item.text }}</p>
          </article>
        </div>
        <div v-else class="empty-block">
          <p>{{ searched ? '没有命中，换个问法试试' : '入库后在左侧输入问题，验证检索效果' }}</p>
        </div>
      </section>
    </div>

    <!-- 文档列表 -->
    <section class="card panel">
      <header class="panel-header">
        <h3>已入库文档</h3>
        <button
          v-if="documents.length"
          class="btn btn-danger"
          type="button"
          @click="clearAll"
        >
          清空缓存
        </button>
      </header>

      <div v-if="loading && !documents.length" class="empty-block">
        <span class="spinner" aria-hidden="true"></span>
        <p>加载中…</p>
      </div>
      <div v-else-if="!documents.length" class="empty-block">
        <p>还没有文档，先在上方添加一条</p>
      </div>

      <div v-else class="doc-list">
        <div v-for="doc in documents" :key="doc.id" class="doc-item">
          <div class="doc-row">
            <div class="doc-main">
              <div class="doc-title">
                {{ doc.title }}
                <span v-if="doc.source && doc.source !== doc.title" class="doc-source">{{ doc.source }}</span>
              </div>
              <div class="doc-meta">
                {{ doc.chunkCount }} 个切片 · 更新于 {{ formatDate(doc.updatedAt) }}
              </div>
            </div>
            <div class="doc-actions">
              <button
                class="btn btn-ghost"
                type="button"
                :disabled="detailLoading && expandedId !== doc.id"
                @click="toggleDetail(doc.id)"
              >
                {{ expandedId === doc.id ? '收起' : '查看切片' }}
              </button>
              <button class="btn btn-danger" type="button" @click="removeDoc(doc)">删除</button>
            </div>
          </div>

          <div v-if="expandedId === doc.id" class="doc-chunks">
            <div v-for="chunk in detailChunks" :key="chunk.index" class="chunk">
              <span class="chunk-index">#{{ chunk.index + 1 }}</span>
              <p class="chunk-text">{{ chunk.text }}</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.knowledge-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-lg);
  max-width: 1200px;
  margin: 0 auto;
}

.page-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--space-md);
  flex-wrap: wrap;
}

.page-title {
  font-size: 1.25rem;
  font-weight: 600;
  color: var(--color-text);
}

.page-subtitle {
  margin-top: 4px;
  font-size: 13px;
  color: var(--color-text-muted);
}

.stats {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  flex-wrap: wrap;
}

.stat {
  padding: 4px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-full);
  background: var(--color-surface);
  font-size: 12px;
  color: var(--color-text-muted);
}

.stat b {
  color: var(--color-primary);
  font-weight: 600;
}

.alert {
  padding: 10px 14px;
  border-radius: var(--radius-md);
  font-size: 13px;
}

.alert.error {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: var(--color-danger);
}

.alert.success {
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  color: #047857;
}

[data-theme='dark'] .alert.error {
  background: rgba(239, 68, 68, 0.12);
  border-color: rgba(239, 68, 68, 0.35);
}

[data-theme='dark'] .alert.success {
  background: rgba(16, 185, 129, 0.12);
  border-color: rgba(16, 185, 129, 0.35);
  color: #6ee7b7;
}

.layout {
  display: grid;
  grid-template-columns: 1.05fr 1fr;
  gap: var(--space-lg);
  align-items: start;
}

.panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
}

.panel-header h3 {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text);
}

.panel-hint {
  font-size: 11px;
  color: var(--color-text-muted);
}

.tabs {
  display: inline-flex;
  padding: 3px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-full);
  background: var(--color-bg);
}

.tab {
  padding: 4px 12px;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--color-text-muted);
  font-size: 12px;
  transition: background var(--transition), color var(--transition);
}

.tab.active {
  background: var(--color-surface);
  color: var(--color-primary);
  box-shadow: var(--shadow-sm);
  font-weight: 500;
}

.field-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-sm);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--color-text-muted);
}

.editor {
  min-height: 220px;
  line-height: 1.7;
  resize: vertical;
}

.hint-row {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--color-text-muted);
}

.dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 160px;
  padding: var(--space-lg);
  border: 1px dashed var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg);
  font-size: 13px;
  color: var(--color-text-sub);
  text-align: center;
  transition: border-color var(--transition), background var(--transition);
}

.dropzone.active {
  border-color: var(--color-primary);
  background: var(--color-primary-bg);
}

.drop-hint {
  font-size: 11px;
  color: var(--color-text-muted);
}

.file-info {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.file-name {
  font-weight: 500;
  color: var(--color-text);
}

.file-size {
  font-size: 11px;
  color: var(--color-text-muted);
}

.link-btn {
  padding: 0;
  background: transparent;
  color: var(--color-primary);
  font-size: 13px;
}

.link-btn:hover {
  text-decoration: underline;
}

.advanced summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--color-text-muted);
}

.advanced summary:hover {
  color: var(--color-primary);
}

.advanced[open] summary {
  margin-bottom: var(--space-sm);
}

.submit {
  justify-content: center;
  padding: 10px 16px;
}

.search-row {
  display: flex;
  gap: var(--space-sm);
}

.results {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  max-height: 420px;
  overflow-y: auto;
  padding-right: 2px;
}

.result {
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg);
}

.result-head {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin-bottom: 4px;
}

.score {
  padding: 1px 8px;
  border-radius: var(--radius-full);
  font-size: 11px;
  font-weight: 600;
}

.score.high {
  background: rgba(16, 185, 129, 0.14);
  color: var(--color-success);
}

.score.mid {
  background: rgba(245, 158, 11, 0.16);
  color: var(--color-warning);
}

.score.low {
  background: var(--color-border-light);
  color: var(--color-text-muted);
}

.result-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text);
}

.result-index {
  font-size: 11px;
  color: var(--color-text-muted);
}

.result-text {
  font-size: 12px;
  line-height: 1.7;
  color: var(--color-text-sub);
  white-space: pre-wrap;
  word-break: break-word;
}

.empty-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-sm);
  min-height: 140px;
  padding: var(--space-lg);
  border: 1px dashed var(--color-border);
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
  font-size: 12px;
  text-align: center;
}

.doc-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.doc-item {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  overflow: hidden;
}

.doc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-md);
  padding: 10px 12px;
  background: var(--color-bg);
}

.doc-main {
  min-width: 0;
}

.doc-title {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: 13px;
  font-weight: 500;
  color: var(--color-text);
}

.doc-source {
  padding: 0 6px;
  border-radius: var(--radius-full);
  background: var(--color-primary-bg);
  color: var(--color-primary);
  font-size: 10px;
}

.doc-meta {
  margin-top: 2px;
  font-size: 11px;
  color: var(--color-text-muted);
}

.doc-actions {
  display: flex;
  gap: var(--space-sm);
  flex-shrink: 0;
}

.doc-chunks {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  padding: var(--space-md);
  border-top: 1px solid var(--color-border);
  background: var(--color-surface);
}

.chunk {
  display: flex;
  gap: var(--space-sm);
  font-size: 12px;
  line-height: 1.7;
}

.chunk-index {
  flex-shrink: 0;
  color: var(--color-primary);
  font-weight: 500;
}

.chunk-text {
  color: var(--color-text-sub);
  white-space: pre-wrap;
  word-break: break-word;
}

@media (max-width: 1000px) {
  .layout {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .field-row {
    grid-template-columns: 1fr;
  }

  .page-header {
    align-items: flex-start;
  }

  .doc-row {
    flex-direction: column;
    align-items: flex-start;
  }

  .doc-actions {
    width: 100%;
  }
}
</style>