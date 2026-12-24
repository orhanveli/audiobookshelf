/** `rollback.ts` compares the reads of both servers on data the fixture does not have: what may differ there, and nothing more. */
import { compareResponses, diffParsed } from './compare'
import type { Captured, ContractCase, Diff } from './types'

const jsonBody = (r: Captured): any => {
  try {
    return JSON.parse(new TextDecoder().decode(r.body))
  } catch {
    return undefined
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Every array in one fixed order. */
const sorted = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sorted).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sorted(x)])) : v

const folders = (v: any): unknown => ({ ...v, libraries: v?.libraries?.map((l: any) => ({ ...l, folders: sorted(l.folders) })) })
/** Without the books of the shelf that is random on both servers. */
const withoutDiscover = (shelves: any): unknown => Array.isArray(shelves) && shelves.map((s) => (s.id === 'discover' ? { ...s, entities: s.entities.length } : s))
const query = (c: ContractCase) => new URLSearchParams(c.path.split('?')[1])
const at = (row: any, keys: string) => keys.split('.').reduce((v, k) => v?.[k], row)

const rowsOf = (body: any): any[] => body?.results ?? body?.sessions ?? body?.authors ?? []
/** The answer does not show what these sort by (or they are no sort at all), so any order of the same rows passes. */
const UNSEEN_SORTS = ['progress', 'random', 'nope', 'bogus']
/** Do both lists show the same sort values in the same places? */
function sameSortValues(x: any, y: any, sort: string): boolean {
  const values = (body: any) => rowsOf(body).map((row) => at(row, sort))
  return UNSEEN_SORTS.includes(sort) || (same(values(x), values(y)) && !(rowsOf(x).length > 1 && values(x).every((v) => v === undefined)))
}

/** The names of a book's authors in one order: legacy's search has none (libraries.md). */
const authorsSorted = (v: unknown) => sorted(JSON.parse(JSON.stringify(v), (k, x) => (/^authorName(LF)?$/.test(k) && typeof x === 'string' ? x.split(', ') : x)))
const withParams = (path: string, params: Record<string, string>) => {
  const [p, q] = path.split('?')
  const all = new URLSearchParams(q)
  for (const [k, v] of Object.entries(params)) all.set(k, v)
  return `${p}?${all}`
}
/** Is every one of these rows in that list? */
const within = (rows: any[], list: any[]) => {
  const all = new Set(list.map((r) => JSON.stringify(authorsSorted(r))))
  return rows.every((r) => all.has(JSON.stringify(authorsSorted(r))))
}

export interface Context {
  /** When the comparison began. */
  since: number
  /** Every id in the database before it. */
  ids: Set<string>
  /** Another request of the case's actor to one of the servers: its JSON, `undefined` for an error. */
  ask(server: 'legacy' | 'next', path: string): Promise<any>
}

/** Name, checksum and size of each entry of a zip, from its central directory (no zip64: the fixture is small). */
export function zipEntries(zip: Uint8Array): string[] {
  const b = Buffer.from(zip)
  const end = b.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  if (end < 0) return ['not a zip']
  const entries: string[] = []
  for (let i = 0, at = b.readUInt32LE(end + 16); i < b.readUInt16LE(end + 10); i++) {
    const nameLength = b.readUInt16LE(at + 28)
    entries.push([b.toString('utf8', at + 46, at + 46 + nameLength), b.readUInt32LE(at + 16), b.readUInt32LE(at + 24)].join(' '))
    at += 46 + nameLength + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32)
  }
  return entries.sort()
}

