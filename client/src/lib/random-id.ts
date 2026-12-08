// nanoid's URL-safe alphabet and default length (legacy used nanoid, which is not a dependency here).
const alphabet = 'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict'

export function randomId(len?: number | null): string {
  const size = len && !isNaN(len) ? len : 21
  const bytes = crypto.getRandomValues(new Uint8Array(size))
  let id = ''
  for (const b of bytes) id += alphabet[b & 63]
  return id
}
