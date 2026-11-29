# 项目速查（AI 入口）

**每次任务开始时：先读 `README.md`，按其中的「文件地图」只打开需要的文件，不要全量扫描。**

极简记忆锚点：

- 结构：`frontEnd/`（Vue3+Vite+TS+Pinia，端口 5173） / `backEnd/`（Express5+LangChain+DeepSeek，端口 3000）
- 唯一已打通功能：聊天页 `frontEnd/src/views/chat/index.vue` ↔ `POST /chat/easyChat`（`backEnd/src/routes/chat.js`）
- 前端请求封装：`frontEnd/src/request/index.js`（`@` 别名 → `src`）；API 模块在 `stores/chat.js`（`easyChat`，60s 超时）
- 样式：只用 `frontEnd/src/styles/global.css` 里的 CSS 变量，禁止写死颜色/间距
- 加页面：`views/<name>/index.vue` + `router/index.ts` 加带 `meta.title` 的路由（侧栏自动生成）
- 其余 6 个页面（knowledge/agent/prompt/workflow/erp/monitor）均为 4 行占位页
- 本机 `node`/`npm` 若报 fnm 环境错误：`eval "$(fnm env --use-on-cd)"`
- 铁律：不要过度思考、不要过度开发。只实现点名功能，最短路径；不主动加兜底、抽象层、额外接口；不确定先问一句
- 约定：全中文；提交 `feat: 中文`；Vue 用 `<script setup lang="ts">` + scoped style
- 不要提交 `.env` 中的真实密钥