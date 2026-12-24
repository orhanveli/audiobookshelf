// A server started from an image (CONTRACT_NEXT_IMAGE): it answers, and its container is gone on every exit path.
import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { containerArgs, startServers } from '../src/servers'

describe('containerArgs', () => {
  const args = containerArgs('abs:test', { name: 'abs-p5-contract-x', tmpRoot: '/t/run', env: { PORT: '5', TITLE: 'a b' } })

  test('host network, the caller\'s user, the temp root at the same path, never a pull', () => {
    expect(args.slice(0, 2)).toEqual(['docker', 'run'])
    expect(args).toContain('--rm')
    expect(args.join(' ')).toContain('--pull never')
    expect(args.join(' ')).toContain('--network host')
    expect(args.join(' ')).toContain(`--user ${process.getuid!()}:${process.getgid!()}`)
    expect(args).toContain('type=bind,source=/t/run,target=/t/run')
    expect(args.at(-1)).toBe('abs:test')
  })

  test('only the given environment is passed, one argument each', () => {
    expect(args.flatMap((a, i) => (args[i - 1] === '--env' ? [a] : []))).toEqual(['PORT=5', 'TITLE=a b'])
  })
})

const containerExists = (name: string) => Bun.spawnSync(['docker', 'ps', '-aq', '--filter', `name=^${name}$`]).stdout.toString().trim() !== ''

async function gone(name: string) {
  for (const end = Date.now() + 15_000; Date.now() < end && containerExists(name); ) await Bun.sleep(200)
  return !containerExists(name)
}

describe.skipIf(!process.env.CONTRACT_NEXT_IMAGE)('startServers with CONTRACT_NEXT_IMAGE', () => {
  test('the container answers /healthcheck, writes as the caller, and is gone after stop()', async () => {
    const s = await startServers({ area: 'image', only: 'next' })
    const { container, baseUrl, configDir } = s.next
    try {
      expect(container).toStartWith('abs-p5-contract-')
      expect(containerExists(container!)).toBe(true)
      expect((await fetch(`${baseUrl}/healthcheck`)).status).toBe(200)
      expect((await fetch(`${baseUrl}/status`).then((r) => r.json() as Promise<{ serverVersion: string }>)).serverVersion).toBe('2.39.0')
    } finally {
      await s.stop()
    }
    expect(containerExists(container!)).toBe(false)
    expect(existsSync(configDir)).toBe(false)
  }, 90_000)

  // SIGKILL runs no handler in the harness: the watchdog process removes the container (the temp dir stays, as for a source run).
  test.each(['SIGINT', 'SIGTERM', 'SIGKILL'] as const)('gone after %s to the harness', async (signal) => {
    const proc = Bun.spawn(['bun', path.resolve(import.meta.dir, 'fixtures/stop-harness.ts'), 'next'], { env: process.env, stdout: 'pipe', stderr: 'inherit' })
    const reader = proc.stdout.getReader()
    let out = ''
    while (!out.includes('\n')) {
      const { value, done } = await reader.read()
      if (done) break
      out += new TextDecoder().decode(value)
    }
    const { tmpRoot, container } = JSON.parse(out) as { tmpRoot: string; container: string }
    expect(containerExists(container)).toBe(true)
    proc.kill(signal)
    await proc.exited
    expect(await gone(container)).toBe(true)
    if (signal !== 'SIGKILL') expect(existsSync(tmpRoot)).toBe(false)
  }, 90_000)
  // The kill may come before Docker has made the container: a single removal would find nothing and leave it behind.
  test.concurrent.each([5, 30, 60, 120])('gone when the harness is killed %d ms into the start', async (ms) => {
    const proc = Bun.spawn(['bun', path.resolve(import.meta.dir, 'fixtures/early-kill.ts'), String(ms)], { env: process.env, stdout: 'pipe', stderr: 'inherit' })
    const tmpRoot = (await new Response(proc.stdout).text()).trim()
    await proc.exited
    expect(proc.signalCode).toBe('SIGKILL')
    const left = () => Bun.spawnSync(['docker', 'ps', '-aq', '--filter', `volume=${tmpRoot}`]).stdout.toString().trim()
    await Bun.sleep(3000) // by now a late container exists
    for (const end = Date.now() + 15_000; Date.now() < end && left(); ) await Bun.sleep(200)
    expect(left()).toBe('')
  }, 60_000)
})
