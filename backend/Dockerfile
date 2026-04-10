# ---- base image with pnpm ----
FROM node:24-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.0.0 --activate
WORKDIR /app

# ---- dev target ----
FROM base AS dev
# Native deps for argon2
RUN apk add --no-cache python3 make g++
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY shared/package.json ./shared/
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
RUN pnpm install --frozen-lockfile
COPY shared ./shared
COPY backend ./backend
WORKDIR /app/backend
RUN pnpm exec prisma generate
EXPOSE 8080
CMD ["pnpm", "dev"]
