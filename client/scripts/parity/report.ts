export interface ReportRow {
  route: string
  viewport: string
  /** File names relative to the report. */
  legacy: string
  next: string
  diff: string
  mismatchedPixels: number
  totalPixels: number
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** A static page with legacy, new and diff images side by side for each route and viewport. */
export function renderReport(area: string, rows: ReportRow[]): string {
  const body = rows
    .map((r) => {
      const pct = ((r.mismatchedPixels / r.totalPixels) * 100).toFixed(2)
      const img = (src: string, label: string) => `<figure><figcaption>${label}</figcaption><a href="${escapeHtml(src)}"><img src="${escapeHtml(src)}" loading="lazy"></a></figure>`
      return `<section><h2>${escapeHtml(r.route)} · ${escapeHtml(r.viewport)} · ${pct}% differ</h2><div class="row">${img(r.legacy, 'legacy')}${img(r.next, 'new')}${img(r.diff, 'diff')}</div></section>`
    })
    .join('\n')
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Parity: ${escapeHtml(area)}</title>
<style>body{font-family:system-ui,sans-serif;background:#222;color:#eee;margin:16px}h2{font-size:15px}.row{display:flex;gap:8px}figure{margin:0;flex:1}figcaption{font-size:12px;color:#aaa}img{width:100%;border:1px solid #444}</style>
</head><body><h1>Parity: ${escapeHtml(area)}</h1>
${body}
</body></html>
`
}
