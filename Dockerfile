# Stage 1: Frontend Build
FROM node:22-alpine AS frontend-builder
WORKDIR /app
COPY package*.json ./
COPY frontend/package*.json ./frontend/
RUN npm ci -w frontend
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
COPY package*.json ./
COPY backend/package*.json ./backend/
RUN npm ci -w backend
COPY backend/ ./backend/
RUN npm run build -w backend

# Stage 3: Runtime
FROM node:22-slim AS runtime

WORKDIR /app

# Install tini for signal handling, gosu for privilege drop, chromaprint (fpcalc), and native deps support
RUN apt-get update && apt-get install -y --no-install-recommends \
    tini \
    gosu \
    libchromaprint-tools \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# Copy workspace metadata
COPY package*.json ./
COPY backend/package*.json ./backend/

# Install only production dependencies for the backend, then strip build tools
RUN npm ci -w backend --omit=dev --no-audit --no-fund \
    && npm cache clean --force \
    && apt-get purge -y python3 make g++ \
    && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

# Copy pre-built assets into sibling directory structure
COPY --from=backend-builder /app/backend/dist ./backend/dist
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

# Copy and set up the runtime entrypoint script
COPY docker-entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

VOLUME ["/app/data", "/app/staging", "/app/library"]

# Healthcheck
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://localhost:3000/api/auth/status').then(r => r.ok ? process.exit(0) : process.exit(1)).catch(() => process.exit(1))"

EXPOSE 3000
WORKDIR /app/backend
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "dist/index.js"]
