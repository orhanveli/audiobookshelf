import { describe, expect, test } from 'bun:test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FIXTURE_DB } from './auth/helpers'

const isRoot = process.getuid?.() === 0

/** Starts the server on its own folders after `prepare`, and answers how it ended. */
async function startWith(prepare: (dirs: { config: string; metadata: string }) => string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'abs-start-failure-'))
  const [config, metadata] = [join(dir, 'config'), join(dir, 'metadata')]
  mkdirSync(config)
  mkdirSync(join(metadata, 'logs'), { recursive: true })
  copyFileSync(FIXTURE_DB, join(config, 'absdatabase.sqlite'))
  const closed = prepare({ config, metadata })
  try {
    const env = { PATH: process.env.PATH!, SQLITE_CUSTOM_LIB_PATH: process.env.SQLITE_CUSTOM_LIB_PATH ?? '', NODE_ENV: 'production', PORT: '0', HOST: '127.0.0.1', CONFIG_PATH: config, METADATA_PATH: metadata, BACKUP_PATH: join(metadata, 'backups'), SKIP_BINARIES_CHECK: '1', FFMPEG_PATH: 'ffmpeg', FFPROBE_PATH: 'ffprobe' }
    const server = Bun.spawn([process.execPath, join(import.meta.dir, '../src/index.ts')], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe', timeout: 20_000 })
    const [stdout, stderr] = await Promise.all([new Response(server.stdout).text(), new Response(server.stderr).text()])
    return { code: await server.exited, output: stdout + stderr, fatal: stderr.split('\n').filter((line) => line.includes('FATAL:')), config, metadata }
  } finally {
    for (const path of closed) chmodSync(path, 0o755)
    rmSync(dir, { recursive: true, force: true })
  }
}

const close = (path: string, mode: number) => (chmodSync(path, mode), path)

describe.skipIf(isRoot)('a start without permission for its folders: exit 1 and one plain line that names the path', () => {
  test.each([
    ['/config cannot be opened', (d) => [close(d.config, 0)], (d) => d.config],
    ['the database cannot be written', (d) => [close(join(d.config, 'absdatabase.sqlite'), 0o444)], (d) => join(d.config, 'absdatabase.sqlite')],
    ['/metadata cannot be written', (d) => [close(join(d.metadata, 'logs'), 0o555), close(d.metadata, 0o555)], (d) => join(d.metadata, 'cache')]
  ] as [string, Parameters<typeof startWith>[0], (dirs: { config: string; metadata: string }) => string][])('%s', async (_label, prepare, denied) => {
    const { code, output, fatal, ...dirs } = await startWith(prepare)
    expect(code).toBe(1)
    expect(fatal).toEqual([expect.stringContaining(`[Server] permission denied: "${denied(dirs)}". The server runs as user ${process.getuid!()}:${process.getgid!()}`)])
    expect(output).not.toMatch(/^\s+at |^\s*\d+ \| |syscall/m)
  })
})
