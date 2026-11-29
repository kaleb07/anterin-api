# Image produksi Antarin API (dipakai Render, lihat render.yaml).
# Migrasi database TIDAK dijalankan di image/start — hanya job CI `migrate-production`.
ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS base
# corepack terbaru (versi bawaan Node lama bisa gagal verifikasi signature pnpm).
RUN npm install -g corepack@latest && corepack enable
WORKDIR /app

# 1) Semua dependency → `prisma generate` (postinstall) → build TypeScript.
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml prisma.config.ts ./
COPY prisma ./prisma
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN pnpm build

# 2) Dependency produksi saja (Prisma Client sudah ter-compile di dist/).
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

# 3) Runtime minimal, non-root.
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
USER node
# Render mengisi PORT sendiri; aplikasi membaca env PORT.
EXPOSE 3000
CMD ["node", "dist/main.js"]
