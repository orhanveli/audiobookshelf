const DR = require('../../../server/providers/DR')
const { expect } = require('chai')

describe('DR', () => {
  let dr

  beforeEach(() => {
    dr = new DR()
  })

  describe('parseSearchResults', () => {
    it('should return unique book paths in page order, capped at 5', () => {
      const links = ['1', '2', '2', '3', '4', '5', '6'].map((n) => `<a href='/kitap/book-${n}/urunno=000${n}' class=js-search-prd-item>`)
      const html = `<a href="/muzik/album/urunno=999">${links.join('')}`
      expect(dr.parseSearchResults(html)).to.deep.equal(['/kitap/book-1/urunno=0001', '/kitap/book-2/urunno=0002', '/kitap/book-3/urunno=0003', '/kitap/book-4/urunno=0004', '/kitap/book-5/urunno=0005'])
    })
  })

  describe('parseProductPage', () => {
    // Raw newline inside the description string, as D&R serves it
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"BreadcrumbList"}</script>
<script type="application/ld+json">[
  {"@type": ["Product", "Book"], "datePublished": "2016", "image": ["https://i.dr.com.tr/cache/600x600-0/originals/0000000686193-1.jpg"],
  "inLanguage": "Turkish", "sku": "0000000686193", "gtin13": "9786051553900", "name": "Cemile",
  "description":"İlk satır.
İkinci satır.Sayfa Sayısı: 80Baskı Yılı: 2016Dili: TürkçeYayınevi: Ötüken Neşriyat",
  "author": {"@type":"Person","name":"Cengiz Aytmatov"}, "publisher": {"@type":"Organization","name":"Ötüken Neşriyat"}},
  {"@type": "WebPage"}
]</script>`

    it('should parse the Book JSON-LD', () => {
      expect(dr.parseProductPage(html)).to.deep.equal({
        id: '0000000686193',
        title: 'Cemile',
        subtitle: null,
        author: 'Cengiz Aytmatov',
        publisher: 'Ötüken Neşriyat',
        publishedYear: '2016',
        description: 'İlk satır. İkinci satır.',
        cover: 'https://i.dr.com.tr/cache/600x600-0/originals/0000000686193-1.jpg',
        isbn: '9786051553900',
        language: 'Turkish',
        genres: null
      })
    })

    it('should join multiple authors', () => {
      const result = dr.cleanResult({ name: 'X', author: [{ name: 'A' }, { name: 'B' }] })
      expect(result.author).to.equal('A, B')
    })

    it('should return null when page has no Book data', () => {
      expect(dr.parseProductPage('<html></html>')).to.be.null
    })
  })
})
