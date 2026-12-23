import { appendFileSync } from 'node:fs'
import type Watcher from '../../src/lib/watcher'

/**
 * Resolves once `watcher` has reported a change of each file, so every folder holding one is known to deliver events. `ready` is not enough
 * off Linux: there `fs.watch` returns before the OS has started its event stream, and a change made in those first milliseconds is never reported.
 * The files must exist, not empty, before the watcher starts.
 */
export async function watcherDelivers(watcher: Watcher, files: string[]): Promise<void> {
  const waiting = new Set(files)
  watcher.on('change', (path) => waiting.delete(path))
  for (let attempt = 0; attempt < 10; attempt++) {
    for (const file of waiting) appendFileSync(file, 'x')
    // Longer than the watcher's 300 ms debounce, which every further change restarts.
    for (let waited = 0; waited < 600 && waiting.size; waited += 20) await Bun.sleep(20)
    if (!waiting.size) return
  }
  throw new Error(`the watcher reports no change of ${[...waiting].join(', ')}`)
}
