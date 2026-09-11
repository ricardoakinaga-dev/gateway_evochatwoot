# ==========================================
# STAGE 1: DEPS
# ==========================================
FROM node:20.17.0-bookworm-slim AS deps
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

RUN npm install -g npm@10.8.2

# Deterministic install from committed lockfile
COPY package.json package-lock.json ./
ENV NODE_ENV=development
ENV NPM_CONFIG_LOGLEVEL=warn NPM_CONFIG_PROGRESS=false NPM_CONFIG_AUDIT=false NPM_CONFIG_FUND=false
RUN npm ci
RUN [ -x "./node_modules/.bin/tsc" ] || (echo "FATAL: tsc binary not found!" && exit 1)

# ==========================================
# STAGE 2: BUILDER
# ==========================================
FROM node:20.17.0-bookworm-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build
RUN npm prune --omit=dev

# ==========================================
# STAGE 3: RUNTIME (minimal, non-root)
# ==========================================
FROM node:20.17.0-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN npm install -g npm@10.8.2 \
    && groupadd -r gateway -g 1001 \
    && useradd -r -g gateway -u 1001 gateway \
    && mkdir -p /data/media /tmp/gateway \
    && chown -R gateway:gateway /app /data/media /tmp/gateway

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force

COPY --from=builder --chown=gateway:gateway /app/dist ./dist

USER gateway
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

# SIGTERM is delivered directly (exec form, no shell wrapper)
CMD ["node", "dist/server.js"]
