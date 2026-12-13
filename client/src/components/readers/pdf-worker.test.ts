import { readFileSync } from 'node:fs'
import { pdfjs } from 'react-pdf'
import { expect, test } from 'vitest'

// public/pdfjs holds a copy of react-pdf's pdfjs-dist worker; pdf.js refuses a worker of another version at runtime.
test('the copied pdf.js worker matches the pdf.js version react-pdf uses', () => {
  const worker = readFileSync('public/pdfjs/pdf.worker.min.mjs', 'utf8') // vitest runs from client/
  expect(pdfjs.version).toMatch(/^\d+\.\d+\.\d+$/)
  // The worker's API version check: `apiVersion:o}=e,l="<version>";if(o!==l)throw`.
  expect(worker).toMatch(new RegExp(`apiVersion:\\w+\\}=\\w+,\\w+="${pdfjs.version.replaceAll('.', '\\.')}";if\\(`))
})
