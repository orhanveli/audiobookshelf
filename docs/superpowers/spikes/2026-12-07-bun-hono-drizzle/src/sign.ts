// Sign a token exactly like TokenManager.generateTempAccessToken (jsonwebtoken default alg HS256).
import { Database } from 'bun:sqlite'
import { SignJWT } from 'jose'
const db = new Database(process.argv[2]!, { readonly: true })
const row = db.query("select value from settings where key='server-settings'").get() as { value: string }
const user = db.query("select id, username from users where username = ?").get(process.argv[3] ?? 'root') as { id: string; username: string }
const secret = new TextEncoder().encode(JSON.parse(row.value).tokenSecret)
const expSec = Number(process.argv[4] ?? 3600)
console.log(await new SignJWT({ userId: user.id, username: user.username, jti: crypto.randomUUID(), type: 'access' })
  .setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setIssuedAt().setExpirationTime(Math.floor(Date.now() / 1000) + expSec).sign(secret))
