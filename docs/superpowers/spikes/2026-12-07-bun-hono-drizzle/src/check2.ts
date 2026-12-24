import { sqlite } from './db'
const q = (s: string) => sqlite.query(s).get()
console.log('sqlite_version', q('select sqlite_version() v'))
console.log('unaccent', q("select unaccent('Öğretmen Duyşen çağ éàü') v"))
console.log('lower', q("select lower('ÖĞRETMEN İSTANBUL ÇAĞ') v"))
console.log('upper', q("select upper('öğretmen çağ') v"))
console.log('like-unaccent', q("select count(*) n from libraries where unaccent(lower(name)) like unaccent(lower('%BOOK%'))"))
