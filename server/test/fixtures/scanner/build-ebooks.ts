// Writes the ebook and comic fixtures into a directory at test time.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'

/** A zip with every entry deflated. Names are written as given, `../` included. */
export function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name)
    const data = Buffer.from(text)
    const packed = deflateRawSync(data)
    // From "version needed" to "extra length": the 26 bytes both headers share.
    const shared = Buffer.alloc(26)
    shared.writeUInt16LE(20, 0)
    shared.writeUInt16LE(8, 4)
    shared.writeUInt16LE(0x21, 8) // 1980-01-01
    shared.writeUInt32LE(Bun.hash.crc32(data), 10)
    shared.writeUInt32LE(packed.length, 14)
    shared.writeUInt32LE(data.length, 18)
    shared.writeUInt16LE(nameBytes.length, 22)
    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), shared, nameBytes, packed])
    const tail = Buffer.alloc(14) // comment length, disk, attributes, then the local header's offset
    tail.writeUInt32LE(offset, 10)
    central.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), shared, tail, nameBytes]))
    locals.push(local)
    offset += local.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 'latin1')
  end.writeUInt16LE(central.length, 8)
  end.writeUInt16LE(central.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

const container = (opfPath: string) => `<?xml version="1.0"?><container><rootfiles><rootfile full-path="${opfPath}" media-type="application/oebps-package+xml"/></rootfiles></container>`
const opf = (meta: string, items: string) =>
  `<?xml version="1.0"?><package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Epub Title</dc:title><dc:creator opf:role="aut">Ann Author</dc:creator><dc:description>&lt;p&gt;Text&lt;script&gt;alert(1)&lt;/script&gt;&lt;/p&gt;</dc:description>${meta}</metadata><manifest>${items}</manifest></package>`
const epub = (meta: string, items: string) => zip({ mimetype: 'application/epub+zip', 'META-INF/container.xml': container('OEBPS/content.opf'), 'OEBPS/content.opf': opf(meta, items), 'OEBPS/img/first.jpg': 'first image', 'OEBPS/img/cover.jpg': 'cover image' })

const FIRST = '<item id="i1" href="img/first.jpg" media-type="image/jpeg"/>'

// RAR 4 archives with stored entries, made once by hand (no free tool writes RAR).
// ComicInfo.xml, pages/ (a directory), pages/10.jpg "cbr page 10", pages/2.jpg "cbr page 2"
const COMIC_CBR = 'UmFyIRoHAM+QcwAADQAAAAAAAABliXQAgC0AdgAAAHYAAAADVlIZ6gAAIQAUMA0ApIEAAENvbWljSW5mby54bWw8P3htbCB2ZXJzaW9uPSIxLjAiPz48Q29taWNJbmZvPjxTZXJpZXM+UmFyIFNlcmllczwvU2VyaWVzPjxOdW1iZXI+NzwvTnVtYmVyPjxTdW1tYXJ5PkZyb20gYSBjYnI8L1N1bW1hcnk+PC9Db21pY0luZm8+qil04IAlAAAAAAAAAAAAAwAAAAAAACEAFDAFAO1BAABwYWdlc9KodACALAALAAAACwAAAAPbzWOAAAAhABQwDACkgQAAcGFnZXMvMTAuanBnY2JyIHBhZ2UgMTDXTXQAgCsACgAAAAoAAAADOTHJkAAAIQAUMAsApIEAAHBhZ2VzLzIuanBnY2JyIHBhZ2UgMsQ9ewBABwA='
// ../evil.jpg "evil", a/../../evil2.jpg "evil2"
const EVIL_CBR = 'UmFyIRoHAM+QcwAADQAAAAAAAADgZXQAgCsABAAAAAQAAAADUjH7jQAAIQAUMAsApIEAAC4uL2V2aWwuanBnZXZpbNUpdACAMQAFAAAABQAAAAPkdT2fAAAhABQwEQCkgQAAYS8uLi8uLi9ldmlsMi5qcGdldmlsMsQ9ewBABwA='
// x/a/../b.jpg "odd": unrar writes it as b.jpg, its header name sanitizes to x/b.jpg
const ODD_CBR = 'UmFyIRoHAM+QcwAADQAAAAAAAADM63QAgCwAAwAAAAMAAAAD7V6E9wAAIQAUMAwApIEAAHgvYS8uLi9iLmpwZ29kZMQ9ewBABwA='

const FILES: Record<string, string | Buffer> = {
  // The three ways legacy finds a cover: the cover meta's id, the cover-image property, the first image.
  'book.epub': epub('<meta name="cover" content="c1"/>', `${FIRST}<item id="c1" href="img/cover.jpg" media-type="image/jpeg"/>`),
  'cover-property.epub': epub('', `${FIRST}<item id="c1" href="img/cover.jpg" media-type="image/jpeg" properties="svg cover-image"/>`),
  'first-image.epub': epub('<meta name="cover" content="missing"/>', `<item id="t" href="text.xhtml" media-type="application/xhtml+xml"/>${FIRST}`),
  'no-cover.epub': epub('', '<item id="t" href="text.xhtml" media-type="application/xhtml+xml"/>'),
  'missing-cover-file.epub': epub('', '<item id="i" href="img/gone.jpg" media-type="image/jpeg"/>'),
  'no-container.epub': zip({ mimetype: 'application/epub+zip' }),
  'no-rootfile.epub': zip({ 'META-INF/container.xml': '<container><rootfiles/></container>' }),
  'no-opf.epub': zip({ 'META-INF/container.xml': container('gone.opf') }),
  'bad-opf.epub': zip({ 'META-INF/container.xml': container('content.opf'), 'content.opf': '<package></package>' }),
  'not-a-zip.epub': 'this is not a zip',

  'comic.cbz': zip({
    'pages/10.jpg': 'page 10',
    'pages/2.jpg': 'page 2',
    'ComicInfo.xml': '<?xml version="1.0"?><ComicInfo><Series> Zip Series </Series><Number>3</Number><Summary>A summary</Summary></ComicInfo>'
  }),
  'no-number.cbz': zip({ 'ComicInfo.xml': '<ComicInfo><Series>Zip Series</Series></ComicInfo>', '1.PNG': 'png' }),
  'no-info.cbz': zip({ 'notes.txt': 'no image, no info' }),
  'not-comic-info.cbz': zip({ 'ComicInfo.xml': '<Other/>', '1.webp': 'webp' }),
  'bad-info.cbz': zip({ 'ComicInfo.xml': '<ComicInfo><Series a="1">Attributes</Series></ComicInfo>', '1.webp': 'webp' }),
  'evil.cbz': zip({ '../evil.jpg': 'evil' }),
  'not-a-zip.cbz': 'this is not a zip',

  'comic.cbr': Buffer.from(COMIC_CBR, 'base64'),
  'evil.cbr': Buffer.from(EVIL_CBR, 'base64'),
  'odd.cbr': Buffer.from(ODD_CBR, 'base64'),
  'bad-header.cbr': 'this is not a rar'
}

export const EBOOK_FIXTURES = Object.keys(FILES)

export function buildEbooks(dir: string): void {
  for (const [name, data] of Object.entries(FILES)) writeFileSync(join(dir, name), data)
}
