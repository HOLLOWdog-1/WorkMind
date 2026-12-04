FROM node:22-alpine

WORKDIR /app

# 先复制依赖清单，利用镜像层缓存
COPY package*.json ./
# 入口是 ESM 且 import 了 .ts 文件，运行依赖 tsx，因此不能 --omit=dev
RUN npm install --legacy-peer-deps

COPY . .

ENV NODE_ENV=production
EXPOSE 3000

# Alpine 自带 wget，不要用 curl
HEALTHCHECK --interval=30s --timeout=5s \
  CMD wget -qO- http://localhost:3000/health/live || exit 1

CMD ["npx", "tsx", "src/index.js"]