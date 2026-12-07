/** Legacy hashes with bcryptjs at cost 8 (`$2a$`); Bun's bcrypt reads and writes the same format. */
const BCRYPT_COST = 8

export const hashPassword = (password: string): Promise<string> => Bun.password.hash(password, { algorithm: 'bcrypt', cost: BCRYPT_COST })

/**
 * Legacy `LocalAuthStrategy.comparePassword`: with no stored hash only an empty password matches (the passwordless
 * root; callers must reject that for any other user type), with a hash an empty password never does.
 * A stored value that is not a valid hash is a failed login, never an exception.
 */
export async function verifyPassword(password: string, hash: string | null): Promise<boolean> {
  if (!hash) return !password
  if (!password) return false
  try {
    return await Bun.password.verify(password, hash)
  } catch {
    return false
  }
}
