// Ports of legacy plugins/constants.js and the static lists of store/globals.js.

export const Constants = {
  SupportedFileTypes: {
    image: ['png', 'jpg', 'jpeg', 'webp'],
    audio: ['m4b', 'mp3', 'm4a', 'flac', 'opus', 'ogg', 'oga', 'mp4', 'aac', 'wma', 'aiff', 'aif', 'wav', 'webm', 'webma', 'mka', 'awb', 'caf', 'mpeg', 'mpg'],
    ebook: ['epub', 'pdf', 'mobi', 'azw3', 'cbr', 'cbz'],
    info: ['nfo'],
    text: ['txt'],
    metadata: ['opf', 'abs', 'xml', 'json']
  },
  DownloadStatus: { PENDING: 0, READY: 1, EXPIRED: 2, FAILED: 3 },
  BookCoverAspectRatio: { STANDARD: 0, SQUARE: 1 },
  BookshelfView: { STANDARD: 0, DETAIL: 1, AUTHOR: 2 },
  PlayMethod: { DIRECTPLAY: 0, DIRECTSTREAM: 1, TRANSCODE: 2, LOCAL: 3 },
  SleepTimerTypes: { COUNTDOWN: 'countdown', CHAPTER: 'chapter' }
} as const

/** Legacy keyCode → key name table used for hotkeys. */
export const KeyNames: Record<number, string> = {
  27: 'Escape',
  32: 'Space',
  37: 'ArrowLeft',
  38: 'ArrowUp',
  39: 'ArrowRight',
  40: 'ArrowDown',
  76: 'KeyL',
  77: 'KeyM'
}

export const Hotkeys = {
  AudioPlayer: {
    PLAY_PAUSE: 'Space',
    JUMP_FORWARD: 'ArrowRight',
    JUMP_BACKWARD: 'ArrowLeft',
    VOLUME_UP: 'ArrowUp',
    VOLUME_DOWN: 'ArrowDown',
    MUTE_UNMUTE: 'KeyM',
    SHOW_CHAPTERS: 'KeyL',
    INCREASE_PLAYBACK_RATE: 'Shift-ArrowUp',
    DECREASE_PLAYBACK_RATE: 'Shift-ArrowDown',
    CLOSE: 'Escape'
  },
  EReader: { NEXT_PAGE: 'ArrowRight', PREV_PAGE: 'ArrowLeft', CLOSE: 'Escape' },
  Modal: { NEXT_PAGE: 'ArrowRight', PREV_PAGE: 'ArrowLeft', CLOSE: 'Escape' }
} as const

type HotkeyGroups = typeof Hotkeys
// Mapped per group: indexing the union of groups would keep only the keys they share (`CLOSE`).
export type HotkeyName = { [G in keyof HotkeyGroups]: HotkeyGroups[G][keyof HotkeyGroups[G]] }[keyof HotkeyGroups]

export interface SelectOption<T = string> {
  text: string
  value: T
}

export const dateFormats: SelectOption[] = [
  { text: 'MM/DD/YYYY', value: 'MM/dd/yyyy' },
  { text: 'DD/MM/YYYY', value: 'dd/MM/yyyy' },
  { text: 'DD.MM.YYYY', value: 'dd.MM.yyyy' },
  { text: 'YYYY-MM-DD', value: 'yyyy-MM-dd' },
  { text: 'MMM do, yyyy', value: 'MMM do, yyyy' },
  { text: 'MMMM do, yyyy', value: 'MMMM do, yyyy' },
  { text: 'dd MMM yyyy', value: 'dd MMM yyyy' },
  { text: 'dd MMMM yyyy', value: 'dd MMMM yyyy' }
]

export const timeFormats: SelectOption[] = [
  { text: 'h:mma (am/pm)', value: 'h:mma' },
  { text: 'HH:mm (24-hour)', value: 'HH:mm' }
]

export const podcastTypes = [
  { text: 'Episodic', value: 'episodic', descriptionKey: 'LabelEpisodic' },
  { text: 'Serial', value: 'serial', descriptionKey: 'LabelSerial' }
] as const

export const episodeTypes = [
  { text: 'Full', value: 'full', descriptionKey: 'LabelFull' },
  { text: 'Trailer', value: 'trailer', descriptionKey: 'LabelTrailer' },
  { text: 'Bonus', value: 'bonus', descriptionKey: 'LabelBonus' }
] as const

export const libraryIcons = ['database', 'audiobookshelf', 'books-1', 'books-2', 'book-1', 'microphone-1', 'microphone-3', 'radio', 'podcast', 'rss', 'headphones', 'music', 'file-picture', 'rocket', 'power', 'star', 'heart'] as const
