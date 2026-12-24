// trix 2 ships no typings: the part of its API the client uses.
declare module 'trix' {
  export interface TrixEditor {
    loadHTML(html: string): void
    setSelectedRange(range: number | [number, number]): void
  }
  export interface TrixAttachment {
    remove(): void
  }
  export interface TrixEditorElement extends HTMLElement {
    editor: TrixEditor
    value: string
  }
  export interface TrixAttachmentEvent extends Event {
    attachment: TrixAttachment
  }
  const Trix: unknown
  export default Trix
}
