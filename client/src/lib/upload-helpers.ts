// Port of legacy `mixins/uploadHelpers.js`: turns a drop or a file picker selection into upload items.
import { Constants } from './constants'

export type UploadFileType = keyof typeof Constants.SupportedFileTypes
/** Null while no library is selected (legacy then treats the drop like a non-book library). */
export type UploadMediaType = 'book' | 'podcast' | null

/** A picked or dropped `File`, tagged like legacy (`file.filepath`, `file.filetype`). */
export type UploadFile = File & { filepath?: string; filetype?: UploadFileType | false }

export interface UploadItem {
  index: number
  title: string
  /** Books only. */
  author?: string
  series?: string
  itemFiles: UploadFile[]
  otherFiles: UploadFile[]
  ignoredFiles: UploadFile[]
  /** Picker items: the directory the item files share. */
  path?: string
}

export type UploadItemsResult = { items: UploadItem[]; ignoredFiles: UploadFile[] } | { error: string }

interface TreeDir {
  isDirectory: true
  dirname: string
  path: string
  items: TreeNode[]
}
type TreeNode = TreeDir | UploadFile
type ItemFiles = Pick<UploadItem, 'itemFiles' | 'otherFiles' | 'ignoredFiles'> & { path?: string }

const isDir = (n: TreeNode): n is TreeDir => 'isDirectory' in n && n.isDirectory === true

// Node `path.posix` (legacy used the `path` browser polyfill) for the cases uploads hit.
function extname(name: string): string {
  const i = name.lastIndexOf('.')
  if (i <= 0 || /^\.+$/.test(name)) return ''
  return name.slice(i)
}

function basename(name: string, ext: string): string {
  return ext && name.endsWith(ext) ? name.slice(0, -ext.length) : name
}

function dirname(path: string): string {
  if (!path) return '.'
  const hasRoot = path.startsWith('/')
  let end = -1
  let matchedSlash = true
  for (let i = path.length - 1; i >= 1; --i) {
    if (path[i] === '/') {
      if (!matchedSlash) {
        end = i
        break
      }
    } else {
      matchedSlash = false
    }
  }
  if (end === -1) return hasRoot ? '/' : '.'
  if (hasRoot && end === 1) return '//'
  return path.slice(0, end)
}

/** Node `path.posix.join`: non-empty parts joined with `/`, then `.`, `..` and repeated slashes resolved. */
export function joinPath(...parts: string[]): string {
  const path = parts.filter((p) => p !== '').join('/')
  if (!path) return '.'
  const isAbsolute = path.startsWith('/')
  const out: string[] = []
  for (const seg of path.split('/')) {
    if (!seg || seg === '.') continue
    if (seg !== '..') out.push(seg)
    else if (out.length && out[out.length - 1] !== '..') out.pop()
    else if (!isAbsolute) out.push('..')
  }
  let res = out.join('/')
  if (!res && !isAbsolute) res = '.'
  if (res && path.endsWith('/')) res += '/'
  return (isAbsolute ? '/' : '') + res
}

/** The `Constants.SupportedFileTypes` group of the lower-cased extension, or `false`. */
export function checkFileType(filename: string): UploadFileType | false {
  let ext = extname(filename)
  if (!ext) return false
  if (ext.startsWith('.')) ext = ext.slice(1)
  ext = ext.toLowerCase()
  for (const filetype of Object.keys(Constants.SupportedFileTypes) as UploadFileType[]) {
    if ((Constants.SupportedFileTypes[filetype] as readonly string[]).includes(ext)) return filetype
  }
  return false
}

function filterItemFiles(files: TreeNode[], mediaType: UploadMediaType): ItemFiles {
  const itemFiles: UploadFile[] = []
  const otherFiles: UploadFile[] = []
  const ignoredFiles: UploadFile[] = []
  for (const file of files as UploadFile[]) {
    if (!file.filetype) ignoredFiles.push(file)
    else if (file.filetype === 'audio' || (file.filetype === 'ebook' && mediaType === 'book')) itemFiles.push(file)
    else otherFiles.push(file)
  }
  return { itemFiles, otherFiles, ignoredFiles }
}

