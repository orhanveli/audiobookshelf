import { useState } from 'react'
import { Constants } from '@/lib/constants'
import { podcastSearchRegionOptions, useStrings } from '@/lib/i18n'
import { useSession } from '@/stores/session'
import { Dropdown } from '../../ui/Dropdown'
import { TextInput } from '../../ui/TextInput'
import { ToggleSwitch } from '../../ui/ToggleSwitch'
import { Tooltip } from '../../ui/Tooltip'
import type { LibraryTabProps } from './types'

function InfoLabel({ text, help }: { text: string; help: string }) {
  return (
    <Tooltip text={help}>
      <p className="pl-4 text-sm">
        {text}
        <span className="material-symbols icon-text text-sm">info</span>
      </p>
    </Tooltip>
  )
}

/** Legacy `LibrarySettings.vue`: cover shape, watcher, matching and mark-as-finished settings. */
export function LibrarySettings({ library, onUpdate }: LibraryTabProps) {
  const strings = useStrings()
  const globalWatcherDisabled = useSession((s) => s.serverSettings?.scannerDisableWatcher)
  const s = library.settings || {}
  const isBookLibrary = library.mediaType === 'book'
  const isPodcastLibrary = library.mediaType === 'podcast'

  const [useSquareBookCovers, setUseSquareBookCovers] = useState(s.coverAspectRatio === Constants.BookCoverAspectRatio.SQUARE)
  const [enableWatcher, setEnableWatcher] = useState(!s.disableWatcher)
  const [skipMatchingMediaWithAsin, setSkipAsin] = useState(!!s.skipMatchingMediaWithAsin)
  const [skipMatchingMediaWithIsbn, setSkipIsbn] = useState(!!s.skipMatchingMediaWithIsbn)
  const [audiobooksOnly, setAudiobooksOnly] = useState(!!s.audiobooksOnly)
  const [epubsAllowScriptedContent, setEpubsScripted] = useState(!!s.epubsAllowScriptedContent)
  const [hideSingleBookSeries, setHideSingleBookSeries] = useState(!!s.hideSingleBookSeries)
  const [onlyShowLaterBooksInContinueSeries, setOnlyLater] = useState(!!s.onlyShowLaterBooksInContinueSeries)
  const [podcastSearchRegion, setPodcastSearchRegion] = useState(s.podcastSearchRegion || 'us')
  const initialWhen = !s.markAsFinishedTimeRemaining && !s.markAsFinishedPercentComplete ? 'timeRemaining' : s.markAsFinishedTimeRemaining ? 'timeRemaining' : 'percentComplete'
  const [markAsFinishedWhen, setMarkAsFinishedWhen] = useState<'timeRemaining' | 'percentComplete'>(initialWhen)
  const [markAsFinishedValue, setMarkAsFinishedValue] = useState<string | number>(s.markAsFinishedTimeRemaining || s.markAsFinishedPercentComplete || 10)

  type Fields = { useSquareBookCovers: boolean; enableWatcher: boolean; skipMatchingMediaWithAsin: boolean; skipMatchingMediaWithIsbn: boolean; audiobooksOnly: boolean; epubsAllowScriptedContent: boolean; hideSingleBookSeries: boolean; onlyShowLaterBooksInContinueSeries: boolean; podcastSearchRegion: string; markAsFinishedWhen: string; markAsFinishedValue: string | number }
  const emit = (patch: Partial<Fields>) => {
    const f: Fields = { useSquareBookCovers, enableWatcher, skipMatchingMediaWithAsin, skipMatchingMediaWithIsbn, audiobooksOnly, epubsAllowScriptedContent, hideSingleBookSeries, onlyShowLaterBooksInContinueSeries, podcastSearchRegion, markAsFinishedWhen, markAsFinishedValue, ...patch }
    onUpdate({
      settings: {
        coverAspectRatio: f.useSquareBookCovers ? Constants.BookCoverAspectRatio.SQUARE : Constants.BookCoverAspectRatio.STANDARD,
        disableWatcher: !f.enableWatcher,
        skipMatchingMediaWithAsin: !!f.skipMatchingMediaWithAsin,
        skipMatchingMediaWithIsbn: !!f.skipMatchingMediaWithIsbn,
        audiobooksOnly: !!f.audiobooksOnly,
        epubsAllowScriptedContent: !!f.epubsAllowScriptedContent,
        hideSingleBookSeries: !!f.hideSingleBookSeries,
        onlyShowLaterBooksInContinueSeries: !!f.onlyShowLaterBooksInContinueSeries,
        podcastSearchRegion: f.podcastSearchRegion,
        markAsFinishedTimeRemaining: f.markAsFinishedWhen === 'timeRemaining' ? Number(f.markAsFinishedValue) : null,
        markAsFinishedPercentComplete: f.markAsFinishedWhen === 'percentComplete' ? Number(f.markAsFinishedValue) : null
      } as never
    })
  }

  const toggle =
    <K extends keyof Fields>(key: K, set: (v: Fields[K]) => void) =>
    (v: Fields[K]) => {
      set(v)
      emit({ [key]: v } as Partial<Fields>)
    }

  const row = (visible: boolean, control: React.ReactNode, label: React.ReactNode) =>
    visible && (
      <div className="p-2 w-full md:w-1/2">
        <div className="flex items-center">
          {control}
          {label}
        </div>
      </div>
    )

  return (
    <div className="w-full h-full px-1 md:px-4 py-1 mb-4">
      <div className="flex flex-wrap">
        <div className="flex items-center p-2 w-full md:w-1/2">
          <ToggleSwitch value={useSquareBookCovers} size="sm" onChange={toggle('useSquareBookCovers', setUseSquareBookCovers)} />
          <InfoLabel text={strings.LabelSettingsSquareBookCovers} help={strings.LabelSettingsSquareBookCoversHelp} />
        </div>
        <div className="p-2 w-full md:w-1/2">
          <div className="flex items-center">
            {!globalWatcherDisabled ? <ToggleSwitch value={enableWatcher} size="sm" onChange={toggle('enableWatcher', setEnableWatcher)} /> : <ToggleSwitch disabled size="sm" value={false} onChange={() => {}} />}
            <p className="pl-4 text-sm">{strings.LabelSettingsEnableWatcherForLibrary}</p>
          </div>
          {globalWatcherDisabled && <p className="text-xs text-warning">*{strings.MessageWatcherIsDisabledGlobally}</p>}
        </div>
        {isBookLibrary && (
          <div className="flex items-center p-2 w-full md:w-1/2">
            <ToggleSwitch value={audiobooksOnly} size="sm" onChange={toggle('audiobooksOnly', setAudiobooksOnly)} />
            <InfoLabel text={strings.LabelSettingsAudiobooksOnly} help={strings.LabelSettingsAudiobooksOnlyHelp} />
          </div>
        )}
        {row(isBookLibrary, <ToggleSwitch value={skipMatchingMediaWithAsin} size="sm" onChange={toggle('skipMatchingMediaWithAsin', setSkipAsin)} />, <p className="pl-4 text-sm">{strings.LabelSettingsSkipMatchingBooksWithASIN}</p>)}
        {row(isBookLibrary, <ToggleSwitch value={skipMatchingMediaWithIsbn} size="sm" onChange={toggle('skipMatchingMediaWithIsbn', setSkipIsbn)} />, <p className="pl-4 text-sm">{strings.LabelSettingsSkipMatchingBooksWithISBN}</p>)}
        {row(isBookLibrary, <ToggleSwitch value={hideSingleBookSeries} size="sm" onChange={toggle('hideSingleBookSeries', setHideSingleBookSeries)} />, <InfoLabel text={strings.LabelSettingsHideSingleBookSeries} help={strings.LabelSettingsHideSingleBookSeriesHelp} />)}
        {row(isBookLibrary, <ToggleSwitch value={onlyShowLaterBooksInContinueSeries} size="sm" onChange={toggle('onlyShowLaterBooksInContinueSeries', setOnlyLater)} />, <InfoLabel text={strings.LabelSettingsOnlyShowLaterBooksInContinueSeries} help={strings.LabelSettingsOnlyShowLaterBooksInContinueSeriesHelp} />)}
        {row(isBookLibrary, <ToggleSwitch value={epubsAllowScriptedContent} size="sm" onChange={toggle('epubsAllowScriptedContent', setEpubsScripted)} />, <InfoLabel text={strings.LabelSettingsEpubsAllowScriptedContent} help={strings.LabelSettingsEpubsAllowScriptedContentHelp} />)}
        {isPodcastLibrary && (
          <div className="p-2 w-full md:w-1/2">
            <Dropdown label={strings.LabelPodcastSearchRegion} value={podcastSearchRegion} items={podcastSearchRegionOptions} small className="max-w-72" menuMaxHeight="200px" onChange={(v) => toggle('podcastSearchRegion', setPodcastSearchRegion)(String(v))} />
          </div>
        )}
        <div className="p-2 w-full flex items-center space-x-2 flex-wrap">
          <div>
            <Dropdown
              value={markAsFinishedWhen}
              items={[
                { text: strings.LabelSettingsLibraryMarkAsFinishedTimeRemaining, value: 'timeRemaining' },
                { text: strings.LabelSettingsLibraryMarkAsFinishedPercentComplete, value: 'percentComplete' }
              ]}
              label={strings.LabelSettingsLibraryMarkAsFinishedWhen}
              small
              className="w-72 min-w-72 text-sm"
              menuMaxHeight="200px"
              onChange={(v) => {
                const when = v as 'timeRemaining' | 'percentComplete'
                const value = when === 'percentComplete' && Number(markAsFinishedValue) > 100 ? 100 : markAsFinishedValue
                setMarkAsFinishedWhen(when)
                setMarkAsFinishedValue(value)
                emit({ markAsFinishedWhen: when, markAsFinishedValue: value })
              }}
            />
          </div>
          <div className="w-16">
            <div>
              <label className="px-1 text-sm font-semibold"></label>
              <div className="relative">
                <TextInput
                  value={markAsFinishedValue}
                  type="number"
                  noSpinner
                  customInputClass="pr-5"
                  onChange={(v) => {
                    setMarkAsFinishedValue(v)
                    emit({ markAsFinishedValue: v })
                  }}
                />
                <div className="absolute top-0 bottom-0 right-4 flex items-center">{markAsFinishedWhen === 'timeRemaining' ? '' : '%'}</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
