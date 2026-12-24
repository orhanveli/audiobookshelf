#!/usr/bin/env bash
# Smoke test of the Docker image. Needs only bash, curl and Docker: the API checks run in the container, with the image's own Bun.
# Usage: docker-smoke.sh <image> [linux/amd64|linux/arm64]   Exit 0 when all checks pass.
set -euo pipefail

[ $# -ge 1 ] || { echo "usage: $0 <image> [linux/amd64|linux/arm64]" >&2; exit 2; }
image=$1
platform=${2:+--platform=$2} # used unquoted: no argument when empty
root=$(cd "$(dirname "$0")/.." && pwd)
media=$root/contract/fixtures/media
version=$(sed -n 's/^ *"version": "\(.*\)".*/\1/p' "$root/server/package.json")
[ -n "$version" ] || { echo "$0: no version in server/package.json" >&2; exit 2; }

name=abs-p5-smoke-$$-$RANDOM
passed=
cleanup() {
  if [ -z "$passed" ]; then
    echo "docker-smoke: FAILED, last log lines:" >&2
    docker logs --tail 40 "$name" >&2 2>&1 || true
  fi
  docker rm -f "$name" >/dev/null 2>&1 || true
  # Named volumes, not bind mounts: a CI user cannot delete files that the container's root wrote.
  docker volume rm "$name-config" "$name-metadata" "$name-media" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

ok() { echo "ok   $*"; }
fail() { echo "FAIL $*" >&2; exit 1; }

echo "== image content"
# shellcheck disable=SC2086
found=$(docker run --rm $platform --name "$name" --entrypoint sh "$image" -c '
  find /app -name node_modules -prune -o \( -name legacy -o -name "*.test.*" -o -name ".env*" -o -name .git \) -print
  find /app -name "*.test.ts" -o -name ".env" -o -name .git
  find /app \( -name typescript -o -name "typescript@*" -o -name vite -o -name "vite@*" -o -name drizzle-kit -o -name "drizzle-kit@*" \) -path "*node_modules*"
  find /config /metadata /app/config /app/metadata 2>/dev/null
  test -f /app/server/src/index.ts || echo "missing /app/server/src/index.ts"
  test -f /app/client/dist/index.html || echo "missing /app/client/dist/index.html"
')
[ -z "$found" ] || fail "the image must not contain (or lacks): $found"
ok "no legacy, tests, secrets, user data or dev dependencies"

# shellcheck disable=SC2086
docker create $platform --name "$name" -p 127.0.0.1::80 \
  -v "$name-config:/config" -v "$name-metadata:/metadata" -v "$name-media:/media" "$image" >/dev/null
docker cp "$media/." "$name:/media" >/dev/null

start() {
  docker start "$name" >/dev/null
  local port i
  port=$(docker port "$name" 80/tcp | head -n1) # a new random port at every start
  url=http://127.0.0.1:${port##*:}/audiobookshelf
  for ((i = 0; i < 240; i++)); do
    curl -fsS -m 5 "$url/healthcheck" >/dev/null 2>&1 && return
    [ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || fail "the container stopped during start"
    sleep 0.5
  done
  fail "no answer on $url/healthcheck"
}

stop() {
  local begin=$SECONDS code
  docker stop "$name" >/dev/null
  code=$(docker inspect -f '{{.State.ExitCode}}' "$name")
  [ "$code" = 0 ] || fail "docker stop: exit code $code"
  [ $((SECONDS - begin)) -lt 10 ] || fail "docker stop took $((SECONDS - begin)) s"
  ok "docker stop: exit code 0 in $((SECONDS - begin)) s"
}

checks() {
  docker exec -i -e PHASE="$1" -e EXPECTED_VERSION="$version" "$name" bun run - <<'JS'
const origin = 'http://127.0.0.1:80'
const base = `${origin}/audiobookshelf`
const credentials = { username: 'root', password: 'smoke-only-password' }
const TITLE = 'Öğretmen Duyşen'
let token = ''

function check(condition: unknown, what: string, detail?: unknown): asserts condition {
  if (!condition) {
    console.error(`FAIL ${what}`, detail ?? '')
    process.exit(1)
  }
  console.log(`ok   ${what}`)
}

const request = (path: string, init: RequestInit = {}) =>
  fetch(base + path, { ...init, headers: { ...(token && { authorization: `Bearer ${token}` }), ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers } })

async function json(path: string, method = 'GET', body?: unknown): Promise<any> {
  const res = await request(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  if (!res.ok) check(false, `${method} ${path}`, `${res.status} ${text.slice(0, 300)}`)
  try {
    return JSON.parse(text)
  } catch {
    return text // `OK`
  }
}

async function login() {
  const { user } = await json('/login', 'POST', credentials)
  token = user.accessToken
  check(token, 'login')
}

async function scannedItems(libraryId: string): Promise<any[]> {
  let results: any[] = []
  let finished = false
  for (const end = Date.now() + 60_000; Date.now() < end; await Bun.sleep(250)) {
    results = (await json(`/api/libraries/${libraryId}/items`)).results
    const { tasks } = await json('/api/tasks')
    finished = results.length >= 3 && tasks.every((task: any) => task.isFinished)
    if (finished) break
  }
  check(finished && results.length === 3, 'the scan finishes with 3 books', { finished, items: results.length })
  return results
}

async function first() {
  const status = await json('/status')
  const version = process.env.EXPECTED_VERSION
  check(status.serverVersion === version && status.isInit === false, `/status: version ${version}, not initialised`, status)
  await json('/init', 'POST', { newRoot: credentials })
  check((await json('/status')).isInit === true, '/init creates the root user')
  await login()

  const page = await request('/', { headers: { accept: 'text/html' } })
  const html = await page.text()
  const script = html.match(/\/audiobookshelf(\/assets\/[^"]+\.js)"/)?.[1]
  check(page.status === 200 && script, 'the client is served', html.slice(0, 300))
  const js = await request(script)
  check(js.status === 200 && js.headers.get('content-type')?.includes('javascript'), 'its first script is JavaScript', js.headers.get('content-type'))
  const unknown = await request('/api/nope', { headers: { accept: 'text/html' } })
  check(unknown.status === 404, 'an unknown API path is 404', unknown.status)

  const library = await json('/api/libraries', 'POST', { name: 'Books', mediaType: 'book', folders: [{ fullPath: '/media/books' }] })
  await json(`/api/libraries/${library.id}/scan`, 'POST')
  const items = await scannedItems(library.id)
  const book = items.find((item: any) => item.relPath.endsWith('Book Solo'))
  check(book?.media.duration > 0, 'ffprobe gives a duration', book)

  const cover = await request(`/api/items/${book.id}/cover?width=100&format=webp`)
  const bytes = Buffer.from(await cover.arrayBuffer())
  check(cover.status === 200 && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP', 'ffmpeg resizes a cover to webp', cover.status)

  await json(`/api/items/${book.id}/media`, 'PATCH', { metadata: { title: TITLE } })
  const search = await json(`/api/libraries/${library.id}/search?q=ogretmen`)
  check(search.book.length === 1 && search.book[0].libraryItem.id === book.id, 'a search without accents finds the accented title (nusqlite3)', search)

  // Engine.IO 4 by hand (the image has no client): 0 open, 40 connect, 42 event, 2/3 ping/pong.
  const init = await new Promise<any>((resolve) => {
    const socket = new WebSocket(`${base.replace('http', 'ws')}/socket.io/?EIO=4&transport=websocket`)
    setTimeout(() => resolve('no init within 15 s'), 15_000)
    socket.onerror = () => resolve('connection error')
    socket.onmessage = ({ data }) => {
      const message = String(data)
      if (message.startsWith('0')) socket.send('40')
      else if (message.startsWith('40')) socket.send(`42${JSON.stringify(['auth', token])}`)
      else if (message === '2') socket.send('3')
      else if (message.startsWith('42["init"')) resolve(JSON.parse(message.slice(2))[1])
    }
  })
  check(init?.username === credentials.username, 'the WebSocket answers init', init)
}

async function second() {
  check((await json('/status')).isInit === true, 'the user is still there')
  await login()
  const { libraries } = await json('/api/libraries')
  check(libraries.length === 1 && libraries[0].name === 'Books', 'the library is still there', libraries)
  const { results } = await json(`/api/libraries/${libraries[0].id}/items`)
  check(results.length === 3 && results.some((item: any) => item.media.metadata.title === TITLE), 'the items are still there', results.length)
}

await (process.env.PHASE === 'first' ? first() : second())
process.exit(0)
JS
}

echo "== first start"
start
checks first
stop
echo "== second start on the same volumes"
start
checks second
stop

passed=1
echo "docker-smoke: all checks passed"
