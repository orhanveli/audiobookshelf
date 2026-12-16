// Legacy encode/decode: URI-encoded base64 of the UTF-8 bytes (Buffer in legacy, TextEncoder here).

export function encode(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return encodeURIComponent(btoa(binary))
}

export function decode(text: string): string {
  // Legacy's Buffer polyfill dropped non-base64 characters and never threw; atob throws, so strip them and re-pad.
  const base64 = decodeURIComponent(text).replace(/[^A-Za-z0-9+/]/g, '')
  // A lone trailing character (length % 4 === 1) carries no full byte; Buffer ignored it, atob throws.
  const whole = base64.length % 4 === 1 ? base64.slice(0, -1) : base64
  const binary = atob(whole.padEnd(Math.ceil(whole.length / 4) * 4, '='))
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
}
