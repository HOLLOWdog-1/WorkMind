# WorkMind AI 项目架构说明

> 版本基准：`main` @ `8024c38`（2026-12-04）
> 本文档以**实际代码**为准。`README.md` 是给 AI 的工作手册，其中「文件地图 / 接口清单」已部分滞后（仍写着"唯一打通功能是简易对话"），架构相关内容以本文为准。

---

## 1. 项目全景

**定位**：前后端分离的 AI 智能办公助手。核心能力包括流式对话、知识库 RAG、工具型 Agent、固定流程工作流、ERP 审批模拟。

**技术栈**

| 层 | 技术 |
|---|---|
| 前端 | Vue 3（`<script setup>`）+ Vite + TypeScript + Pinia + Vue Router，端口 5173 |
| 后端 | Node.js + Express 5 + LangChain / LangGraph，用 `tsx` 直接运行 TS/JS 混合源码，端口 3000 |
| 数据库 | PostgreSQL 16 + pgvector（默认 `localhost:5434/workmind`） |
| 缓存/中间件 | Redis 7（默认 `localhost:6380`，目前仅连通性检查脚本使用） |
| 大模型 | DeepSeek Chat（OpenAI 兼容接口） |
| Embedding | 阿里云百炼 OpenAI 兼容模式（`bge-m3` 量级，1024 维） |
| 外部工具 | Bing Web Search API（Agent 联网搜索，可选） |

**整体形态**

```text
浏览器
  └─ Vue3 SPA (frontEnd, :5173)
       ├─ axios JSON ──────────────┐
       └─ fetch + SSE ─────────────┤
                                    ▼
                         Express 5 (backEnd, :3000)
                           ├─ 中间件：helmet / compression / cors / json / 请求日志
                           ├─ 路由：/health /chat /embeddings /agent /erp /workflow
                           ├─ 服务层：model / rag / profile / prompt / judge /
                           │          agent / workflow / erp
                           ├─ 仓储层：repositories/*（统一 SQL 入口）
                           └─ 基础设施
                                ├─ PostgreSQL + pgvector（会话、文档、审批、Prompt、画像）
                                ├─ 本地 reports/（Agent 报告落盘）
                                └─ 外部 API：DeepSeek / 百炼 Embedding / Bing
```

---

## 2. 后端架构

### 2.1 分层职责

| 层 | 目录 | 职责 | 约束 |
|---|---|---|---|
| 入口 | `src/index.js` | `dotenv/config` → 基础中间件 → 注册路由 → 404 → 错误中间件 → 启动与优雅退出 | `.env` 只在入口最先加载一次，改完必须重启 |
| 中间件 | `src/middleware/index.js` | `requestLogger`（traceId、耗时）与 `errorMiddleware`（错误分类、统一响应） | 路由内不要自己拼 500 文案，`throw createHttpError(...)` 即可 |
| 路由 | `src/routes/*.js` | 参数校验、SSE 头与事件推送、调用服务层 | 参数校验放在写 SSE 头之前，否则无法返回普通 JSON 错误 |
| 服务 | `src/services/**` | 业务编排：模型调用、RAG 管线、Agent/工作流图、审批链 | 不直接写 SQL |
| 仓储 | `src/repositories/*.ts` | 所有 SQL 与行→领域对象映射，事务封装 | 只做数据存取，不含业务判断 |
| 数据访问 | `src/db/db.ts` | `pg.Pool`、`query()`、`withTransaction()`、`closeDb()` | 连接池上限 10，慢查询/错误会打日志 |
| 类型 | `src/types/domain.ts` | 用户、会话、文档、检索结果、评测结果等领域类型 | 前后端类型各写各的，未共享 |
| 脚本 | `src/scripts/*.ts` | 迁移、RAG 评测、切片策略对比、基础设施检查 | 通过 npm scripts 执行 |

### 2.2 目录树（精简）

