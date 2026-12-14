# 砚田 24 小时云端中枢：多阶段构建 dist/standalone，非 root 运行，数据挂载 /data。
#
# 刻意不写 `# syntax=docker/dockerfile:1`：本文件只用到标准指令（COPY/RUN/HEALTHCHECK 等），
# 不依赖 BuildKit 专有语法；保留该行会让构建先去 Docker Hub 拉前端镜像——在内网/镜像源受限的
# 环境（如飞牛 fnOS 默认配置）会直接 401 失败。

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && node scripts/build-standalone.mjs

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    YANFIELD_HOST=0.0.0.0 \
    YANFIELD_PORT=4780 \
    YANFIELD_DB_PATH=/data/yanfield.db
WORKDIR /app
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/dist/standalone ./dist/standalone
RUN mkdir -p /data && chown -R node:node /data
# /app 保持 root 属主：运行用户 node 不得改写 /app/dist/standalone/，
# 容器被攻破后无法把恶意代码写回应用目录（只对 /data 数据卷有写权限）。
USER node
VOLUME ["/data"]
EXPOSE 4780
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.YANFIELD_PORT||4780)+'/yanfield/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/standalone/server.mjs"]
