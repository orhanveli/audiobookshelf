# Spike image: Bun + Hono + Drizzle(bun:sqlite) + Socket.IO bun-engine on Alpine (musl).
ARG BUN_IMAGE=oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b
ARG NUSQLITE3_DIR="/usr/local/lib/nusqlite3"
ARG NUSQLITE3_PATH="${NUSQLITE3_DIR}/libnusqlite3.so"

### nusqlite3 for target arch (same source as repo Dockerfile)
FROM ${BUN_IMAGE} AS nusqlite3
ARG NUSQLITE3_DIR
ARG TARGETPLATFORM
RUN apk add --no-cache curl unzip && \
  case "$TARGETPLATFORM" in \
  "linux/amd64") curl -fL -o /tmp/library.zip "https://github.com/mikiher/nunicode-sqlite/releases/download/v1.2/libnusqlite3-linux-musl-x64.zip" ;; \
  "linux/arm64") curl -fL -o /tmp/library.zip "https://github.com/mikiher/nunicode-sqlite/releases/download/v1.2/libnusqlite3-linux-musl-arm64.zip" ;; \
  *) echo "Unsupported platform: $TARGETPLATFORM" && exit 1 ;; \
  esac && \
  unzip /tmp/library.zip -d $NUSQLITE3_DIR && rm /tmp/library.zip

### deps
FROM ${BUN_IMAGE} AS deps
WORKDIR /app
COPY package.json bun.lock ./
# --production alone still installs auto-resolved peers (typescript, @libsql/client, bun-types): ~47MB
RUN bun install --production --frozen-lockfile --omit=peer

### runtime
FROM ${BUN_IMAGE}
ARG NUSQLITE3_PATH
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json bun.lock ./
COPY src ./src
# server imports the Drizzle schema from ../drizzle
COPY drizzle/schema.ts drizzle/relations.ts ./drizzle/
COPY --from=nusqlite3 ${NUSQLITE3_PATH} ${NUSQLITE3_PATH}
ENV NUSQLITE3_PATH=${NUSQLITE3_PATH} \
  FFPROBE_PATH=/usr/bin/ffprobe \
  SPIKE_DB=/data/spike.sqlite \
  SPIKE_AUDIO=/audio/sample.mp3 \
  PORT=80
EXPOSE 80
USER bun
CMD ["bun", "src/server.ts"]
