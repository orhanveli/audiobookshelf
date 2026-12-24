# Audiobookshelf: Bun server and React client, for linux/amd64 and linux/arm64.
# docker build -t audiobookshelf .

# On amd64 this image already holds the "baseline" Bun, which needs no AVX2: many NAS and mini PC processors lack it.
# When you change the digest, compare the sha256 of /usr/local/bin/bun (amd64) with the `bun` in that release's bun-linux-x64-musl-baseline.zip.
ARG BUN_IMAGE=oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b
# The client is built for one base path, and the server must use the same one.
ARG ROUTER_BASE_PATH=/audiobookshelf

### Client, built on the builder's own processor (the result is the same for every platform) ###
FROM --platform=$BUILDPLATFORM ${BUN_IMAGE} AS client
ARG ROUTER_BASE_PATH
WORKDIR /app
COPY package.json bun.lock ./
COPY server/package.json server/
COPY contract/package.json contract/
COPY client/package.json client/
RUN bun install --frozen-lockfile --filter @abs/client
COPY client client
RUN bun --bun run --cwd client build

### nusqlite3 for the target processor ###
FROM --platform=$BUILDPLATFORM ${BUN_IMAGE} AS nusqlite3
ARG TARGETARCH
RUN apk add --no-cache curl
# The release publishes no checksum file: both sha256 were computed from the v1.2 assets.
RUN set -eu; \
  case "$TARGETARCH" in \
    amd64) arch=x64; sha256=6fdd092b6ba471d9bd1d5c3b01da4ca2bd84f41b03c91ccc0db6d75f1d97e52d ;; \
    arm64) arch=arm64; sha256=91e2fc92e473f07c59df9b430e6ff120e1b56cd9a6317e61ea123259669788a7 ;; \
    *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
  esac; \
  curl --fail --silent --show-error --location --retry 3 -o /tmp/nusqlite3.zip \
    "https://github.com/mikiher/nunicode-sqlite/releases/download/v1.2/libnusqlite3-linux-musl-$arch.zip"; \
  echo "$sha256  /tmp/nusqlite3.zip" | sha256sum -c -; \
  unzip /tmp/nusqlite3.zip -d /out

### Server dependencies: plain JavaScript and WebAssembly, the same for every platform ###
# A dependency with a build per processor (.node, .so) would need the target platform here: the check below then fails the build.
FROM --platform=$BUILDPLATFORM ${BUN_IMAGE} AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY server/package.json server/
COPY contract/package.json contract/
COPY client/package.json client/
# Without --omit=peer, Bun also installs optional peers such as typescript.
RUN bun install --production --omit=peer --frozen-lockfile --filter @abs/server && \
  native=$(find . -name '*.node' -o -name '*.so' -o -name '*.so.*') && \
  if [ -n "$native" ]; then echo "Built for one processor: $native" >&2; exit 1; fi

### Runtime ###
FROM ${BUN_IMAGE}
ARG ROUTER_BASE_PATH
RUN apk add --no-cache tzdata ffmpeg tini
WORKDIR /app
COPY --from=nusqlite3 /out/libnusqlite3.so /usr/local/lib/nusqlite3/libnusqlite3.so
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/server server
COPY server/src server/src
COPY --from=client /app/client/dist client/dist

ENV PORT=80 \
  NODE_ENV=production \
  CONFIG_PATH=/config \
  METADATA_PATH=/metadata \
  SOURCE=docker \
  ROUTER_BASE_PATH=${ROUTER_BASE_PATH} \
  NUSQLITE3_DIR=/usr/local/lib/nusqlite3 \
  NUSQLITE3_PATH=/usr/local/lib/nusqlite3/libnusqlite3.so \
  FFMPEG_PATH=/usr/bin/ffmpeg \
  FFPROBE_PATH=/usr/bin/ffprobe

EXPOSE 80
ENTRYPOINT ["tini", "--"]
CMD ["bun", "server/src/index.ts"]