/** Format and dimensions of an image, `jpeg 400x600`; `undefined` for bytes that are no JPEG, PNG or WebP. */
export function imageSize(bytes: Uint8Array): string | undefined {
  const b = Buffer.from(bytes)
  const text = (from: number, to: number) => b.toString('latin1', from, to)
  // A read past the end gives NaN, which is no size.
  const be16 = (i: number) => b[i]! * 256 + b[i + 1]!
  const le16 = (i: number) => b[i + 1]! * 256 + b[i]!
  const size = (format: string, width: number, height: number) => (width > 0 && height > 0 ? `${format} ${width}x${height}` : undefined)

  if (text(1, 4) === 'PNG') return size('png', be16(16) * 65536 + be16(18), be16(20) * 65536 + be16(22))
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') {
    const kind = text(12, 16)
    if (kind === 'VP8 ') return size('webp', le16(26) & 0x3fff, le16(28) & 0x3fff)
    if (kind === 'VP8L') return size('webp', (le16(21) & 0x3fff) + 1, (((le16(23) * 65536 + le16(21)) >>> 14) & 0x3fff) + 1)
    if (kind === 'VP8X') return size('webp', le16(24) + b[26]! * 65536 + 1, le16(27) + b[29]! * 65536 + 1)
  }
  if (be16(0) !== 0xffd8) return undefined
  // Segments of a JPEG up to the frame header (SOF0 to SOF15 without DHT, JPG and DAC), which has the dimensions.
  for (let i = 2; b[i] === 0xff; i += 2 + be16(i + 2)) {
    const marker = b[i + 1]!
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return size('jpeg', be16(i + 7), be16(i + 5))
  }
}

const UUID = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g

/** What a `setup` writes gets a random id and the time of its request on each server: ids the database did not have, and times after `since`. */
function madeBySetup(r: Captured, { ids, since }: Context): Captured {
  if (jsonBody(r) === undefined) return r
  const text = new TextDecoder().decode(r.body).replace(UUID, (id) => (ids.has(id) ? id : '<ID>')).replace(/\b\d{13}\b/g, (t) => (Number(t) >= since ? '1' : t))
  return { ...r, body: new TextEncoder().encode(text) }
}