```text
backEnd/
├─ db/
│  ├─ init.sql                     # 只建扩展：vector、pgcrypto
│  └─ migrate/
│     ├─ 001_init.sql              # 9 张基础表
│     ├─ 002_map_to_db.sql         # 内存 Map 落库所需的列/表
│     └─ 002_vector_index.sql      # HNSW 余弦索引（表达式索引，1024 维）
├─ src/
│  ├─ index.js                     # 服务入口
│  ├─ config/index.js              # 环境变量 → config 对象
│  ├─ db/{db,migrate}.ts
│  ├─ middleware/index.js
│  ├─ routes/{health,chat,embeddings,agent,erp,workflow}.js
│  ├─ services/
│  │  ├─ model.ts                  # ChatOpenAI / OpenAIEmbeddings 工厂与单例
│  │  ├─ rag.js                    # RAG 门面：切片、入库、检索、上下文
│  │  ├─ rag/{chunk,bm25,vector-search,rrf,retrieval,rerank}.ts
│  │  ├─ prompt.js                 # Prompt 模板管理
│  │  ├─ profile.js                # 用户画像抽取与合并
│  │  ├─ judge.js                  # 双答案生成 + 裁判
│  │  ├─ cache.js                  # 精确缓存（当前未接入对话）
│  │  ├─ chat/memory.js            # 旧门面（当前未被路由引用）
│  │  ├─ agent/{agent,tools}.js    # LangGraph Agent + 6 个工具
│  │  ├─ erp/{parser,approval}.js  # 表单解析 + 多角色审批流
│  │  └─ workflow/workflow.js      # 4 个 LangGraph 工作流
│  ├─ repositories/{session,profile,prompt,doc,approval,application}Repo.ts
│  ├─ scripts/{eval-rag,compare-chunk,check-infra}.ts
│  ├─ types/domain.ts
│  └─ utils/logger.js
├─ tests/{bm25,rrf}.test.ts
├─ Dockerfile
└─ package.json                    # dev: tsx watch src/index.js
```

### 2.3 接口清单

统一错误结构：`{ error: { code, message, status, traceId, details? } }`，响应头带 `X-Trace-Id`。SSE 接口在推流后出错会改为推送 `event: error`。

**健康检查**

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | `{status, uptime, cache, version}` |
| GET | `/health/live` | 存活探针 `{status, uptime}` |

**对话 `/chat`**

| 方法 | 路径 | 入参 | 出参/说明 |
|---|---|---|---|
| POST | `/chat/easyChat` | `{message, userId?, promptId?, judge?, useRag?}` | `{content, judge?}`，一次性返回；不读写会话历史 |
| POST | `/chat/stream` | 同上 + `{sessionId?, role?}` | SSE：`status / token / done / error`，15s 心跳 `: ping` |
| GET | `/chat/prompts` | — | 内置 + 自定义 Prompt 列表 |
| POST | `/chat/prompts` | `{name, content, description?}` | 201，新建自定义 Prompt |
| DELETE | `/chat/prompts/:id` | — | 内置 Prompt 拒绝删除（403） |
| GET | `/chat/profile/:userId` | — | 查询用户画像 |
| DELETE | `/chat/profile/:userId` | — | 显式清除画像 |

**知识库 `/embeddings`**

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/embeddings/documents` | `{text, id?, title?, source?, category?, chunkSize?, overlap?}`，切片+向量化+入库 |
| GET | `/embeddings/documents` | 文档列表 + 统计 |
| GET | `/embeddings/documents/:id` | 文档详情（含切片原文） |
| DELETE | `/embeddings/documents/:id` | 删除文档（切片级联删除） |
| POST | `/embeddings/search` | `{query, topK?, category?}` → 混合检索结果 |
| POST | `/embeddings/context` | 检索并拼成可直接进 Prompt 的上下文 |
| POST | `/embeddings/chunks` | 仅切片预览，不向量化 |
| POST | `/embeddings/text` | 正文直传（`text/plain`、`text/markdown` 或 JSON） |
| POST | `/embeddings/upload` | multipart 上传 `.md/.markdown/.txt`，≤5MB |
| GET | `/embeddings/stats` | 文档数、切片数、向量维度 |
| DELETE | `/embeddings/cache` | 清空全部文档（历史命名保留） |

**Agent `/agent`**

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/agent/tools` | 工具列表 `{name,label,description}` |
| GET | `/agent/examples` | 6 个示例任务 |
| POST | `/agent/run` | `{task}`，SSE：`tool_call / tool_result / token / done / error` |

