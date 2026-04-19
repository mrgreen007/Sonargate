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
ENV NODE_ENV=production
ENV PORT=3000

# Install tini for signal handling and native deps support
RUN apt-get update && apt-get install -y --no-install-recommends \
    tini \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# Copy workspace metadata
COPY package*.json ./
COPY backend/package*.json ./backend/

# Install only production dependencies for the backend
RUN npm ci -w backend --omit=dev --no-audit --no-fund \
    && npm cache clean --force \
    && apt-get purge -y python3 make g++ \
    && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

# Copy pre-built assets into sibling directory structure
COPY --from=backend-builder /app/backend/dist ./backend/dist
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

# Define volumes and set permissions
RUN mkdir -p data staging library && chown -R node:node /app
VOLUME ["/app/data", "/app/staging", "/app/library"]

# Healthcheck
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://localhost:3000/api/auth/status').then(r => r.ok ? process.exit(0) : process.exit(1)).catch(() => process.exit(1))"

USER node
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
WORKDIR /app/backend
CMD ["node", "dist/index.js"]
