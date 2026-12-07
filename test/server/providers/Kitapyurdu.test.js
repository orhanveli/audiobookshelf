const Kitapyurdu = require('../../../server/providers/Kitapyurdu')
const { expect } = require('chai')

describe('Kitapyurdu', () => {
  let kitapyurdu

  beforeEach(() => {
    kitapyurdu = new Kitapyurdu()
  })

  describe('parseSearchResults', () => {
    const card = (id, author) => `<div class="ky-product-labels" data-list-variant-element>
      <a class="ky-product-title" href="https://www.kitapyurdu.com/kitap/cemile/${id}.html?filter_name=cemile&amp;s_token=abc">Cemile</a>
      <span class="ky-product-author"><a href="https://www.kitapyurdu.com/yazar/x/1.html"> ${author}</a></span>
      <div class="ky-product-rating"></div>`
    const html = card(1, 'Orhan Kemal') + card(2, 'Cengiz Aytmatov') + card(2, 'Cengiz Aytmatov') + card(3, 'Cemre Birand')

    it('should return unique product urls without query string, in page order', () => {
      expect(kitapyurdu.parseSearchResults(html)).to.deep.equal(['https://www.kitapyurdu.com/kitap/cemile/1.html', 'https://www.kitapyurdu.com/kitap/cemile/2.html', 'https://www.kitapyurdu.com/kitap/cemile/3.html'])
    })

    it('should move cards matching the author to the front (Turkish case-insensitive)', () => {
      expect(kitapyurdu.parseSearchResults(html, 'CENGİZ AYTMATOV')[0]).to.equal('https://www.kitapyurdu.com/kitap/cemile/2.html')
    })

    it('should cap results at 5', () => {
      const many = [1, 2, 3, 4, 5, 6, 7].map((id) => card(id, 'A')).join('')
      expect(kitapyurdu.parseSearchResults(many)).to.have.length(5)
    })
  })

  describe('parseProductPage', () => {
    const html = `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},{"@type":"Product","name":"Öğretmen Duyşen","sku":"45016",
      "image":"https://img.kitapyurdu.com/v1/getImage/fn:40444/wi:800/wh:440cf22ff","description":"Kısa açıklama...","brand":{"@type":"Brand","name":"DA YAYINLARI"},"gtin13":"9789756571132"}]}</script>
      <div class="ky-pd-heading__authors">
        <a class="ky-pd-heading__author" href="https://www.kitapyurdu.com/yazar/cengiz-aytmatov/607.html">
          Cengiz Aytmatov,  </a>
        <a class="ky-pd-heading__author" href="https://www.kitapyurdu.com/yazar/orhan-kemal/6912.html"> Orhan Kemal </a>
        <a class="ky-pd-heading__author " href="https://www.kitapyurdu.com/yayinevi/da-yayinlari/869.html"> DA YAYINLARI </a>
      </div>
      <span class="ky-pd-about__description">
        <span class="ky-pd-about__description-content">Uzun <em>açıklama</em>.<br/> </span>
      </span>
      <span class="ky-pd-attributes__label">Yayın Tarihi:</span>
      <span class="ky-pd-attributes__value"> 14.03.2002 </span>
      <span class="ky-pd-attributes__label">ISBN:</span>
      <span class="ky-pd-attributes__value"> 9756571136 </span>
      <span class="ky-pd-attributes__label">Dil:</span>
      <span class="ky-pd-attributes__value"> TÜRKÇE </span>`

    it('should combine JSON-LD and page attributes', () => {
      expect(kitapyurdu.parseProductPage(html)).to.deep.equal({
        id: '45016',
        title: 'Öğretmen Duyşen',
        subtitle: null,
        author: 'Cengiz Aytmatov, Orhan Kemal',
        publisher: 'DA YAYINLARI',
        publishedYear: '2002',
        description: 'Uzun <em>açıklama</em>.<br/>',
        cover: 'https://img.kitapyurdu.com/v1/getImage/fn:40444/wi:800/wh:440cf22ff',
        isbn: '9789756571132',
        language: 'Türkçe',
        genres: null
      })
    })

    it('should return null when page has no Product data', () => {
      expect(kitapyurdu.parseProductPage('<html></html>')).to.be.null
    })
  })
})
