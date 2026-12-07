/** Legacy hashes with bcryptjs at cost 8 (`$2a$`); Bun's bcrypt reads and writes the same format. */
const BCRYPT_COST = 8

/**
 * bcrypt reads at most 72 bytes. bcryptjs (legacy) silently truncates; Bun pre-hashes longer input with SHA-512, which
 * gives a different hash. Truncating to 72 UTF-8 bytes ourselves keeps migrated hashes verifiable and new hashes
 * readable by legacy after a rollback.
 * The encoder is bcryptjs's own: a valid surrogate pair is 4 bytes, an unpaired surrogate is 3 bytes of the code unit
 * itself (TextEncoder would write U+FFFD there, and the hashes would differ).
 */
function bcryptInput(password: string): Uint8Array {
  // Each iteration writes at most 4 bytes (3 for a lone surrogate) and the body runs only while n <= 71, so n <= 75 < 76.
  const out = new Uint8Array(76)
  let n = 0
  for (let i = 0; i < password.length && n < 72; i++) {
    let c = password.charCodeAt(i)
    if (c < 0x80) out[n++] = c
    else if (c < 0x800) {
      out[n++] = (c >> 6) | 0xc0
      out[n++] = (c & 0x3f) | 0x80
    } else {
      const next = password.charCodeAt(i + 1)
      if ((c & 0xfc00) === 0xd800 && (next & 0xfc00) === 0xdc00) {
        c = 0x10000 + ((c & 0x3ff) << 10) + (next & 0x3ff)
        i++
        out[n++] = (c >> 18) | 0xf0
        out[n++] = ((c >> 12) & 0x3f) | 0x80
      } else out[n++] = (c >> 12) | 0xe0
      out[n++] = ((c >> 6) & 0x3f) | 0x80
      out[n++] = (c & 0x3f) | 0x80
    }
  }
  return out.subarray(0, Math.min(n, 72))
}

export const hashPassword = (password: string): Promise<string> => Bun.password.hash(bcryptInput(password), { algorithm: 'bcrypt', cost: BCRYPT_COST })

/**
 * Legacy `LocalAuthStrategy.comparePassword`: with no stored hash only an empty password matches (the passwordless
 * root; callers must reject that for any other user type), with a hash an empty password never does.
 * A stored value that is not a valid hash is a failed login, never an exception.
 */
export async function verifyPassword(password: string, hash: string | null): Promise<boolean> {
  if (!hash) return !password
  if (!password) return false
  try {
    return await Bun.password.verify(bcryptInput(password), hash)
  } catch {
    return false
  }
}