function itemFromTreeItems(items: TreeNode[], mediaType: UploadMediaType): ItemFiles[] {
  const { itemFiles, otherFiles, ignoredFiles } = filterItemFiles(items, mediaType)
  // Legacy: without media files, the other files are ignored too.
  if (!itemFiles.length) return [{ itemFiles, otherFiles: [], ignoredFiles: ignoredFiles.concat(otherFiles) }]
  return [{ itemFiles, otherFiles, ignoredFiles }]
}

// Legacy: files beside sub-folders are dropped silently (neither items nor ignored).
function traverseForItem(folder: { items: TreeNode[] }, mediaType: UploadMediaType): ItemFiles[] {
  if (!folder.items.some(isDir)) return itemFromTreeItems(folder.items, mediaType)
  return folder.items.filter(isDir).flatMap((dir) => traverseForItem(dir, mediaType))
}

function fileTreeToItems(filetree: TreeNode[], mediaType: UploadMediaType): { items: ItemFiles[]; ignoredFiles: UploadFile[] } {
  if (filetree.some(isDir)) {
    // Multi-item drop: files at the root are ignored
    return { items: traverseForItem({ items: filetree.filter(isDir) }, mediaType), ignoredFiles: filetree.filter((f) => !isDir(f)) as UploadFile[] }
  }
  const files = filetree as UploadFile[]
  if (files.some((f) => f.filetype !== 'audio') || mediaType !== 'book') {
    // Single item drop
    return { items: itemFromTreeItems(files, mediaType), ignoredFiles: [] }
  }
  // Only audio files dropped so treat each one as an audiobook
  return { items: files.map((audioFile) => ({ itemFiles: [audioFile], otherFiles: [], ignoredFiles: [] })), ignoredFiles: [] }
}

function tagFile(file: File, filepath: string): UploadFile {
  return Object.assign(file, { filepath, filetype: checkFileType(file.name) })
}

/** Legacy `getFilesDropped`: walks the dropped entries into a tree; file paths start at `/`. */
function getFilesDropped(dataTransferItems: ArrayLike<DataTransferItem>): Promise<TreeNode[]> {
  const treemap: { path: string; items: TreeNode[] } = { path: '/', items: [] }

  function traverse(item: FileSystemEntry | null, currtreemap: { path: string; items: TreeNode[] }): Promise<unknown> {
    return new Promise((resolve) => {
      if (item?.isFile) {
        ;(item as FileSystemFileEntry).file((file) => {
          currtreemap.items.push(tagFile(file, currtreemap.path + file.name))
          resolve(file)
        })
      } else if (item?.isDirectory) {
        const dirReader = (item as FileSystemDirectoryEntry).createReader()
        const newtreemap: TreeDir = { isDirectory: true, dirname: item.name, path: currtreemap.path + item.name + '/', items: [] }
        currtreemap.items.push(newtreemap)
        const entriesPromises: Promise<unknown>[] = []
        // readEntries returns 100 items max, continue calling readEntries until empty
        const readEntries = () => {
          dirReader.readEntries((entries) => {
            if (entries.length > 0) {
              for (const entr of entries) entriesPromises.push(traverse(entr, newtreemap))
              readEntries()
            } else {
              resolve(Promise.all(entriesPromises))
            }
          })
        }
        readEntries()
      } else {
        // Legacy assumed a file or a directory and never settled otherwise.
        resolve(null)
      }
    })
  }

  return Promise.all(Array.from(dataTransferItems, (it) => traverse(it.webkitGetAsEntry(), treemap))).then(() => treemap.items)
}

function cleanBook(book: ItemFiles, index: number): UploadItem {
  const audiobook: UploadItem = { index, title: '', author: '', series: '', ...book }
  const firstBookFile = book.itemFiles[0]
  if (!firstBookFile.filepath) return audiobook // No path

  const dirs = dirname(firstBookFile.filepath)
    .split('/')
    .filter((d) => !!d && d !== '.')
  if (dirs.length) {
    audiobook.title = dirs.pop()!
    if (dirs.length > 1) audiobook.series = dirs.pop()!
    if (dirs.length) audiobook.author = dirs.pop()!
  } else {
    // Use file basename as title
    audiobook.title = basename(firstBookFile.name, extname(firstBookFile.name))
  }
  return audiobook
}

