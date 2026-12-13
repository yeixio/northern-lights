FROM node:22-bookworm-slim AS build
# better-sqlite3 is a native module. When no prebuilt binary matches the
# platform (for example arm64 on Apple Silicon), npm compiles it from source.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/yeixio/northern-lights" \
      org.opencontainers.image.description="Self-hosted private social site with a public page" \
      org.opencontainers.image.licenses="MIT"
# MALLOC_ARENA_MAX=2: glibc otherwise keeps memory from photo work in many
# arenas; with it a batch of 20 photos peaks at ~240 MB instead of ~330 MB.
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    MALLOC_ARENA_MAX=2
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# A font, so watermarks on photos can be drawn (server/protection.ts), and
# ffmpeg, to make uploaded videos ready for the web (server/videos.ts).
RUN apt-get update \
 && apt-get install -y --no-install-recommends fonts-dejavu-core ffmpeg \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/public/site').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/server/index.js"]
