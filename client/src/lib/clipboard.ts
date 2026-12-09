/** Legacy `$copyToClipboard`: resolves `true` on success, `false` when the Clipboard API refuses. */
export function copyToClipboard(str: string): Promise<boolean> {
  if (navigator.clipboard) {
    return navigator.clipboard.writeText(str).then(
      () => true,
      (err: unknown) => {
        console.error('Clipboard copy failed', err) // never log the text: it can be an API key or token
        return false
      }
    )
  }
  const el = document.createElement('textarea')
  el.value = str
  el.setAttribute('readonly', '')
  el.style.position = 'absolute'
  el.style.left = '-9999px'
  document.body.appendChild(el)
  el.select()
  document.execCommand('copy')
  document.body.removeChild(el)
  return Promise.resolve(true)
}
