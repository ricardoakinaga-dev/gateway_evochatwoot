# ==========================================
# STAGE 1: DEPS (Development Dependencies)
# ==========================================
FROM node:20.17.0-bookworm-slim AS deps
WORKDIR /app

# 1. Install system build tools
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# 2. Pin NPM to stable version 10.8.2
RUN npm install -g npm@10.8.2

# 3. Copy only package.json (Lockfile is missing/deleted)
COPY package.json ./

# 4. Install ALL dependencies (generate new lockfile)
# - Force development environment
# - Disable progress/audit/fund
ENV NODE_ENV=development
ENV NPM_CONFIG_LOGLEVEL=warn
ENV NPM_CONFIG_PROGRESS=false
ENV NPM_CONFIG_AUDIT=false
ENV NPM_CONFIG_FUND=false

# Auto-generate lockfile since it's missing locally
RUN npm install

# 5. Validation: Ensure typescript was installed
RUN [ -x "./node_modules/.bin/tsc" ] || (echo "FATAL: tsc binary not found!" && exit 1)

# ==========================================
# STAGE 2: BUILDER (Compilation)
# ==========================================
FROM node:20.17.0-bookworm-slim AS builder
WORKDIR /app

# Copy node_modules from deps stage
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Compile TypeScript
RUN npm run build

# ==========================================
# STAGE 3: RUNTIME (Production Image)
# ==========================================
FROM node:20.17.0-bookworm-slim AS runner
WORKDIR /app

# Set production environment
ENV NODE_ENV=production
ENV NPM_CONFIG_LOGLEVEL=warn
ENV NPM_CONFIG_PROGRESS=false

# Install fresh production dependencies
RUN npm install -g npm@10.8.2
COPY package.json ./

# Install production deps only (no lockfile needed strictly, but good practice to allow install to generate one)
RUN npm install --omit=dev --no-audit --no-fund

# Use standard 'node' user (UID 1000) for security
RUN chown -R node:node /app
USER node

# Copy built artifacts from builder
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/package.json ./

# Default Entrypoint
CMD ["node", "dist/server.js"]
