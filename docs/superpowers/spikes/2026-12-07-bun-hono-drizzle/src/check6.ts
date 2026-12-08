const results: Record<string, string> = {}
const run = async (name: string, fn: () => Promise<string> | string) => {
  try { results[name] = 'OK ' + (await fn()) } catch (e) { results[name] = 'FAIL ' + (e as Error).message }
}
await run('nodemailer', async () => {
  const nodemailer = (await import('nodemailer')).default
  const t = nodemailer.createTransport({ jsonTransport: true })
  const info = await t.sendMail({ from: 'a@example.com', to: 'b@example.com', subject: 'spike', text: 'hi', attachments: [{ filename: 'x.txt', content: 'abc' }] })
  return `jsonTransport messageId=${info.messageId}`
})
await run('openid-client v6', async () => {
  const oc = await import('openid-client')
  const cfg = new oc.Configuration({ issuer: 'https://issuer.example.com', authorization_endpoint: 'https://issuer.example.com/auth' }, 'client-id', 'secret')
  const verifier = oc.randomPKCECodeVerifier()
  const challenge = await oc.calculatePKCECodeChallenge(verifier)
  const url = oc.buildAuthorizationUrl(cfg, { redirect_uri: 'http://localhost/cb', scope: 'openid', code_challenge: challenge, code_challenge_method: 'S256' })
  return `buildAuthorizationUrl host=${url.host} pkce=${challenge.length}ch`
})
await run('xml2js', async () => {
  const { parseStringPromise, Builder } = await import('xml2js')
  const o = await parseStringPromise('<rss><channel><title>T</title><item><title>E1</title></item></channel></rss>')
  const xml = new Builder({ headless: true }).buildObject({ a: { b: 'c' } })
  return `parsed title=${o.rss.channel[0].title[0]} built=${xml.replace(/\s+/g, '')}`
})
await run('htmlparser2', async () => {
  const { parseDocument, DomUtils } = await import('htmlparser2')
  const doc = parseDocument('<html><body><h1 class="t">Başlık</h1><a href="/x">l</a></body></html>')
  return `h1=${DomUtils.textContent(DomUtils.getElementsByTagName('h1', doc)[0]!)} links=${DomUtils.getElementsByTagName('a', doc).length}`
})
await run('node-unrar-js', async () => {
  const { createExtractorFromData } = await import('node-unrar-js')
  // Minimal empty RAR5 archive (signature + main header + end header)
  const rar = await Bun.file(process.env.RAR_FILE!).arrayBuffer()
  const ex = await createExtractorFromData({ data: rar })
  const list = ex.getFileList()
  const names = [...list.fileHeaders].map((h) => h.name)
  const extracted = ex.extract({ files: names })
  const files = [...extracted.files].map((f) => `${f.fileHeader.name}:${f.extraction?.length}b`)
  return `wasm ok, files=${files.join(',')}`
})
await run('ffprobe spawn', async () => {
  const p = Bun.spawn([process.env.FFPROBE_PATH!, '-v', 'quiet', '-print_format', 'json', '-show_format', process.env.SPIKE_AUDIO!], { stdout: 'pipe' })
  const out = JSON.parse(await new Response(p.stdout).text())
  await p.exited
  return `Bun.spawn exit=${p.exitCode} duration=${out.format.duration}s format=${out.format.format_name}`
})
await run('ffprobe via node:child_process', async () => {
  const { execFile } = await import('node:child_process')
  const out = await new Promise<string>((res, rej) => execFile(process.env.FFPROBE_PATH!, ['-version'], (e, so) => (e ? rej(e) : res(so))))
  return out.split('\n')[0]!
})
for (const [k, v] of Object.entries(results)) console.log(`${k.padEnd(32)} ${v}`)
