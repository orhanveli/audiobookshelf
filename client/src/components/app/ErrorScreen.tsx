import { Link } from '@tanstack/react-router'
import { routerBasePath } from '@/config'
import { BlankLayout } from './BlankLayout'

/** Legacy `layouts/error.vue` (Nuxt's error page, in the blank layout): not-found routes and uncaught page errors. */
export function ErrorScreen({ statusCode = 500, message }: { statusCode?: number; message?: string | null }) {
  return (
    <BlankLayout>
      <div id="page-wrapper" className="text-white max-h-screen h-screen overflow-hidden">
        <div className="absolute z-0 top-0 left-0 px-6 py-3">
          <div className="flex items-center">
            <Link to="/">
              <img src={`${routerBasePath}/icon.svg`} alt="Audiobookshelf Logo" className="w-10 min-w-10 h-10" />
            </Link>
            <Link to="/">
              <h1 className="text-xl ml-4 hover:underline">audiobookshelf</h1>
            </Link>
          </div>
        </div>

        <div className="w-full h-full flex items-center justify-center">
          <div className="w-full p-2 sm:p-4 md:p-8">
            <div className="w-full p-4">
              <div className="text-center">
                <h1 className="text-4xl font-semibold text-red-500 mb-4">{statusCode}</h1>
                <p className="text-xl font-semibold">{message || 'Unknown error'}</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </BlankLayout>
  )
}
