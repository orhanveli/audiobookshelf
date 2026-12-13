/** Full-page navigation (jsdom cannot do it, so tests spy on these). */
export const browser = {
  /** Legacy `location.reload()`. */
  reload(): void {
    window.location.reload()
  },
  /** Legacy `window.location.href = url`. */
  assign(url: string): void {
    window.location.href = url
  },
  /** Legacy `location.replace(url)`. */
  replace(url: string): void {
    window.location.replace(url)
  }
}
