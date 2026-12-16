/** Legacy `$downloadFile`: clicks a hidden link. */
export function downloadFile(url: string, filename: string | null = null, openInNewTab = false): void {
  const a = document.createElement('a')
  a.style.display = 'none'
  a.href = url
  if (filename) a.download = filename
  if (openInNewTab) a.target = '_blank'
  document.body.appendChild(a)
  a.click()
  setTimeout(() => a.remove())
}