**ERP `/erp`**

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/erp/parse` | `{text}` → 自动识别报销/请假并结构化；识别失败 422 |
| POST | `/erp/approval` | `{formType, formData}` → 立即返回任务快照，后台跑审批链 |
| GET | `/erp/approval/:id` | 查询任务，前端每 5s 轮询 |

**工作流 `/workflow`**

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/workflow/templates` | 4 个模板元数据 |
| POST | `/workflow/start/stream` | `{type, input}`，SSE：`step / token / paused / done / error` |
| POST | `/workflow/resume/stream` | `{type, threadId, feedback}`，人工审核后恢复 |

### 2.4 数据模型

| 表 | 用途 | 关键字段 |
|---|---|---|
| `schema_migrations` | 迁移版本记录 | `id`, `applied_at` |
| `users` | 用户与角色 | `id`, `username`, `password_hash`, `role`（user/manager/director/admin） |
| `sessions` | 对话会话 | `id`, `user_id`, `role`, `updated_at` |
| `messages` | 会话消息 | `session_id`（级联删除）, `role`, `content`, `created_at` |
| `profiles` | 用户长期画像 | `user_id` 主键, `data JSONB` |
| `documents` | RAG 文档元信息 | `id`, `title`, `category`, `chunks`, `chars`, `updated_at` |
| `document_chunks` | 文档切片 + 向量 | `doc_id`（级联删除）, `chunk_index`, `content`, `embedding vector` |
| `prompt_templates` | Prompt 模板 | `id`, `name`, `content`, `builtin`, `description` |
| `approval_tasks` | ERP 审批任务快照 | `id`, `task JSONB` |
| `applications` | 审批申请（**当前未被路由使用**） | `form_type`, `form_data JSONB`, `status` |
| `approval_logs` | 审批日志（**当前未被路由使用**） | `application_id`, `approver_role`, `action` |

索引要点：

- `idx_messages_session (session_id, id)`：按会话取历史的最高频查询。
- `idx_chunks_embedding`：HNSW 余弦索引，建在表达式 `(embedding::vector(1024))` 上。
  **向量检索 SQL 必须写成完全相同的表达式**，否则不会走索引；换 embedding 模型时要同步改迁移文件与 `docRepo.ts`。

迁移脚本按文件名排序执行，`002_map_to_db.sql` 先于 `002_vector_index.sql`。首次迁移会创建演示账号 `demo / demo123`。

### 2.5 核心链路

#### A. 流式对话（主链路）

```text
POST /chat/stream
  → 参数校验（message 非空、≤4000 字）
  → 写 SSE 头 + 15s 心跳；客户端断开时 abort 模型请求
  → 同一 sessionId 串行排队（enqueue），避免并发写乱历史
  → 若用户说"清除我的画像/忘掉我"：删除画像 + 清空当前会话历史
  → ensureSession(sessionId, userId, role)
  → 组装 system prompt =
        basePrompt（promptId 命中的模板，否则角色预设）
      + profileBlock（profiles 表）
      + 能力说明
      + ragBlock（useRag 时 buildRagContext，Top 3，失败静默降级）
  → 读取最近 20 条历史，按 ~2000 token 预算从旧到新裁剪
  → judge 模式：两个候选答案并发生成 + 裁判评审，一次性推送结果
    普通模式：streamingModel.stream(...)，逐 token 推送
  → 完整生成后才写入 messages（被中断的半截回复不落库）
  → 推送 done；非阻塞触发画像抽取 collectProfile()
```

