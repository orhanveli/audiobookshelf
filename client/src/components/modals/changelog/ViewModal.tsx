import * as vendoredMarked from '@/vendor/marked/index.js'
import { Fragment } from 'react'
import { formatDate } from '@/lib/format'
import { sanitizeHtml } from '@/lib/sanitize'
import type { VersionData } from '@/lib/version-check'
import { useSession } from '@/stores/session'
import { Modal } from '../Modal'
import './ViewModal.css'

// See vendor/marked/index.d.ts: CommonJS export in the production build and tests, global in Vite dev.
const marked = vendoredMarked.marked ?? globalThis.marked
let reportedMissingMarked = false

/**
 * Legacy `modals/changelog/ViewModal.vue`: GitHub release notes rendered with marked. Unlike legacy, the HTML is sanitized
 * before it is injected (P4-R11). Without marked the notes show as plain text and the failure is logged.
 */
export function ViewModal({ open, onOpenChange, versionData }: { open: boolean; onOpenChange: (open: boolean) => void; versionData: VersionData | null | undefined }) {
  const dateFormat = useSession((s) => s.serverSettings?.dateFormat)
  const releasesToShow = versionData?.releasesToShow || []
  if (!marked && releasesToShow.length && !reportedMissingMarked) {
    reportedMissingMarked = true
    console.error('Changelog: the vendored marked build did not load; showing release notes as plain text')
  }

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
              {marked ? <div className="custom-text" dangerouslySetInnerHTML={{ __html: sanitizeHtml(marked.parse(release.changelog || 'No Changelog Available', { gfm: true, breaks: true })) }} /> : <div className="custom-text whitespace-pre-wrap">{release.changelog || 'No Changelog Available'}</div>}
            </div>
            {index !== releasesToShow.length - 1 && <div className="border-b border-black-300 my-8" />}
          </Fragment>
        ))}
      </div>
    </Modal>
  )
}
