import { expect, test } from 'vitest'
import { xmlToJson } from './xml'

const comicInfo = `<?xml version="1.0" encoding="utf-8"?>
<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Title>The First Issue</Title>
  <Number>1</Number>
  <Writer lang="en">A &amp; B</Writer>
  <Notes />
  <Pages>
    <Page Image="0" Type="FrontCover" />
    <Page Image="1" />
  </Pages>
</ComicInfo>`

test('the fields of a ComicInfo.xml, in order, on one line or on many', () => {
  const fields = { Title: 'The First Issue', Number: '1', Writer: 'A & B', Notes: null }
  expect(xmlToJson(comicInfo)).toEqual(fields)
  expect(Object.keys(xmlToJson(comicInfo))).toEqual(Object.keys(fields))
  expect(xmlToJson(comicInfo.replace(/\n\s*/g, ''))).toEqual(fields)
})

test('a field with elements in it is an object; a text of several lines is kept', () => {
  expect(xmlToJson('<a><b><c>1</c><d>2</d></b><e>x\ny</e></a>')).toEqual({ b: { c: '1', d: '2' }, e: 'x\ny' })
})

test('white space before the XML declaration does not matter', () => {
  expect(xmlToJson('\n <?xml version="1.0"?><a><b>1</b></a>')).toEqual({ b: '1' })
})

test('something that is not XML has no fields', () => {
  for (const text of ['', 'plain text', '<a><b>1</a>']) expect(xmlToJson(text)).toEqual({})
})

// CodeQL js/redos: the pattern legacy reads this with takes hours for a few dozen characters. A comic's author writes this file.
test('a hostile file is read at once', () => {
  const start = performance.now()
  for (const text of ['<' + ' '.repeat(40), '<a' + ' '.repeat(40) + '<', '< '.repeat(20000), '<a '.repeat(20000)]) expect(xmlToJson(text)).toEqual({})
  expect(performance.now() - start).toBeLessThan(2000)
})
