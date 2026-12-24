import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

export interface BunChild {
  /** The next `E2E <json>` line the script prints; rejects when it exits first. Call it before the `send` it answers. */
  next<T>(): Promise<T>
  send(line: string): void
  /** Closes stdin, on which the script stops its servers and exits. */
  stop(): Promise<void>
}

/** Runs a script of this folder under Bun (the contract harness needs `bun:sqlite`; Playwright runs under Node). */
export function bunChild(script: string): BunChild {
  const child = spawn('bun', [fileURLToPath(new URL(`./${script}`, import.meta.url))], { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = createInterface({ input: child.stdout })
  const output: string[] = []
  lines.on('line', (line) => output.push(line))
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve))
  return {
    next: <T>() =>
      new Promise<T>((resolve, reject) => {
        const onLine = (line: string) => {
          if (!line.startsWith('E2E ')) return
          lines.off('line', onLine)
          resolve(JSON.parse(line.slice('E2E '.length)) as T)
        }
        lines.on('line', onLine)
        void exited.then((code) => reject(new Error(`${script} exited with ${code}:\n${output.join('\n')}`)))
      }),
    send: (line) => void child.stdin.write(`${line}\n`),
    stop: async () => {
      child.stdin.end()
      await exited
    }
  }
}
