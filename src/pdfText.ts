import { getDocument, PDFWorker } from 'pdfjs-dist/legacy/build/pdf.mjs'

// A separate worker per import allows a hard stop on malformed documents.
// No rendering, embedded files, scripts, external URLs or remote fonts.
export async function pdfText(buffer: ArrayBuffer, limit: number) {
  const port = new Worker('/assets/pdfText.js', { type: 'module' })
  const worker = PDFWorker.create({ port, verbosity: 0 })
  let timer: number | undefined
  const task = getDocument({
    data: buffer,
    worker,
    cMapUrl: location.origin + '/assets/',
    cMapPacked: true,
    disableFontFace: true,
    useSystemFonts: false,
    useWasm: false,
    disableWorkerRendering: true,
    verbosity: 0,
  })
  async function read() {
    const doc = await task.promise
    if (doc.numPages > 150) throw Error('pages')
    let text = ''
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const reader = page.streamTextContent().getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        for (const item of value.items) {
          if (!('str' in item)) continue
          text += item.str + (item.hasEOL ? '\n' : ' ')
          if (text.length > limit) throw Error('long')
        }
      }
      page.cleanup()
      text += '\n'
    }
    return text.trim()
  }
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(Error('timeout')), 30000)
        port.onerror = () => reject(Error('pdf'))
      }),
    ])
  } finally {
    clearTimeout(timer)
    // The caller owns the port. A pending parser must not delay termination.
    void task.destroy().catch(() => {})
    worker.destroy()
    port.terminate()
  }
}
