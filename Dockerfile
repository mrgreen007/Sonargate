# Stage 1: Frontend Build
FROM node:22-alpine AS frontend-builder
WORKDIR /app
# Copy root workspace files
COPY package*.json ./
COPY frontend/package*.json ./frontend/
# Install using workspace flag
RUN npm ci -w frontend
# Copy source and build
COPY frontend/ ./frontend/
RUN npm run build -w frontend

# Stage 2: Backend Build
FROM node:22-slim AS backend-builder
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*
# Copy root workspace files
COPY package*.json ./
COPY backend/package*.json ./backend/
# Install using workspace flag
RUN npm ci -w backend
# Copy source and build
COPY backend/ ./backend/
RUN npm run build -w backend

# Stage 3: Runtime
FROM node:22-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Copy root workspace files
COPY package*.json ./
COPY backend/package*.json ./backend/

# Install build tools, build native deps, then PURGE in one layer to minimize size
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    && npm ci -w backend --omit=dev --no-audit --no-fund \
    && npm cache clean --force \
    && apt-get purge -y python3 make g++ \
    && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

# Copy pre-built code (adjusted paths for new workspace structure)
COPY --from=backend-builder /app/backend/dist ./backend/dist
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

# Pre-create directory structure and assign to non-root 'node' user
RUN mkdir -p data staging library && chown -R node:node /app

# Healthcheck
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://localhost:3000/api/auth/status').then(r => r.ok ? process.exit(0) : process.exit(1)).catch(() => process.exit(1))"

USER node
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
WORKDIR /app/backend
CMD ["node", "dist/index.js"]
