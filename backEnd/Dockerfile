FROM node:20-alpine

WORKDIR /app

# 先复制依赖清单，利用镜像层缓存
COPY package*.json ./
RUN npm install --omit=dev --legacy-peer-deps

COPY src/ ./src/

ENV NODE_ENV=production
EXPOSE 3000

# Alpine 自带 wget，不要用 curl
HEALTHCHECK --interval=30s --timeout=5s \
  CMD wget -qO- http://localhost:3000/health/live || exit 1

CMD ["node", "src/index.js"]