import type { AppConfig } from '../../src/config'
import type { Plan3Ports } from '../../src/ports'
import { noopPorts } from '../../src/ports/noop'
import type { SettingsService } from '../../src/services/settings'
import type { AuthedUser } from '../../src/services/tokens'

export type PortCall = { port: keyof Plan3Ports; method: string; args: unknown[] }

/** Backup path the recording `backups.backupPath()` answers. */
export const RECORDING_BACKUP_PATH = '/metadata/backups'

const LIBRARY_EVENT = /^(authors?|series|item|library)_/

/** The library events (authors, series, items) that a user without access to the library got, or one with access did not. Expected: []. */
export function wrongRecipients(calls: PortCall[]): string[] {
  const user = (librariesAccessible: string[]) => ({ permissions: { accessAllLibraries: false, librariesAccessible } }) as unknown as AuthedUser
  return calls
    .filter((c) => c.port === 'realtime' && c.method === 'emitter' && LIBRARY_EVENT.test(String(c.args[0])))
    .filter(({ args: [event, data, filter] }) => {
      const { id, libraryId } = data as { id: string; libraryId?: string }
      const own = String(event).startsWith('library_') ? id : libraryId!
      return typeof filter !== 'function' || !filter(user([own])) || filter(user(['another library']))
    })
    .map((c) => String(c.args[0]))
}

/**
 * Ports that record every call in order (`calls`) and then answer like the no-op ports: idle reads, `PortNotReadyError` for
 * awaited work. Assert legacy's event names, recipients and payloads on `calls`; replace a method with `spyOn` for a success path.
 */
export function recordingPorts(): { ports: Plan3Ports; calls: PortCall[] } {
  const calls: PortCall[] = []
  const settings = { serverSettings: { backupPath: RECORDING_BACKUP_PATH } } as SettingsService
  const inner = noopPorts({} as AppConfig, settings)
  const ports = {} as Record<keyof Plan3Ports, Record<string, unknown>>
  for (const port of Object.keys(inner) as Array<keyof Plan3Ports>) {
    const methods = inner[port] as unknown as Record<string, (...args: unknown[]) => unknown>
    ports[port] = Object.fromEntries(
      Object.entries(methods).map(([method, fn]) => [
        method,
        (...args: unknown[]) => {
          calls.push({ port, method, args })
          return fn(...args)
        }
      ])
    )
  }
  return { ports: ports as unknown as Plan3Ports, calls }
}
