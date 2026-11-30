# KRISH GROUP RANKING PRO — Production Node.js + React SPA Dockerfile for Google Cloud Run
FROM node:22-slim AS builder

WORKDIR /app

COPY package.json bun.lock* package-lock.json* ./
RUN npm install --no-audit --no-fund

COPY . .
RUN npm run build

FROM node:22-slim AS runner

ENV NODE_ENV=production \
    PORT=8080

# Install ffmpeg/ffprobe for real uploaded audio duration probing
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./
COPY --from=builder /app/tsconfig.json ./
COPY --from=builder /app/firebase-applet-config.json ./
COPY --from=builder /app/metadata.json ./
COPY --from=builder /app/src ./src

RUN mkdir -p /app/uploads/music/audio /app/uploads/music/covers /app/uploads/broadcast \
    && chown -R node:node /app

USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/ready').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npx", "tsx", "server.ts"]
