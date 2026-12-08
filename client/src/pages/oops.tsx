import { getRouteApi } from '@tanstack/react-router'

const route = getRouteApi('/_authed/oops')

/** Legacy `pages/oops.vue`. */
export function Page() {
  const { message } = route.useSearch()
  return (
    <div className="w-screen h-screen overflow-hidden page">
      <div className="flex h-1/3 items-center justify-center">
        <h1 className="text-2xl">Oops... {message || ''}</h1>
      </div>
    </div>
  )
}
