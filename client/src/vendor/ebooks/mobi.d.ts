// Types for the vendored legacy `assets/ebooks/mobi.js` beside this file.
export default class MobiFile {
  constructor(data: ArrayBuffer)
  /** Resolves with the book's `<html>` element (outside Electron). */
  render(isElectron?: boolean): Promise<HTMLElement>
}
