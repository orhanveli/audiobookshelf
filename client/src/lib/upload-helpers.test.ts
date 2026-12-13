import { describe, expect, it } from 'vitest'
import { checkFileType, getItemsFromDrop, getItemsFromPicker, joinPath, type UploadItem } from './upload-helpers'

// Fake `FileSystemEntry` trees, as `DataTransferItem.webkitGetAsEntry()` returns them.
type Tree = { [name: string]: Tree | number }

function fileEntry(name: string, size: number) {
  return { isFile: true, isDirectory: false, name, file: (cb: (f: File) => void) => setTimeout(() => cb(new File([new Uint8Array(size)], name))) }
}

function entry(name: string, node: Tree | number): unknown {
  if (typeof node === 'number') return fileEntry(name, node)
  const children = Object.entries(node).map(([n, c]) => entry(n, c))
  return {
    isFile: false,
    isDirectory: true,
    name,
    // readEntries hands out at most 100 entries per call, then [] (legacy keeps calling until empty).
    createReader: () => {
      let done = false
      return { readEntries: (cb: (e: unknown[]) => void) => setTimeout(() => cb(done ? [] : ((done = true), children))) }
    }
  }
}

const drop = (tree: Tree) => Object.entries(tree).map(([n, c]) => ({ webkitGetAsEntry: () => entry(n, c) })) as unknown as DataTransferItem[]

function picked(path: string, size = 1): File {
  const file = new File([new Uint8Array(size)], path.split('/').pop()!)
  Object.defineProperty(file, 'webkitRelativePath', { value: path.includes('/') ? path : '' })
  return file
}

const summary = (items: UploadItem[]) => items.map((i) => ({ index: i.index, title: i.title, author: i.author, series: i.series, itemFiles: i.itemFiles.map((f) => f.filepath).sort(), otherFiles: i.otherFiles.map((f) => f.filepath).sort(), ignoredFiles: i.ignoredFiles.map((f) => f.filepath).sort() })).sort((a, b) => a.title.localeCompare(b.title))
const names = (files: { name: string }[]) => files.map((f) => f.name).sort()

describe('checkFileType', () => {
  it('maps the lower-cased extension to its Constants.SupportedFileTypes group, else false', () => {
    expect(checkFileType('a.MP3')).toBe('audio')
    expect(checkFileType('b.epub')).toBe('ebook')
    expect(checkFileType('cover.jpg')).toBe('image')
    expect(checkFileType('meta.opf')).toBe('metadata')
    expect(checkFileType('readme.md')).toBe(false)
    expect(checkFileType('noext')).toBe(false)
    expect(checkFileType('.mp3')).toBe(false)
    expect(checkFileType('trailing.')).toBe(false)
  })
})

describe('joinPath (Node path.posix.join)', () => {
  it('joins non-empty parts and normalises', () => {
    expect(joinPath('Author', '', 'Title')).toBe('Author/Title')
    expect(joinPath('/audiobooks/', 'A/B')).toBe('/audiobooks/A/B')
    expect(joinPath('/audiobooks', '../x')).toBe('/x')
    expect(joinPath('a', '..', '..', 'b')).toBe('../b')
    expect(joinPath('', '')).toBe('.')
    expect(joinPath('a/')).toBe('a/')
  })
})

