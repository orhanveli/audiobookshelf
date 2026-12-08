import * as vendoredMarked from '@/vendor/marked/index.js'
import { Fragment } from 'react'
import { formatDate } from '@/lib/format'
import type { VersionData } from '@/lib/version-check'
import { useSession } from '@/stores/session'
import { Modal } from '../Modal'
import './ViewModal.css'

// See vendor/marked/index.d.ts: CommonJS export in the production build and tests, global in Vite dev.
const marked = vendoredMarked.marked ?? globalThis.marked

/** Legacy `modals/changelog/ViewModal.vue`. The changelog HTML is GitHub release notes of the upstream repo, as legacy rendered them. */
export function ViewModal({ open, onOpenChange, versionData }: { open: boolean; onOpenChange: (open: boolean) => void; versionData: VersionData | null | undefined }) {
  const dateFormat = useSession((s) => s.serverSettings?.dateFormat)
  const releasesToShow = versionData?.releasesToShow || []
  const getChangelog = (changelog: string) => marked!.parse(changelog || 'No Changelog Available', { gfm: true, breaks: true })

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="changelog"
      title="Changelog"
      width={800}
      height="unset"
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <h1 className="text-3xl text-white truncate">Changelog</h1>
        </div>
      }
    >
      <div className="px-8 py-6 w-full rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-y-scroll" style={{ maxHeight: '80vh' }}>
        {releasesToShow.map((release, index) => (
          <Fragment key={release.name}>
            <div>
              <p className="text-xl font-bold pb-4">
                Changelog{' '}
                <a href={`https://github.com/advplyr/audiobookshelf/releases/tag/${release.name}`} target="_blank" className="hover:underline">
                  {release.name}
                </a>{' '}
                ({formatDate(new Date(release.pubdate).valueOf(), dateFormat)})
              </p>
              <div className="custom-text" dangerouslySetInnerHTML={{ __html: getChangelog(release.changelog) }} />
            </div>
            {index !== releasesToShow.length - 1 && <div className="border-b border-black-300 my-8" />}
          </Fragment>
        ))}
      </div>
    </Modal>
  )
}
