import { bunChild } from './bun-child.ts'

/** Starts the servers (start-servers.ts) and hands their origins to the specs through env. Returns the teardown. */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const child = bunChild('start-servers.ts')
  const servers = await child.next<{ apiOrigin: string; clientOrigin: string; basePath: string; stubOrigin: string }>()
  process.env.E2E_API_ORIGIN = servers.apiOrigin
  process.env.E2E_CLIENT_ORIGIN = servers.clientOrigin
  process.env.E2E_BASE_PATH = servers.basePath
  process.env.E2E_STUB_ORIGIN = servers.stubOrigin
  return child.stop
}
