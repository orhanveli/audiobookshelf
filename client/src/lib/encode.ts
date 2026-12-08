// Legacy encode/decode: URI-encoded base64 of the UTF-8 bytes (Buffer in legacy, TextEncoder here).

export function encode(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return encodeURIComponent(btoa(binary))
}

export function decode(text: string): string {
  const binary = atob(decodeURIComponent(text))
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
}