`POST /chat/easyChat` 是简化版：无会话历史、无 SSE，同样支持 Prompt、画像、RAG、judge，返回 `{content}`。

#### B. RAG 入库

```text
文本 / 文件
  → chunkText()：目标 500 字、重叠 80 字；在窗口尾部 40% 找断句符
    （换行 > 中文句末标点 > 英文标点 > 分号），找不到才硬切；单文档最多 200 片
  → embeddings.embedDocuments()（百炼单次最多 10 条，自动分批）
  → docRepo.saveDocument()：同一事务内 upsert documents + 删旧切片 + 批量插入切片
  → invalidateBm25Index()：进程内 BM25 索引失效，下次检索时重建
```

#### C. RAG 混合检索

```text
query
  ├─ 向量路：embedQuery → pgvector `<=>` 余弦距离 → HNSW 取候选 20 条
  └─ BM25 路：okapibm25（中文 bigram + 英文/数字按词）
              语料来自全量切片，进程内懒加载缓存；文档增删时失效
        ↓
RRF 融合（k=60，按分片内容 MD5 去重，只融合排名）
        ↓
LLM 重排（可选）：取前 20 条让模型打 0-10 分，zod 校验；
                 失败/解析异常退回融合顺序
        ↓
TopK（对话默认 3，检索接口默认 5）
```

开关：`HYBRID_SEARCH_ENABLED`、`RERANK_ENABLED`，默认均开启（值为 `false` 才关闭）。

#### D. Agent（模型自主决策）

- LangGraph `StateGraph`：`agent` 节点（绑定工具的模型）→ 条件边 → `tools` 节点（`ToolNode`）→ 回到 `agent`。
- 最多 8 步；最后一条消息有 `tool_calls` 才继续，否则结束。
- 6 个工具：
  - `bingSearch`：Bing Web Search，未配置 `BING_SEARCH_KEY` 时返回提示；
  - `searchKnowledgeBase`：复用 `services/rag.js` 的 `search()`；
  - `calculate`：白名单校验后计算四则运算；
  - `getCurrentDate`：按 IANA 时区返回日期；
  - `saveReport`：写 `reports/<时间戳>-<标题>.md`；
  - `sendNotification`：写结构化日志。
- `streamEvents` 把 `on_tool_start/on_tool_end/on_chat_model_stream` 转成 SSE 事件。

#### E. 工作流（开发者固定流程）

4 个模板，全部是 LangGraph 图，编译时 `interruptBefore: ['humanInLoop']`：

| type | 流程 |
|---|---|
| `weekly` | 提炼亮点 → 识别风险 → **人工审核** → 生成周报 |
| `meeting` | 提取参会人/议题 → 提取结论 → 整理行动项 → **人工审核** → 生成纪要 |
| `email` | 分析意图 → 检查问题 → **人工审核** → 润色成稿 |
| `prd` | 提取问题 → 提取功能点 → 明确边界 → **人工审核** → 生成 PRD |

- 暂停/恢复靠模块级共享的 `MemorySaver` + `thread_id`；`/resume/stream` 先 `updateState({humanFeedback})`，再以 `input=null` 继续。
- 最终节点流式输出 token；其余节点只推 `step` 事件。

#### F. ERP 审批

```text
自然语言 → detectFormType()（结构化输出：expense / leave / other）
        → parseExpense() / parseLeave()（zod 结构化输出 + warnings）
        → POST /erp/approval
        → planApproval() 决定审批链：
            报销：主管 → 财务(>1000) → 总监(>5000)
            请假：主管 → HR(>3天) → 总监(>5工作日)
        → 保存任务快照，后台顺序执行 runApprovalTask()
            每步：角色 system prompt + 前序意见 → 结构化决策 → 落库
            任一驳回：后续节点 skipped，任务 rejected
        → 前端 5s 轮询 GET /erp/approval/:id
```

### 2.6 横切能力

