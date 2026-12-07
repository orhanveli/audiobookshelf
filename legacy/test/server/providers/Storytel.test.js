const Storytel = require('../../../server/providers/Storytel')
const { expect } = require('chai')

describe('Storytel', () => {
  let storytel

  beforeEach(() => {
    storytel = new Storytel()
  })

  describe('cleanResult', () => {
    const item = {
      book: {
        name: 'Cehenneme Övgü',
        authorsAsString: 'Gündüz Vassaf',
        largeCover: '/images/320x320/0001660618.jpg',
        largeCoverE: '/images/e/320x320/0002116424.jpg',
        language: { name: 'Turkish' },
        series: [{ name: 'Some Series' }],
        seriesOrder: 2,
        abridged: 0
      },
      abook: {
        narratorAsString: 'Barış Özgenç',
        publisher: { name: 'İletişim Yayınları' },
        releaseDateFormat: '2020-06-15',
        description: 'desc',
        isbn: '9789750528392',
        length: 21275000
      },
      ebook: { isbn: '9789750512155', releaseDateFormat: '2020-12-25' }
    }

    it('should map an audiobook result', () => {
      const result = storytel.cleanResult(item)
      expect(result).to.include({
        title: 'Cehenneme Övgü',
        author: 'Gündüz Vassaf',
        narrator: 'Barış Özgenç',
        publisher: 'İletişim Yayınları',
        publishedYear: '2020',
        description: 'desc',
        cover: 'https://www.storytel.com/images/640x640/0001660618.jpg',
        isbn: '9789750528392',
        language: 'Turkish',
        duration: 355,
        abridged: false
      })
      expect(result.series).to.deep.equal([{ series: 'Some Series', sequence: '2' }])
    })

    it('should fall back to ebook data when there is no audiobook', () => {
      const result = storytel.cleanResult({ ...item, abook: null })
      expect(result.narrator).to.be.null
      expect(result.isbn).to.equal('9789750512155')
      expect(result.publishedYear).to.equal('2020')
      expect(result.cover).to.equal('https://www.storytel.com/images/e/640x640/0002116424.jpg')
      expect(result.duration).to.equal(0)
    })
  })

  describe('search', () => {
    it('should return empty array for unknown region', async () => {
      expect(await storytel.search('x', null, 'xx')).to.deep.equal([])
    })
  })
})
