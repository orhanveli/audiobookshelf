// Run by servers-image.test.ts as a separate process: SIGKILLs itself the given number of milliseconds after it began to start the
// container, before that server is ready. Prints the temp root, which finds the container by its mount.
import path from 'node:path'
import { startServers } from '../../src/servers'

await startServers({
  area: 'early',
  only: 'next',
  onStep: (step, dirs) => {
    if (dirs) console.log(path.dirname(path.dirname(dirs.configDir)))
    if (step === 'spawn:next') setTimeout(() => process.kill(process.pid, 'SIGKILL'), Number(process.argv[2]))
  }
})