- **错误处理**：`classifyError()` 把 body-parser、OpenAI SDK、Node 网络错误、显式 `createHttpError` 分别映射为统一状态码/错误码；5xx 在生产环境不暴露原始 message；`499` 表示客户端断开。
- **日志**：`requestLogger` 为每个请求生成/透传 `X-Trace-Id`，记录方法、路径、状态、耗时；`logger` 开发环境彩色行日志，生产环境 JSON。
- **配置**：`src/config/index.js` 集中读取。注意 `config.ai.deepseekKey` 实际读的是 `OPENAI_API_KEY`（不是 `DEEPSEEK_API_KEY`）；Embedding 使用独立的 `EMBED_API_KEY / EMBED_BASE_URL / EMBED_MODEL`。
- **画像**：`services/profile.js` 在每轮回复后异步抽取（12 字以下跳过、同用户 30s 节流、同一用户不并发），用 JSON 抽取 + 合并去重 + outdated 淘汰；清除意图用保守规则识别（动作词 + 对象词，排除"怎么删除"这类疑问句）。
- **Prompt**：数据库存储，3 个内置模板（程序员 / 产品经理 / 极速回答）首次访问自动补齐，内置模板禁止删除；自定义模板按创建时间倒序。
- **缓存**：`services/cache.js` 是 MD5(system+message) 精确缓存，`/health` 有统计，但**对话链路尚未接入**。

---

## 3. 前端架构

### 3.1 结构

```text
frontEnd/src/
├─ main.ts                 # global.css → createApp → Pinia → Router → mount
├─ App.vue                 # 左侧菜单（路由 meta.title 自动生成）+ 顶栏 + RouterView
├─ router/index.ts         # 6 个页面，全部懒加载；/ 重定向 /chat
├─ request/index.js        # axios 实例，baseURL 可配，默认 10s 超时
├─ stores/
│  ├─ app.js               # Pinia：主题（localStorage）+ toast
│  ├─ chat.js              # 对话 API：easyChat / streamChat / Prompt CRUD
│  ├─ rag.js               # 知识库 API
│  ├─ agent.ts             # Agent API（fetch + SSE）
│  ├─ workflow.ts          # 工作流 API（fetch + SSE）
│  ├─ erp.ts               # ERP API
│  └─ counter.ts           # 脚手架残留
├─ utils/sse.ts            # parseSseBlock / readSse
├─ components/
│  ├─ chat/{MessageBubble,PromptManager}.vue
│  └─ agent/ToolIcon.vue
├─ views/
│  ├─ chat/index.vue       # 已实现（891 行）
│  ├─ knowledge/index.vue  # 已实现（922 行）
│  ├─ agent/index.vue      # 已实现（1307 行）
│  ├─ workflow/index.vue   # 已实现（894 行）
│  ├─ erp/index.vue        # 已实现（957 行）
│  ├─ monitor/index.vue    # 占位（4 行）
│  └─ HomeView/AboutView   # 脚手架残留，未挂路由
└─ styles/global.css       # 设计令牌 CSS 变量 + 深色主题 + 公共类
```

> `stores/*.js|ts` 中只有 `app.js` 是真正的 Pinia store，其余都是**普通 API 模块**。

### 3.2 路由与页面状态

| 路径 | 页面 | 状态 | 主要功能 |
|---|---|---|---|
| `/chat` | 对话 | 已实现 | 简单/流式双模式、Prompt 选择与管理、judge 高质量模式、RAG 开关、停止生成、会话/用户 ID 持久化、自动滚底 |
| `/knowledge` | 知识库 | 已实现 | 文本/文件入库、切片参数、文档列表与详情、相似度检索、统计、清空 |
| `/agent` | 智能体 | 已实现 | 左会话列表、工具条、步骤时间线、流式回答、localStorage 持久化 |
| `/workflow` | 工作流 | 已实现 | 模板列表、动态输入表单、步骤条、流式结果、人工审核后恢复 |
| `/erp` | ERP | 已实现 | 左侧对话发起申请（自动识别报销/请假）、右侧审批步骤条、5s 轮询 |
| `/monitor` | 监控 | 占位 | 只有标题 |

