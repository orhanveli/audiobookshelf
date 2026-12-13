import { useEffect, useRef, useState } from 'react'
import { getString, useStrings } from '@/lib/i18n'
import { isAdminOrUp } from '@/lib/permissions'
import { useSession } from '@/stores/session'
import { Btn } from '../ui/Btn'
import { Dropdown } from '../ui/Dropdown'
import type { YearCanvasHandle } from './use-year-canvas'
import { YearInReview } from './YearInReview'
import { YearInReviewServer } from './YearInReviewServer'
import { YearInReviewShort } from './YearInReviewShort'

/** Legacy `getAvailableYears`: from the user's creation year to now, newest first. */
function getAvailableYears(createdAt: number | undefined, fallbackYear: number) {
  if (createdAt) {
    const oldestYear = new Date(createdAt).getFullYear()
    const years = []
    for (let year = new Date().getFullYear(); year >= oldestYear; year--) years.push({ value: year, text: year.toString() })
    return years
  }
  return [{ value: fallbackYear, text: fallbackYear.toString() }]
}

/** Legacy `beforeMount`: the current year, or last year when it is not December and last year is available. */
function initialYear(createdAt: number | undefined) {
  const year = new Date().getFullYear()
  const years = getAvailableYears(createdAt, year).map((y) => y.value)
  return new Date().getMonth() < 11 && years.includes(year - 1) ? year - 1 : year
}

function Toolbar({ label, variant, setVariant, processing, showShare, onShare, onRefresh }: { label: string; variant: number; setVariant: (v: number) => void; processing: boolean; showShare: boolean; onShare: () => void; onRefresh: () => void }) {
  const strings = useStrings()
  return (
    <>
      <Btn small disabled={!variant || processing} ariaLabel={strings.ButtonPrevious} className="inline-flex items-center font-semibold" onClick={() => setVariant(variant - 1)}>
        <span className="material-symbols text-lg sm:pr-1 py-px sm:py-0">chevron_left</span>
        <span className="hidden sm:inline-block pr-2">{strings.ButtonPrevious}</span>
      </Btn>
      {showShare && (
        <Btn small disabled={processing} className="inline-flex items-center font-semibold ml-1 sm:ml-2" onClick={onShare}>
          {strings.ButtonShare}{' '}
        </Btn>
      )}
      <div className="grow" />
      <h2 className="hidden sm:block text-lg font-semibold">{label}</h2>
      <p className="block sm:hidden text-lg font-semibold">{variant + 1}</p>
      <div className="grow" />
      <Btn small disabled={processing} className="inline-flex items-center font-semibold mr-1 sm:mr-2" onClick={onRefresh}>
        <span className="hidden sm:inline-block">{strings.ButtonRefresh}</span>
        <span className="material-symbols sm:hidden! text-lg py-px">refresh</span>
      </Btn>
      <Btn small disabled={variant >= 2 || processing} ariaLabel={strings.ButtonNext} className="inline-flex items-center font-semibold" onClick={() => setVariant(variant + 1)}>
        <span className="hidden sm:inline-block pl-2">{strings.ButtonNext}</span>
        <span className="material-symbols text-lg sm:pl-1 py-px sm:py-0">chevron_right</span>
      </Btn>
    </>
  )
}

/** Legacy `stats/YearInReviewBanner.vue`. */
export function YearInReviewBanner() {
  const strings = useStrings()
  const user = useSession((s) => s.user)
  const isAdmin = isAdminOrUp(user)
  const createdAt = user?.createdAt
  const [showYearInReview, setShowYearInReview] = useState(false)
  const [year, setYear] = useState(() => initialYear(createdAt))
  const [availableYears] = useState(() => getAvailableYears(createdAt, new Date().getFullYear()))
  const [variant, setVariant] = useState(0)
  const [serverVariant, setServerVariant] = useState(0)
  const [processing, setProcessing] = useState(false)
  const [processingShort, setProcessingShort] = useState(false)
  const [processingServer, setProcessingServer] = useState(false)
  const [showShareButton, setShowShareButton] = useState(false)
  const personal = useRef<YearCanvasHandle>(null)
  const short = useRef<YearCanvasHandle>(null)
  const server = useRef<YearCanvasHandle>(null)

  useEffect(() => {
    if (typeof navigator.share === 'function') setShowShareButton(true)
    else console.warn('Navigator.share not supported')
  }, [])

  return (
    <div className="bg-bg rounded-md shadow-lg border border-white/5 p-1 sm:p-4 mb-4">
      {/* hack to get icon fonts loaded on init */}
      <div className="h-0 w-0 overflow-hidden opacity-0">
        <span className="material-symbols">close</span>
        <span className="abs-icons icon-audiobookshelf" />
      </div>
      <div className="flex items-center">
        <h1 className="hidden md:block text-xl font-semibold">{getString('HeaderYearReview', [year])}</h1>
        <div className="hidden md:block grow" />
        <Btn className="w-full md:w-auto" onClick={(e) => (e.stopPropagation(), setShowYearInReview((v) => !v))}>
          {showYearInReview ? strings.LabelYearReviewHide : strings.LabelYearReviewShow}
        </Btn>
      </div>

      {showYearInReview && (
        <div>
          <div className="w-full h-px bg-slate-200/10 my-4" />
          {availableYears.length > 1 && (
            <div className="mb-2 py-2 max-w-[800px] mx-auto">
              {/* The canvases reload when the year changes (legacy `yearInReviewYearChanged`). */}
              <Dropdown value={year} onChange={setYear} small items={availableYears} disabled={processing} className="max-w-24" />
            </div>
          )}
          <div role="toolbar" className="flex items-center justify-center mb-2 max-w-[800px] mx-auto">
            <Toolbar label={getString('LabelPersonalYearReview', [variant + 1])} variant={variant} setVariant={setVariant} processing={processing} showShare={showShareButton} onShare={() => personal.current?.share()} onRefresh={() => (personal.current?.refresh(), short.current?.refresh())} />
          </div>
          <YearInReview ref={personal} variant={variant} year={year} processing={processing} onProcessing={setProcessing} />

          <div className="w-full max-w-[800px] mx-auto my-4">
            {showShareButton && (
              <Btn small disabled={processingShort} className="inline-flex items-center font-semibold mb-1" onClick={() => short.current?.share()}>
                {strings.ButtonShare}
              </Btn>
            )}
            <YearInReviewShort ref={short} year={year} processing={processingShort} onProcessing={setProcessingShort} />
          </div>

          {isAdmin && (
            <div role="toolbar" className="w-full max-w-[800px] mx-auto mb-2 mt-4 border-t pt-4 border-white/10">
              <div className="flex items-center justify-center mb-2">
                <Toolbar label={getString('LabelServerYearReview', [serverVariant + 1])} variant={serverVariant} setVariant={setServerVariant} processing={processingServer} showShare={showShareButton} onShare={() => server.current?.share()} onRefresh={() => server.current?.refresh()} />
              </div>
            </div>
          )}
          {isAdmin && <YearInReviewServer ref={server} year={year} variant={serverVariant} processing={processingServer} onProcessing={setProcessingServer} />}
        </div>
      )}
    </div>
  )
}
