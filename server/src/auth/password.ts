/** Legacy hashes with bcryptjs at cost 8 (`$2a$`); Bun's bcrypt reads and writes the same format. */
const BCRYPT_COST = 8

/**
 * bcrypt reads at most 72 bytes. bcryptjs (legacy) silently truncates; Bun pre-hashes longer input with SHA-512, which
 * gives a different hash. Truncating to 72 UTF-8 bytes ourselves keeps migrated hashes verifiable and new hashes
 * readable by legacy after a rollback.
 */
const bcryptInput = (password: string): Uint8Array => new TextEncoder().encode(password).subarray(0, 72)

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