顶栏的通知、设置、个人中心均为占位按钮；无登录页，`userId` 由前端生成并保存在 localStorage，后端不校验身份。

### 3.3 请求与 SSE

- 普通请求：`@/request`（axios，`baseURL` 默认 `http://localhost:3000`，可用 `VITE_API_BASE_URL` 覆盖）。
  支持位置参数或配置对象，配置对象里的 `body` 是 `data` 的别名。
- 流式请求：axios 读不到增量响应，统一用 `fetch` + `utils/sse.ts` 手动解析 `\n\n` 分隔的事件块。
- 超时约定：AI 一次性接口 60s，文档入库/上传 120s，其余 10~30s。

### 3.4 前端持久化键

| localStorage key | 用途 |
|---|---|
| `theme` | 浅色/深色主题 |
| `workmind_chat_mode` | `simple` / `stream` |
| `workmind_chat_session_id` | 当前会话 ID（后端历史按此关联） |
| `workmind_user_id` | 用户 ID（画像按此跨会话累积） |
| `workmind_chat_prompt_id` | 当前选中的 Prompt |
| `workmind_chat_judge` / `workmind_chat_rag` | 高质量模式 / RAG 开关 |

---

## 4. 运行与部署

### 4.1 本地启动

```bash
# 1. 启动依赖（PostgreSQL + pgvector、Redis）
docker compose -f docker-compose.dev.yml up -d

# 2. 后端（backEnd/）
npm install
npm run db:migrate     # 建表 + HNSW 索引 + 演示账号
npm run dev            # tsx watch src/index.js → http://localhost:3000
npm run typecheck
npm test               # vitest：BM25 / RRF 单测

# 3. 前端（frontEnd/）
npm install
npm run dev            # http://localhost:5173
npm run type-check
npm run build
```

> 本机若 `node`/`npm` 报 fnm 环境错误，先执行 `eval "$(fnm env --use-on-cd)"`。

### 4.2 关键环境变量（`backEnd/.env`）

| 变量 | 说明 |
|---|---|
| `OPENAI_API_KEY` | 实际被当作 DeepSeek Chat 的 key 使用 |
| `DEEPSEEK_API_KEY` | 目前代码未直接读取（保留） |
| `EMBED_API_KEY` / `EMBED_BASE_URL` / `EMBED_MODEL` | 百炼 Embedding |
| `PORT` | 默认 3000 |
| `DATABASE_URL` | 默认 `postgres://workmind:workmind_dev@localhost:5434/workmind` |
| `REDIS_URL` | 默认 `redis://localhost:6380` |
| `ALLOWED_ORIGINS` | CORS 白名单，逗号分隔 |
| `PRIMARY_MODEL` | 对话模型名 |
| `HYBRID_SEARCH_ENABLED` / `RERANK_ENABLED` | RAG 开关，默认开启 |
| `BING_SEARCH_KEY` | Agent 联网搜索，可选 |
| `JWT_SECRET` / `JWT_EXPIRES_IN` | 已预留，当前无鉴权路由 |

`.env` 已 gitignore；`.env.example` 可安全提交。

### 4.3 容器化

- `docker-compose.dev.yml`：只跑 PostgreSQL（5434）+ Redis（6380），应用在宿主机跑。
- `docker-compose.yml`：生产形态，`server`（3000）+ `frontend`（8080，nginx 反代 `/api`）。
- 注意：`backEnd/Dockerfile` 仍用 `node src/index.js` 且 `--omit=dev`（不装 `tsx`），但入口已依赖 `tsx` 运行 TS，**该镜像目前无法正常启动**，需要改成 `tsx` 运行并复制 `tsconfig.json`/`db` 目录。

---

## 5. 现状与技术债（按重要性）

