/**
 * Links to other sites open in a new tab, so that they do not stop playback (upstream #4560). One listener instead of a
 * change to every place that renders HTML from the server (show notes, descriptions, changelog, login message).
 * Called once, from `main.tsx`; the browser reads `target` after the click handlers ran.
 */
export function openExternalLinksInNewTab(): void {
  document.addEventListener(
    'click',
    (e) => {
      const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href]') : null
      // Links inside the rich text editor are its content, not navigation.
      if (!link || link.isContentEditable || !/^https?:$/.test(link.protocol) || link.origin === location.origin) return
      link.target = '_blank'
      link.relList.add('noopener')
    },
    true
  )
}
