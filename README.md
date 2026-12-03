# WorkMind AI — AI 执行速查手册

> 本文件是给 AI（Claude Code）自己看的工作手册，目标是**开局不重复摸索**。
> 人类读者也可参考。修改代码后若结构变化，请同步更新本文件。

---

## 1. 一句话定位

前后端分离的 AI 智能办公助手：`frontEnd/` 是 Vue 3 + Vite + TS 单页应用（WorkMind AI 控制台），`backEnd/` 是 Express 5 + LangChain 调 DeepSeek 的 Node 服务。当前**唯一打通的功能是「简易对话」**（前端聊天页 ↔ `POST /chat/easyChat`）。

- 端口：后端 `3000`（`backEnd/.env` 的 `PORT`），前端 `5173`
- 语言：全中文（注释、提交信息、UI 文案）
- git 提交风格：`feat: 中文描述`

---

## 2. 文件地图（只读这些，别乱翻）

### 后端 `backEnd/`（ESM 语法，`import`/`export`）

| 文件 | 职责 | 改这里的场景 |
|---|---|---|
| `src/index.js` | 入口：helmet/compression/cors/json 中间件 → 注册路由 → 404 兜底 → 错误中间件 → 启动 + 优雅退出 | 加新路由、调中间件 |
| `src/config/index.js` | 从 `process.env` 读配置 | 加配置项 |
| `src/routes/chat.js` | `POST /chat/easyChat`，调 `chatModel.invoke` | 改对话逻辑 |
| `src/routes/health.js` | `GET /health`（含 cache 统计）、`GET /health/live` | 健康检查 |
| `src/routes/erp.js` | `POST /erp/approval` 发起审批、`GET /erp/approval/:id` 轮询状态 | ERP 审批流 |
| `src/services/erp/approval.js` | 审批角色、`planApproval` 规划审批链、`startApproval` 后台链式执行、`getApprovalTask` 查询 | 改审批规则/角色 |
| `src/routes/workflow.js` | 工作流模板、SSE 启动/恢复（`step/token/paused/done`） | 改工作流接口 |
| `src/services/workflow/workflow.js` | 4 个 LangGraph 工作流（周报/会议/邮件/PRD）、`WORKFLOW_META` | 改工作流节点 |
| `src/services/model.js` | 构造 `ChatOpenAI`（baseURL 固定 `https://api.deepseek.com/v1`），导出单例 `chatModel` | 换模型/温度/流式 |
| `src/services/cache.js` | `ExactCache` 单例：MD5(system+message) 精确缓存，TTL + 500 条简单淘汰 | 接缓存 |
| `src/middleware/index.js` | `requestLogger`（生成 traceId、打耗时日志）、`errorMiddleware`（统一 `{error:{message,traceId}}`） | 日志/错误格式 |
| `src/utils/logger.js` | 结构化日志，`NODE_ENV=production` 时输出 JSON | 日志 |
| `package.json` | 依赖：express 5、@langchain/*、chromadb、multer、pdf-parse、zod | 加依赖 |
| `.env` | **本地真实密钥**（已 gitignore）。字段见下方 | 改配置 |

> ⚠️ `backEnd/package.json` **没有** `"type": "module"`，后端能用 `import` 是靠 Node 22+ 的语法自动探测。别改成 `require` 混用。
> ⚠️ `config.ai.deepseekKey` 实际读的是 `process.env.OPENAI_API_KEY`（不是 `DEEPSEEK_API_KEY`）。`.env` 里两个都填了同一个 key，所以能跑；改这里时注意这个坑。

`.env` 关键项：`DEEPSEEK_API_KEY`、`OPENAI_API_KEY`（embedding/RAG 用）、`PORT=3000`、`NODE_ENV`、`ALLOWED_ORIGINS=http://localhost:5173`、`PRIMARY_MODEL=deepseek-chat`、`EMBED_MODEL`、`CHROMA_URL`、`CACHE_TTL=1800000`。

### 前端 `frontEnd/src/`

| 文件 | 职责 |
|---|---|
| `main.ts` | 引入 `styles/global.css` → `createApp(App)` → Pinia → Router → mount |
| `App.vue` | 全局布局：左侧菜单（**由路由表 `meta.title` 自动生成**）+ 顶栏（主题切换/通知/设置/头像占位）+ `<RouterView>` |
| `router/index.ts` | 路由表。`/` 重定向到 `/chat`。7 个页面，全部懒加载 |
| `request/index.js` | axios 实例 `baseURL=http://localhost:3000`、默认 10s 超时。`request()` 支持位置参数或配置对象（`body` 是 `data` 别名） |
| `stores/chat.js` | **不是 store，是 API 模块**：`easyChat(body, config)`，已把超时放宽到 60s |
| `stores/agent.ts` | Agent API 模块：`listAgentTools` / `listAgentExamples` / `runAgent`（fetch + SSE） |
| `stores/erp.ts` | ERP API 模块：`parseForm` / `startApproval` / `getApproval` |
| `stores/workflow.ts` | 工作流 API 模块：`listWorkflowTemplates` / `startWorkflow` / `resumeWorkflow`（SSE） |
| `utils/sse.ts` | SSE 解析工具：`parseSseBlock` / `readSse` |
| `components/agent/ToolIcon.vue` | 按工具名渲染对应 SVG 图标 |
| `stores/app.js` | Pinia `app` store：`theme`（localStorage 持久化）+ `toasts`/`toast.success/error/...` |
| `stores/counter.ts` | Vue 模板残留，未使用 |
| `views/chat/index.vue` | 聊天页（已实现）：消息列表、pending 气泡、错误态、Enter 发送 / Shift+Enter 换行、输入框自增高、清空、自动滚底 |
| `components/chat/MessageBubble.vue` | 只展示：props `role: 'user'|'assistant'`、`content`、`status: 'ok'|'pending'|'error'` |
| `styles/global.css` | 全部设计令牌（CSS 变量）+ 深色主题（`html[data-theme="dark"]`）+ `.btn`、`.empty-state`、`.spinner` 等公共类 |
| `views/agent/index.vue` | 智能体工作流页（已实现）：左侧会话列表；右侧内容区 = 顶部工具条 + 中部步骤时间线/流式回答 + 底部输入框；localStorage 持久化 |
| `views/erp/index.vue` | ERP 审批页（已实现）：左侧对话发起审批（自动识别报销/请假），右侧审批步骤条，5s 轮询 |
| `views/workflow/index.vue` | 工作流页（已实现）：左侧模板列表，右侧输入 + 步骤条 + 流式结果 + 人工审核继续 |
| `views/{knowledge,prompt,monitor}/index.vue` | **占位页**，只有 `<h1>`，各 4 行。做功能时直接改这些文件 |
| `views/HomeView.vue`、`AboutView.vue`、`components/HelloWorld.vue`、`TheWelcome.vue`、`WelcomeItem.vue`、`icons/*`、`assets/*` | Vue 脚手架残留，**未接入路由**，可忽略/删除 |

别名：`@` → `frontEnd/src`（`vite.config.ts` 与 tsconfig 均已配）。

---

## 3. 常用命令

> ⚠️ **本机坑**：直接跑 `node`/`npm` 可能报 `fnm ... can't find the necessary environment variables`。若报错先执行 `eval "$(fnm env --use-on-cd)"` 再重试。

```bash
# 后端（在 backEnd/）
npm run dev          # node --watch src/index.js，启动后 http://localhost:3000
curl http://localhost:3000/health

# 前端（在 frontEnd/）
npm run dev          # vite，http://localhost:5173
npm run build        # type-check + build-only
npm run type-check   # vue-tsc --build
npm run lint         # oxlint + eslint --fix
npm run format       # prettier src/
npm run test:unit    # vitest
```

Node 版本要求（frontEnd engines）：`^22.18.0 || >=24.12.0`。包管理器：npm（有 `package-lock.json`）。

---

## 4. 接口清单

| 方法 | 路径 | 入参 | 出参 |
|---|---|---|---|
| GET | `/health` | — | `{status:'healthy', uptime, cache:{size,hits,misses,hitRate,savedTokens}, version}` |
| GET | `/health/live` | — | `{status:'ok', uptime}` |
| POST | `/chat/easyChat` | `{message}`（body）或 `?message=` | `{content}`；缺参 400 `{error:{message}}` |
| GET | `/agent/tools` | — | `{tools:[{name,label,description}]}` |
| GET | `/agent/examples` | — | `{examples:[{id,title,task}]}` |
| POST | `/agent/run` | `{task}`（SSE） | 事件：`tool_call` / `tool_result` / `token` / `done` / `error` |
| POST | `/erp/parse` | `{text}` | `{formType, formData}`；无法识别返回 422 |
| POST | `/erp/approval` | `{formType:'expense'\|'leave', formData}` | `{task}`，`status='running'`，含全部审批节点 |
| GET | `/erp/approval/:id` | — | `{task}`，轮询至 `status` 为 `approved`/`rejected` |
| GET | `/workflow/templates` | — | `{templates:[{id,name,description,steps}]}` |
| POST | `/workflow/start/stream` | `{type,input}`（SSE） | 事件：`step` / `token` / `paused` / `done` / `error` |
| POST | `/workflow/resume/stream` | `{type,threadId,feedback}`（SSE） | 人工审核后恢复，事件同上 |

错误统一：`{ error: { message, traceId } }`；响应头带 `X-Trace-Id`。

前端调用：
```js
import { easyChat } from '@/stores/chat'
const { data } = await easyChat({ message: '你好' })   // data.content
```

---

## 5. 执行任务前的取舍规则（省钱省时）

> **最高优先级：不要过度思考、不要过度开发。** 只做用户点名要的功能，能 100 行不写 300 行；不主动加兜底链、抽象层、额外接口/配置；不确定先问一句再动手。

1. **先读本文件**，再只打开第 2 节点名的那 1~2 个文件。占位页只有 4 行，不用读。
2. 改 UI 前先看 `styles/global.css` 的变量名（`--color-*`、`--space-*`、`--radius-*`），**复用变量，别写死颜色/间距**。
3. 新增页面 = 在 `views/` 建 `index.vue` + 在 `router/index.ts` 加一条带 `meta.title` 的路由，侧边栏菜单会自动出现。
4. 新增后端接口 = 在 `routes/` 加 router 文件 → 在 `src/index.js` `app.use` 注册 → 控制器内 `try/catch` 交给全局 `errorMiddleware`（不要自己拼 500 文案）。
5. 前端请求一律走 `@/request`；AI 类接口记得 `timeout: 60000`。
6. Vue 组件风格：`<script setup lang="ts">` + scoped style；类型用 `interface Props` + `withDefaults(defineProps<Props>())`。API 模块目前是 `.js`（`stores/chat.js`），新代码优先 `.ts`。
7. 不要引入 UI 组件库（当前是手写 CSS + CSS 变量）。
8. 改完必须验证：前端 `npm run type-check`；能跑就 `npm run dev` 实测。别只声称完成。
9. **不要把 `.env` 里的真实 key 写进任何提交/文档**。
10. **错题本规则**：同一个坑栽第 2 次 → 往第 7 节表格加一行（现象 → 原因/处理）；用户纠正我的工作方式 → 写入 `memory/feedback/`（每次会话自动加载，无需在此登记）。一次性失误不记。

---

## 6. 已知现状 / 待办线索

- RAG 已接入：`/embeddings/*` 提供切片/向量化/入库/混合检索（向量 + BM25 → RRF → 可选大模型重排，`services/rag/`）；`HYBRID_SEARCH_ENABLED`、`RERANK_ENABLED` 默认开启。
- `services/cache.js` 已实现并挂在 `/health` 统计里，但 `routes/chat.js` **尚未使用缓存**。
- 对话是非流式的（`streaming: false`）；前端用 pending 气泡模拟「正在思考」。
- 智能体、ERP 审批、工作流三个页面已实现；知识库 / 提示词 / 监控 仍为占位。
- 顶栏通知、设置、个人中心均为占位按钮。

---

## 7. 常见故障对照

> 此表随踩坑增长，只收**重复发生**的问题；一次性失误不收录，每条一行。

| 现象 | 原因 / 处理 |
|---|---|
| 前端请求报「网络异常」 | 后端没起，或端口不是 3000 |
| AI 请求超时 | `easyChat` 已设 60s；后端 `model.js` 的 `ChatOpenAI timeout: 30000` 可能先超时 |
| `node`/`npm` 报 fnm 环境错误 | `eval "$(fnm env --use-on-cd)"` |
| Express 5 路由报 `path-to-regexp` 错 | 不要写 `'*'` 做 404，用无路径的 `app.use((req,res)=>...)` |
| 改完 `config` 不生效 | `.env` 只在 `src/index.js` 第一行 `dotenv/config` 加载一次，改完重启 |
| 深色模式样式不生效 | 变量只在 `html[data-theme="dark"]` 下覆盖，需 `appStore.toggleTheme()` 写入 |