1. **README 滞后**：仍称"唯一功能是简易对话"，但对话流式、知识库、Agent、工作流、ERP 均已实现；`views/prompt` 已不存在，Prompt 管理改为对话页弹窗。
2. **鉴权缺失**：`users` 表、JWT/bcrypt 依赖、`JWT_SECRET` 都已存在，但没有登录/注册路由，也没有任何鉴权中间件；`userId` 完全由客户端传入，画像与会话可被任意伪造。`seedDemoUser()` 只为演示建号。
3. **缓存未接线且有配置 bug**：`services/cache.js` 读取 `config.cache.ttl`，但 `config` 中**没有 `cache` 字段**；一旦调用 `cache.get()` 会抛 `TypeError`。目前只有 `/health` 调用不依赖 TTL 的 `getStats()`，对话链路未接入缓存。
4. **Redis 未进入运行时**：`ioredis` 与 `REDIS_URL` 仅被 `check-infra.ts` 使用；会话历史、会话队列（`sessionQueues`）都在进程内存，多实例部署会不一致。
5. **BM25 索引是进程内单例**：所有切片常驻内存，文档写入/删除后只让**当前进程**的索引失效；多实例下其他实例会读到旧语料。
6. **工作流状态在内存**：`MemorySaver` 重启即丢，暂停中的 `threadId` 无法恢复；`/resume/stream` 会因找不到 checkpoint 失败。
7. **ERP 审批是进程内后台任务**：`startApproval()` 不 await 审批链，服务重启后任务会永远停在 `running`；没有断点恢复；`applications` / `approval_logs` 表与 `applicationRepo` 已建但未使用，实际任务全部存在 `approval_tasks` 的 JSONB 里。
8. **死代码/预留代码**：`services/chat/memory.js` 未被任何路由引用；`applicationRepo.ts` 未被引用；`config.validateConfig()` 未被调用；`stores/counter.ts`、`HomeView/AboutView/HelloWorld` 等脚手架残留。
9. **调试输出**：`routes/chat.js` 的 `/stream` 仍有 `console.log('stream request', ...)`。
10. **模型/向量维度是硬约束**：HNSW 表达式索引、SQL 强制转换、`config.rag.embedDim` 三处都写死 1024；换 embedding 模型需同时改迁移脚本与 `docRepo.ts`，否则索引失效或查询报错。

---

## 6. 扩展指引

### 加一个前端页面

1. `frontEnd/src/views/<name>/index.vue`（`<script setup lang="ts">` + scoped style）。
2. `frontEnd/src/router/index.ts` 加一条带 `meta: { title: '中文名' }` 的路由。
3. 侧栏菜单由 `App.vue` 读取路由表自动生成，无需改菜单。
4. 样式只用 `styles/global.css` 里的 CSS 变量，不写死颜色/间距。

### 加一个后端接口

1. `backEnd/src/routes/<name>.js` 新建 Router；业务逻辑放 `services/`，SQL 放 `repositories/`。
2. 在 `src/index.js` 用 `app.use('/<name>', router)` 注册。
3. 参数错误用 `throw createHttpError(400, 'CODE', '中文文案')`，交给全局错误中间件。
4. 需要流式就按现有 SSE 模板：校验 → 写头 → `flushHeaders()` → 心跳 → `send(event,data)` → `finally` 清理。

### 导入知识库文档

- 前端「知识库」页直接文本粘贴或上传 `.md/.txt`；或调用 `POST /embeddings/text`、`POST /embeddings/upload`。
- 切片参数默认 `chunkSize=500`、`overlap=80`；调参可先用 `POST /embeddings/chunks` 预览，或用 `npm run compare:chunk -- <file>` 对比三种切片策略。
- 入库后 BM25 索引自动失效；向量检索实时读库，无需额外操作。

### 换模型 / 换 embedding

- 对话模型：改 `.env` 的 `PRIMARY_MODEL`；`services/model.ts` 中 baseURL 固定为 DeepSeek，换供应商需改这里。
- Embedding：改 `EMBED_*`；若维度不是 1024，必须同步修改 `002_vector_index.sql` 的 `vector(1024)`、`docRepo.ts` 的 `::vector(1024)`、`config.rag.embedDim`，并重建索引。