/** The time in the name of a downloaded zip, and the folder of a server's copy where the harness does not recognise it. */
const perServer = (r: Captured): Captured => {
  const headers = { ...r.headers }
  if (headers['content-disposition']) headers['content-disposition'] = headers['content-disposition'].replace(/LibraryItems-\d+/, 'LibraryItems-<TIME>')
  if (headers['x-accel-redirect']) headers['x-accel-redirect'] = headers['x-accel-redirect'].replace(/\/db\d+-(legacy|next)-\d+\//, '/<COPY>/')
  return { ...r, headers }
}

/** Each is recorded in `server/porting/*.md`, or is not a server's at all. `is` gets the bodies when statuses and headers agree. */
const KNOWN: { reason: string; is: (c: ContractCase, a: Captured, b: Captured, ask: Context['ask']) => boolean | Promise<boolean> }[] = [
  { reason: 'image bytes: the two images have different ffmpeg versions', is: (_, a, b) => (a.headers['content-type'] ?? '').startsWith('image/') && imageSize(a.body) !== undefined && imageSize(a.body) === imageSize(b.body) },
  { reason: 'initial_padding and seek_preroll: the two images have different ffprobe versions', is: (c, a, b) => {
    const rest = (r: Captured) => ({ ...jsonBody(r), streams: jsonBody(r)?.streams?.map(({ initial_padding: _padding, seek_preroll: _preroll, ...stream }: any) => stream) })
    return /\/ffprobe\//.test(c.path) && !!jsonBody(a)?.streams && same(rest(a), rest(b))
  } },
  { reason: 'the order of the files in a zip (foundation.md)', is: (_, a, b) => a.headers['content-type'] === 'application/zip' && same(zipEntries(a.body), zipEntries(b.body)) },
  { reason: 'legacy lists the titles of items the user may not open (libraries.md, P2-R21)', is: async (c, a, b, ask) => {
    const [x, y] = [jsonBody(a), jsonBody(b)]
    const lists = [['largestItems', 'size'], ['longestItems', 'duration']] as const
    const rest = (v: any) => sorted({ ...v, largestItems: 0, longestItems: 0 })
    if (!/\/stats$/.test(c.path) || c.as === 'root' || !same(rest(x), rest(y))) return false
    for (const [name, by] of lists) {
      const [l, n]: [any[], any[]] = [x[name] ?? [], y[name] ?? []]
      const inBoth = (i: any, other: any[]) => other.some((o) => same(o, i))
      // A list holds 10 at most: without the hidden ones, the next ones move up.
      if (!n.every((i) => inBoth(i, l) || (l.length === 10 && i[by] <= l.at(-1)[by]))) return false
      // A missing one is hidden from this user, or lost its place to one of the same size.
      for (const i of l) if (!inBoth(i, n) && !(n.length === 10 && i[by] === n.at(-1)[by]) && (await ask('legacy', `/api/items/${i.id}`)) !== undefined) return false
    }
    return true
  } },
  { reason: 'the order of the folders of a library (libraries.md)', is: (_, a, b) => !!jsonBody(a)?.libraries && same(folders(jsonBody(a)), folders(jsonBody(b))) },
  { reason: 'the size and version of a backup each server has made itself', is: (c, a, b) => {
    const noSize = (v: any) => v?.backups?.map((x: any) => ({ ...x, fileSize: 0, serverVersion: 0 }))
    return c.path.startsWith('/api/backups/') && !!c.setup && !!jsonBody(a)?.backups && same(noSize(jsonBody(a)), noSize(jsonBody(b)))
  } },
  { reason: 'the random "discover" shelf (libraries.md)', is: (c, a, b) => /\/personalized/.test(c.path) && same(withoutDiscover(jsonBody(a)), withoutDiscover(jsonBody(b))) },
  { reason: 'the order of the authors of a book in a search (libraries.md)', is: (c, a, b) => {
    return /\/search$/.test(c.path.split('?')[0]!) && jsonBody(a) !== undefined && jsonBody(b) !== undefined && same(authorsSorted(jsonBody(a)), authorsSorted(jsonBody(b)))
  } },
  // The suite compares the order exactly, on the fixture. Here a sorted list must still show the same sort values in the same places.
  { reason: 'the order of rows that compare equal (libraries.md)', is: (c, a, b) => {
    const [x, y, sort] = [jsonBody(a), jsonBody(b), query(c).get('sort')]
    return x !== undefined && same(sorted(x), sorted(y)) && (!sort || sameSortValues(x, y, sort))
  } },
  { reason: 'a page cut from rows without an order (libraries.md)', is: async (c, a, b, ask) => {
    const [x, y, q] = [jsonBody(a), jsonBody(b), query(c)]
    const counts = (v: any) => Object.entries(v ?? {}).map(([k, rows]) => [k, Array.isArray(rows) && rows.length])
    const whole = (path: string) => Promise.all([ask('legacy', path), ask('next', path)])
    if (/\/search$/.test(c.path.split('?')[0]!)) {
      if (!q.has('limit') || !same(counts(x), counts(y))) return false
      const [l, n] = await whole(withParams(c.path, { limit: '1000' }))
      return !!l && !!n && Object.keys(x).every((k) => within(x[k], n[k]) && within(y[k], l[k]))
    }
    if (!q.has('page') || q.has('sort') || !x?.results || !same({ ...x, results: x.results.length }, { ...y, results: y?.results?.length })) return false
    const [l, n] = await whole(withParams(c.path, { limit: '1000', page: '0' }))
    return within(x.results, n?.results ?? []) && within(y.results, l?.results ?? [])
  } }
]

/** The difference between two answers: `[]`, the reason why it is known, or what differs. */
export async function compareKnown(a: Captured, b: Captured, c: ContractCase, context: Context): Promise<{ diffs: Diff[]; reason?: string }> {
  ;[a, b] = [perServer(a), perServer(b)]
  if (c.setup) [a, b] = [madeBySetup(a, context), madeBySetup(b, context)]
  const diffs = compareResponses(a, b, c)
  if (!diffs.length) return { diffs }
  // Every header but the length; of the etag only whether there is one.
  const headersOnly = (r: Captured): Captured => {
    const { 'content-length': _length, ...headers } = r.headers
    return { ...r, headers, body: new Uint8Array() }
  }
  const others = compareResponses(headersOnly(a), headersOnly(b), c)
  if (others.length) {
    const noState = (r: Captured) => r.headers.location?.replace(/([?&]state=)[^&]+/, '$1')
    const random = c.path.startsWith('/auth/openid') && others.every((d) => d.path === 'location') && noState(a) === noState(b)
    return random ? { diffs: [], reason: 'a random state in the address of the OpenID provider' } : { diffs }
  }
  for (const k of KNOWN) if (await k.is(c, a, b, context.ask)) return { diffs: [], reason: k.reason }
  const first = jsonBody(a) && jsonBody(b) ? diffParsed(jsonBody(a), jsonBody(b), []) : null
  return { diffs: first ? [{ kind: 'body', ...first }] : diffs }
}
