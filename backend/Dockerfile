# ---- base image with pnpm ----
FROM node:24-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.0.0 --activate
WORKDIR /app

# ---- deps: install all workspace deps once ----
FROM base AS deps
RUN apk add --no-cache python3 make g++
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY shared/package.json ./shared/
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
RUN pnpm install --frozen-lockfile

# ---- dev target (used by docker-compose) ----
FROM deps AS dev
COPY shared ./shared
COPY backend ./backend
WORKDIR /app/backend
RUN pnpm exec prisma generate
EXPOSE 8080
CMD ["pnpm", "dev"]

# ---- build: compile TS + generate prisma client ----
FROM deps AS build
COPY shared ./shared
COPY backend ./backend
WORKDIR /app/backend
RUN pnpm exec prisma generate
RUN pnpm build

# ---- prod: slim runtime image ----
# Carries build stage's node_modules verbatim — prisma CLI stays available for `migrate deploy`
# at boot. Acceptable size tradeoff for a single-service deploy on Render's free tier.
FROM node:24-alpine AS prod
RUN apk add --no-cache openssl tini
WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/backend/node_modules ./backend/node_modules
COPY --from=build /app/backend/dist ./backend/dist
COPY --from=build /app/backend/package.json ./backend/package.json
COPY --from=build /app/backend/prisma ./backend/prisma

WORKDIR /app/backend
EXPOSE 8080
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && node dist/server.js"]
