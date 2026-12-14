# syntax=docker/dockerfile:1

# ---------- Stage 1: install dependencies (China npm mirror enforced) ----------
FROM node:22-bookworm-slim AS deps
WORKDIR /app
ENV NPM_CONFIG_REGISTRY=https://registry.npmmirror.com
COPY package.json package-lock.json ./
RUN npm ci --registry=https://registry.npmmirror.com

# ---------- Stage 2: generate Prisma client & build Next.js ----------
FROM node:22-bookworm-slim AS builder
WORKDIR /app
ENV NPM_CONFIG_REGISTRY=https://registry.npmmirror.com
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# prisma generate / next build do not connect to the database, a placeholder URL is enough.
ENV DATABASE_URL="file:./storage/ciphervault.db"
RUN npx prisma generate && npm run build

# ---------- Stage 3: minimal production runtime ----------
FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV NPM_CONFIG_REGISTRY=https://registry.npmmirror.com
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
# Keep Node's heap well below the 256MB container memory limit.
ENV NODE_OPTIONS="--max-old-space-size=160"

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --registry=https://registry.npmmirror.com && npm cache clean --force

COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY --from=builder /app/next.config.ts ./next.config.ts
RUN mkdir -p /app/storage

EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start"]
