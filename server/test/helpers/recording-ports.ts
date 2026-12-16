import type { AppConfig } from '../../src/config'
import type { Plan3Ports } from '../../src/ports'
import { noopPorts } from '../../src/ports/noop'
import type { SettingsService } from '../../src/services/settings'

export type PortCall = { port: keyof Plan3Ports; method: string; args: unknown[] }

/** Backup path the recording `backups.backupPath()` answers. */
export const RECORDING_BACKUP_PATH = '/metadata/backups'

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
