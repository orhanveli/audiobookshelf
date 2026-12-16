import { expect, test } from 'vitest'
import { nuxtRouteName } from './route-name'

test('maps route ids to legacy Nuxt route names', () => {
  expect(nuxtRouteName('/_authed/')).toBe('index')
  expect(nuxtRouteName('/_authed/config/')).toBe('config')
  expect(nuxtRouteName('/_authed/config/users/$id/sessions')).toBe('config-users-id-sessions')
  expect(nuxtRouteName('/_authed/library/$library/')).toBe('library-library')
  expect(nuxtRouteName('/_authed/library/$library/bookshelf/{-$id}')).toBe('library-library-bookshelf-id')
  expect(nuxtRouteName('/_authed/library/$library/podcast/download-queue')).toBe('library-library-podcast-download-queue')
  expect(nuxtRouteName('/_authed/item/$id/')).toBe('item-id')
  expect(nuxtRouteName('/login')).toBe('login')
})