function cleanPodcast(item: ItemFiles, index: number): UploadItem {
  const podcast: UploadItem = { index, title: '', ...item }
  const firstAudioFile = podcast.itemFiles[0]
  if (!firstAudioFile.filepath) return podcast // No path
  const dirs = dirname(firstAudioFile.filepath)
    .split('/')
    .filter((d) => !!d && d !== '.')
  podcast.title = dirs.length ? (dirs.length > 1 ? dirs[1] : dirs[0]) : basename(firstAudioFile.name, extname(firstAudioFile.name))
  return podcast
}

const cleanItem = (item: ItemFiles, mediaType: UploadMediaType, index: number) => (mediaType === 'podcast' ? cleanPodcast(item, index) : cleanBook(item, index))

/** Legacy `getItemsFromDataTransferItems` (drag and drop). */
export async function getItemsFromDrop(dataTransferItems: ArrayLike<DataTransferItem>, mediaType: UploadMediaType): Promise<UploadItemsResult> {
  const files = await getFilesDropped(dataTransferItems)
  if (!files.length) return { error: 'No files found ' }

  const itemData = fileTreeToItems(files, mediaType)
  if (!itemData.items.length && !itemData.ignoredFiles.length) return { error: 'Invalid file drop' }

  let ignoredFiles = itemData.ignoredFiles
  let index = 1
  const items = itemData.items
    .filter((ab) => {
      if (!ab.itemFiles.length) ignoredFiles = ignoredFiles.concat(ab.otherFiles, ab.ignoredFiles)
      return ab.itemFiles.length
    })
    .map((ab) => cleanItem(ab, mediaType, index++))
  return { items, ignoredFiles }
}

/** Legacy `getItemsFromFilelist` (file or folder picker): groups by the `webkitRelativePath` directory. */
export function getItemsFromPicker(filelist: File[], mediaType: UploadMediaType): { items: UploadItem[]; ignoredFiles: UploadFile[] } {
  const ignoredFiles: UploadFile[] = []
  const otherFiles: UploadFile[] = []
  const itemMap: Record<string, ItemFiles & { path: string }> = {}

  for (const f of filelist) {
    const filetype = checkFileType(f.name)
    if (!filetype) {
      ignoredFiles.push(f)
      continue
    }
    const file = Object.assign(f, { filetype, filepath: f.webkitRelativePath || f.name }) as UploadFile & { filepath: string }
    if (filetype === 'audio' || (filetype === 'ebook' && mediaType === 'book')) {
      let dir = dirname(file.filepath)
      if (dir === '.') dir = ''
      itemMap[dir] ??= { path: dir, ignoredFiles: [], itemFiles: [], otherFiles: [] }
      itemMap[dir].itemFiles.push(file)
    } else {
      otherFiles.push(file)
    }
  }

  for (const file of otherFiles) {
    const dir = dirname(file.filepath!)
    // Legacy prefix match: `a/b2` also matches the item at `a/b`.
    const findItem = Object.values(itemMap).find((b) => dir.startsWith(b.path))
    if (findItem) findItem.otherFiles.push(file)
    else ignoredFiles.push(file)
  }

  let index = 1
  const root = itemMap['']
  // If book media type and all files are audio files then treat each one as an audiobook
  if (root && !otherFiles.length && mediaType === 'book' && !root.itemFiles.some((f) => f.filetype !== 'audio')) {
    return { items: root.itemFiles.map((audioFile) => cleanItem({ itemFiles: [audioFile], otherFiles: [], ignoredFiles: [] }, mediaType, index++)), ignoredFiles }
  }
  return { items: Object.values(itemMap).map((i) => cleanItem(i, mediaType, index++)), ignoredFiles }
}
