import { describe, expect, test } from 'bun:test'
import { Hono, type Context } from 'hono'
import type { AppEnv } from '../../src/app'
import { requireLibraryItem } from '../../src/http/library-item'
import type { LibraryItemExpanded } from '../../src/services/library-items'
import { logPrefix, logs, makeApp, useTempDir } from '../auth/helpers'
import { fixtureItemIds, fixtureJson, fixtureUser } from '../helpers/fixture-items'

useTempDir()

/** Test routes behind `requireLibraryItem`, the user picked by the `x-user` header; each answers what the middleware set. */
async function setup(env?: Record<string, string>) {
  const { deps } = await makeApp({ env })
  const api = `${deps.config.routerBasePath}/api`
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('deps', deps)
    c.set('user', await fixtureUser(deps, c.req.header('x-user')!))
    await next()
  })
  const answer = (c: Context<AppEnv>) => {
    // Compile-time check: the variables are declared by http/library-item.ts as optional, without an app.ts edit.
    const item: LibraryItemExpanded | undefined = c.get('libraryItem')
    // @ts-expect-error optional: a route without the middleware has none
    const required: LibraryItemExpanded = c.get('libraryItem')
    void required
    return c.json({ id: item?.id ?? null, file: c.get('libraryFile')?.ino ?? null })
  }
  app.get(`${api}/items/:id`, requireLibraryItem, answer)
  app.patch(`${api}/items/:id`, requireLibraryItem, answer)
  app.delete(`${api}/items/:id`, requireLibraryItem, answer)
  app.post(`${api}/items/:id/scan`, requireLibraryItem, answer)
  app.post(`${api}/items/:id/play`, requireLibraryItem, answer)
  app.post(`${api}/items/:id/play/:episodeId`, requireLibraryItem, answer)
  app.get(`${api}/items/:id/file/:fileid`, requireLibraryItem, answer)
  const request = (method: string, user: string, path: string) => app.request(`${api}${path}`, { method, headers: { 'x-user': user } })
  return { request, ids: fixtureItemIds() }
}

const statusAndText = async (res: Response | Promise<Response>) => {
  const r = await res
  return [r.status, await r.text()]
}

describe('requireLibraryItem (legacy LibraryItemController.middleware)', () => {
  test('unknown id: 404 text', async () => {
    const { request } = await setup()
    expect(await statusAndText(request('GET', 'root', '/items/nope'))).toEqual([404, 'Not Found'])
  })

  test('an item the user cannot access: 403 (tagged on Book 1, restricted on the podcast)', async () => {
    const { request, ids } = await setup()
    expect(await statusAndText(request('GET', 'tagged', `/items/${ids.book1}`))).toEqual([403, 'Forbidden'])
    expect(await statusAndText(request('POST', 'restricted', `/items/${ids.podcast}/play`))).toEqual([403, 'Forbidden'])
  })

  test('sets libraryItem for an accessible item', async () => {
    const { request, ids } = await setup()
    expect(await (await request('GET', 'tagged', `/items/${ids.ebook}`)).json()).toEqual({ id: ids.ebook, file: null })
  })

  test('guest PATCH and POST need update: 403 with legacy warning', async () => {
    const { request, ids } = await setup()
    expect(await statusAndText(request('PATCH', 'guest', `/items/${ids.ebook}`))).toEqual([403, 'Forbidden'])
    expect(await statusAndText(request('POST', 'guest', `/items/${ids.ebook}/scan`))).toEqual([403, 'Forbidden'])
    expect(logs.warn).toHaveBeenCalledWith(logPrefix('WARN'), '[LibraryItemController] User "guest" attempted to update without permission')
  })

  test('DELETE needs delete: admin 403 with legacy warning, root passes', async () => {
    const { request, ids } = await setup()
    expect(await statusAndText(request('DELETE', 'admin', `/items/${ids.ebook}`))).toEqual([403, 'Forbidden'])
    expect(logs.warn).toHaveBeenCalledWith(logPrefix('WARN'), '[LibraryItemController] User "admin" attempted to delete without permission')
    expect((await request('DELETE', 'root', `/items/${ids.ebook}`)).status).toBe(200)
  })

  test('guest POST /play and /play/:episodeId pass the method checks', async () => {
    const { request, ids } = await setup()
    expect(await (await request('POST', 'guest', `/items/${ids.ebook}/play`)).json()).toEqual({ id: ids.ebook, file: null })
    expect((await request('POST', 'guest', `/items/${ids.podcast}/play/some-episode`)).status).toBe(200)
  })

  test('the /play check reads the path below /api, not the base path', async () => {
    const { request, ids } = await setup({ ROUTER_BASE_PATH: '/player' })
    expect((await request('PATCH', 'guest', `/items/${ids.ebook}`)).status).toBe(403)
  })

  test(':fileid: unknown is 404 with legacy error, known sets libraryFile', async () => {
    const { request, ids } = await setup()
    expect(await statusAndText(request('GET', 'root', `/items/${ids.book1}/file/123`))).toEqual([404, 'Not Found'])
    expect(logs.error).toHaveBeenCalledWith(logPrefix('ERROR'), '[LibraryItemController] Library file "123" does not exist for library item')
    const ino = fixtureJson('item-book-1.json').libraryFiles[0].ino as string
    expect(await (await request('GET', 'root', `/items/${ids.book1}/file/${ino}`)).json()).toEqual({ id: ids.book1, file: ino })
  })
})
