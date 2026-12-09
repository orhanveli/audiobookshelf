import { useEffect, useImperativeHandle, useRef } from 'react'
import { apiFetch } from '@/lib/http'
import defaultCss from '@/vendor/ebooks/basic'
import HtmlParser from '@/vendor/ebooks/htmlParser'
import MobiParser from '@/vendor/ebooks/mobi'
import { ebookPath, type ReaderProps } from './Reader'

const isElement = (obj: unknown): obj is HTMLElement => !!(obj && (obj as Node).nodeType === 1)

/** Legacy `handleIFrameHeight`: grows the iframe to its content, then trims it to the last element 500 ms later. */
function handleIFrameHeight(iFrame: HTMLIFrameElement): void {
  const doc = iFrame.contentWindow!.document
  const body = doc.body
  const html = doc.documentElement
  iFrame.height = String(Math.max(body.scrollHeight, body.offsetHeight, html.clientHeight, html.scrollHeight, html.offsetHeight) * 2)

  setTimeout(() => {
    const lastchild = body.lastElementChild
    const lastEle = body.lastChild
    const itemAs = body.querySelectorAll('a')
    const itemPs = body.querySelectorAll('p')
    const lastItemA = itemAs[itemAs.length - 1]
    const lastItemP = itemPs[itemPs.length - 1]
    let lastItem: HTMLElement | undefined
    if (isElement(lastItemA) && isElement(lastItemP)) {
      lastItem = lastItemA.clientHeight + lastItemA.offsetTop > lastItemP.clientHeight + lastItemP.offsetTop ? lastItemA : lastItemP
    }

    if (!lastchild && !lastItem && !lastEle) return
    if (lastEle?.nodeType === 3 && !lastchild && !lastItem) return

    let nodeHeight = 0
    if (lastEle?.nodeType === 3) {
      const range = document.createRange()
      range.selectNodeContents(lastEle)
      const rect = range.getBoundingClientRect()
      if (rect) nodeHeight = rect.bottom - rect.top
    }
    const lastChildHeight = isElement(lastchild) ? lastchild.clientHeight + lastchild.offsetTop : 0
    const lastEleHeight = isElement(lastEle) ? lastEle.clientHeight + lastEle.offsetTop : 0
    const lastItemHeight = isElement(lastItem) ? lastItem.clientHeight + lastItem.offsetTop : 0
    iFrame.height = String(Math.max(lastChildHeight, lastEleHeight, lastItemHeight) + 100 + nodeHeight)
  }, 500)
}

/**
 * Legacy `readers/MobiReader.vue`: the vendored mobi parser renders the book into an iframe; no progress, no paging.
 * The iframe is sandboxed without `allow-scripts`, so handlers inside the book's HTML do not run (legacy ran them).
 */
export function MobiReader({ libraryItem, fileId, ref }: ReaderProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null)

  // No paging in the mobi reader (legacy had no `next`/`prev`; hotkeys and swipes did nothing).
  useImperativeHandle(ref, () => ({ next: () => {}, prev: () => {} }))

  useEffect(() => {
    let cancelled = false
    const initMobi = async () => {
      const buffer = await apiFetch<ArrayBuffer>(ebookPath(libraryItem.id, fileId), { responseType: 'arraybuffer' })
      const mobiFile = new MobiParser(buffer)
      const content = await mobiFile.render()
      const htmlParser = new HtmlParser(new DOMParser().parseFromString(content.outerHTML, 'text/html'))
      const anchoredDoc = htmlParser.getAnchoredDoc()

      const iFrame = iframeRef.current
      const doc = iFrame?.contentDocument
      if (cancelled || !iFrame || !doc) return
      doc.body.innerHTML = anchoredDoc.documentElement.outerHTML

      // Add css
      const style = doc.createElement('style')
      style.id = 'default-style'
      style.textContent = defaultCss
      doc.head.appendChild(style)

      handleIFrameHeight(iFrame)
    }
    initMobi().catch((error: unknown) => console.error('MobiReader.initMobi failed:', error))
    return () => {
      cancelled = true
    }
    // Loaded once per item/file like legacy's `mounted`; the parent remounts on a new item.
  }, [])

  return (
    <div className="w-full h-full">
      <div className="h-full max-h-full w-full">
        <div className="ebook-viewer absolute overflow-y-scroll left-0 right-0 top-16 w-full max-w-4xl m-auto z-10 border border-black/20 shadow-md bg-white">
          <iframe ref={iframeRef} title="html-viewer" width="100%" sandbox="allow-same-origin" />
        </div>
      </div>
    </div>
  )
}