describe('getItemsFromDrop (legacy getItemsFromDataTransferItems)', () => {
  it('a tree with multi-item folders: one item per leaf folder, title/series/author from the last three path segments', async () => {
    const res = await getItemsFromDrop(drop({ 'Author A': { 'Series S': { 'Book One': { '01.mp3': 10, 'cover.jpg': 5, 'notes.md': 1 } }, 'Book Two': { 'b.m4b': 3 } }, 'Author B': { 'Only Pics': { 'x.png': 1 } }, 'loose.txt': 2 }), 'book')
    if ('error' in res) throw new Error(res.error)
    expect(summary(res.items)).toEqual([
      { index: expect.any(Number), title: 'Book One', author: 'Author A', series: 'Series S', itemFiles: ['/Author A/Series S/Book One/01.mp3'], otherFiles: ['/Author A/Series S/Book One/cover.jpg'], ignoredFiles: ['/Author A/Series S/Book One/notes.md'] },
      { index: expect.any(Number), title: 'Book Two', author: 'Author A', series: '', itemFiles: ['/Author A/Book Two/b.m4b'], otherFiles: [], ignoredFiles: [] }
    ])
    expect(res.items.map((i) => i.index).sort()).toEqual([1, 2])
    // Root files of a multi-item drop and the files of a folder without media are ignored.
    expect(names(res.ignoredFiles)).toEqual(['loose.txt', 'x.png'])
  })

  it('a single item (files only, not all audio): one item titled from the first media file name', async () => {
    const res = await getItemsFromDrop(drop({ 'Track 1.mp3': 4, 'book.epub': 2, 'cover.jpg': 1, 'x.zzz': 1 }), 'book')
    if ('error' in res) throw new Error(res.error)
    expect(res.items).toHaveLength(1)
    const [item] = res.items
    expect(item.index).toBe(1)
    expect(item.title).toBe(item.itemFiles[0].name.replace(/\.[^.]+$/, ''))
    expect([item.author, item.series]).toEqual(['', ''])
    expect(names(item.itemFiles)).toEqual(['Track 1.mp3', 'book.epub'])
    expect(names(item.otherFiles)).toEqual(['cover.jpg'])
    expect(names(item.ignoredFiles)).toEqual(['x.zzz'])
    expect(res.ignoredFiles).toEqual([])
  })

  it('loose audio files in a book library: one item per file', async () => {
    const res = await getItemsFromDrop(drop({ 'a.mp3': 1, 'b.m4a': 1 }), 'book')
    if ('error' in res) throw new Error(res.error)
    expect(summary(res.items).map((i) => [i.title, i.itemFiles])).toEqual([
      ['a', ['/a.mp3']],
      ['b', ['/b.m4a']]
    ])
  })

  it('podcast: title is dirs[1] || dirs[0]; an ebook is not an item file', async () => {
    const res = await getItemsFromDrop(drop({ Shows: { 'My Pod': { 'ep1.mp3': 1, 'e.epub': 1 } }, Solo: { 'ep.mp3': 1 } }), 'podcast')
    if ('error' in res) throw new Error(res.error)
    expect(summary(res.items).map((i) => [i.title, i.author, i.series, i.itemFiles, i.otherFiles])).toEqual([
      ['My Pod', undefined, undefined, ['/Shows/My Pod/ep1.mp3'], ['/Shows/My Pod/e.epub']],
      ['Solo', undefined, undefined, ['/Solo/ep.mp3'], []]
    ])
  })

  it('loose audio files in a podcast library: one item', async () => {
    const res = await getItemsFromDrop(drop({ 'a.mp3': 1, 'b.mp3': 1 }), 'podcast')
    if ('error' in res) throw new Error(res.error)
    expect(res.items).toHaveLength(1)
    expect(names(res.items[0].itemFiles)).toEqual(['a.mp3', 'b.mp3'])
  })

  it('only unsupported files: no items, every file ignored', async () => {
    const res = await getItemsFromDrop(drop({ Dir: { Sub: { 'a.zzz': 1 } } }), 'book')
    if ('error' in res) throw new Error(res.error)
    expect(res.items).toEqual([])
    expect(names(res.ignoredFiles)).toEqual(['a.zzz'])
  })

  it('an empty drop is an error; an empty folder gives no items', async () => {
    expect(await getItemsFromDrop([], 'book')).toEqual({ error: 'No files found ' })
    expect(await getItemsFromDrop(drop({ Empty: {} }), 'book')).toEqual({ items: [], ignoredFiles: [] })
  })
})

describe('getItemsFromPicker (legacy getItemsFromFilelist)', () => {
  it('folder picker: groups by the webkitRelativePath directory; other files join the item whose folder they are under', () => {
    const files = [picked('Lib/Author/Series/Title/01.mp3'), picked('Lib/Author/Series/Title/02.mp3'), picked('Lib/Author/Series/Title/cover.jpg'), picked('Lib/Author/Other/b.m4b'), picked('Lib/stray.jpg'), picked('Lib/Author/Series/Title/x.zzz')]
    const res = getItemsFromPicker(files, 'book')
    expect(summary(res.items)).toEqual([
      { index: 2, title: 'Other', author: 'Lib', series: 'Author', itemFiles: ['Lib/Author/Other/b.m4b'], otherFiles: [], ignoredFiles: [] },
      { index: 1, title: 'Title', author: 'Author', series: 'Series', itemFiles: ['Lib/Author/Series/Title/01.mp3', 'Lib/Author/Series/Title/02.mp3'], otherFiles: ['Lib/Author/Series/Title/cover.jpg'], ignoredFiles: [] }
    ])
    expect(names(res.ignoredFiles)).toEqual(['stray.jpg', 'x.zzz'])
  })

  it('file picker with only audio files in a book library: one item per file, titled from the file name', () => {
    const res = getItemsFromPicker([picked('a.mp3'), picked('b.flac')], 'book')
    expect(res.items.map((i) => [i.index, i.title, i.itemFiles.length])).toEqual([
      [1, 'a', 1],
      [2, 'b', 1]
    ])
  })

  it('file picker with audio and a cover: one item; podcast picker titles from the folder', () => {
    const res = getItemsFromPicker([picked('a.mp3'), picked('cover.jpg')], 'book')
    expect(res.items.map((i) => [i.title, i.itemFiles.length, i.otherFiles.length])).toEqual([['a', 1, 1]])
    const pod = getItemsFromPicker([picked('Shows/Pod/ep.mp3'), picked('Shows/Pod/e.epub')], 'podcast')
    expect(pod.items.map((i) => [i.title, i.otherFiles.map((f) => f.name)])).toEqual([['Pod', ['e.epub']]])
  })
})
