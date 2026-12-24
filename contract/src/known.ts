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

/** The values a list was sorted by, in the order it came. `undefined` where the answer does not show them. */
const sortValues = (body: any, sort: string): unknown[] => (body?.results ?? []).map((row: any) => at(row, sort))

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

const UUID = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g

/** What a `setup` writes gets a random id and the time of its request on each server: ids the other answer does not have, and times after `since`. */
function madeBySetup(r: Captured, other: Captured, since: number): Captured {
  if (jsonBody(r) === undefined) return r
  const theirs = new Set(new TextDecoder().decode(other.body).match(UUID))
  const text = new TextDecoder().decode(r.body).replace(UUID, (id) => (theirs.has(id) ? id : '<ID>')).replace(/\b\d{13}\b/g, (t) => (Number(t) >= since ? '1' : t))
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
const KNOWN: { reason: string; is: (c: ContractCase, a: Captured, b: Captured) => boolean }[] = [
  { reason: 'image bytes: the two images have different ffmpeg versions', is: (_, a, b) => (a.headers['content-type'] ?? '').startsWith('image/') && a.body.length > 0 && b.body.length > 0 },
  { reason: 'the order of the files in a zip (foundation.md)', is: (_, a, b) => a.headers['content-type'] === 'application/zip' && same(zipEntries(a.body), zipEntries(b.body)) },
  { reason: 'legacy lists the titles of items the user may not open (libraries.md, P2-R21)', is: (c, a, b) => {
    const [x, y] = [jsonBody(a), jsonBody(b)]
    const lists = [['largestItems', 'size'], ['longestItems', 'duration']] as const
    const rest = (v: any) => sorted({ ...v, largestItems: 0, longestItems: 0 })
    // A list holds 10 at most: without the hidden ones, the next ones move up.
    const allowed = ([name, by]: (typeof lists)[number]) => (y?.[name] ?? []).every((i: any) => x[name].some((l: any) => same(l, i)) || (x[name].length === 10 && i[by] <= x[name].at(-1)[by]))
    return /\/stats$/.test(c.path) && c.as !== 'root' && same(rest(x), rest(y)) && lists.every(allowed)
  } },
  { reason: 'the order of the folders of a library (libraries.md)', is: (_, a, b) => !!jsonBody(a)?.libraries && same(folders(jsonBody(a)), folders(jsonBody(b))) },
  { reason: 'the size and version of a backup each server has made itself', is: (c, a, b) => {
    const noSize = (v: any) => v?.backups?.map((x: any) => ({ ...x, fileSize: 0, serverVersion: 0 }))
    return c.path.startsWith('/api/backups/') && !!c.setup && !!jsonBody(a)?.backups && same(noSize(jsonBody(a)), noSize(jsonBody(b)))
  } },
  { reason: 'the random "discover" shelf (libraries.md)', is: (c, a, b) => /\/personalized/.test(c.path) && same(sorted(withoutDiscover(jsonBody(a))), sorted(withoutDiscover(jsonBody(b)))) },
  { reason: 'the order of the authors of a book in a search (libraries.md)', is: (c, a, b) => {
    const text = (r: Captured) => sorted(JSON.parse(new TextDecoder().decode(r.body), (k, v) => (/^authorName(LF)?$/.test(k) && typeof v === 'string' ? v.split(', ') : v)))
    return /\/search$/.test(c.path.split('?')[0]!) && jsonBody(a) !== undefined && jsonBody(b) !== undefined && same(text(a), text(b))
  } },
  // The suite compares the order exactly, on the fixture. Here a sorted list must still show the same sort values in the same places.
  { reason: 'the order of rows that compare equal (libraries.md)', is: (c, a, b) => {
    const [x, y, sort] = [jsonBody(a), jsonBody(b), query(c).get('sort')]
    return x !== undefined && same(sorted(x), sorted(y)) && (!sort || same(sortValues(x, sort), sortValues(y, sort)))
  } },
  { reason: 'a page cut from rows without an order (libraries.md)', is: (c, a, b) => {
    const [x, y, q] = [jsonBody(a), jsonBody(b), query(c)]
    const counts = (v: any) => Object.entries(v ?? {}).map(([k, rows]) => [k, Array.isArray(rows) && rows.length])
    if (/\/search$/.test(c.path.split('?')[0]!)) return q.has('limit') && same(counts(x), counts(y))
    return q.has('page') && !q.has('sort') && x?.results?.length === y?.results?.length && same({ ...x, results: 0 }, { ...y, results: 0 })
  } }
]

/** The difference between two answers: `[]`, the reason why it is known, or what differs. `since`: when the comparison began. */
export function compareKnown(a: Captured, b: Captured, c: ContractCase, since: number): { diffs: Diff[]; reason?: string } {
  ;[a, b] = [perServer(a), perServer(b)]
  if (c.setup) [a, b] = [madeBySetup(a, b, since), madeBySetup(b, a, since)]
  const diffs = compareResponses(a, b, c)
  if (!diffs.length) return { diffs }
  // Every header but the two that follow the bytes of the body.
  const headersOnly = (r: Captured): Captured => {
    const { 'content-length': _length, etag: _etag, ...headers } = r.headers
    return { ...r, headers, body: new Uint8Array() }
  }
  const others = compareResponses(headersOnly(a), headersOnly(b), c)
  if (others.length) {
    const noState = (r: Captured) => r.headers.location?.replace(/([?&]state=)[^&]+/, '$1')
    const random = c.path.startsWith('/auth/openid') && others.every((d) => d.path === 'location') && noState(a) === noState(b)
    return random ? { diffs: [], reason: 'a random state in the address of the OpenID provider' } : { diffs }
  }
  const known = KNOWN.find((k) => k.is(c, a, b))
  if (known) return { diffs: [], reason: known.reason }
  const first = jsonBody(a) && jsonBody(b) ? diffParsed(jsonBody(a), jsonBody(b), []) : null
  return { diffs: first ? [{ kind: 'body', ...first }] : diffs }
}
