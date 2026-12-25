// Exercise the shipped chunks through the application's real local HTTP
// service and CSP. All inputs are disposable and no provider is connected.
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtemp, readdir, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { zipSync, strToU8 } = require('fflate')
const { chromium } = require('playwright-core')

function pdf() {
  const body = 'BT /F1 18 Tf 20 70 Td (Offline PDF) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 220 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + body.length + ' >>\nstream\n' + body + '\nendstream',
  ]
  let data = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = data.length
    data += i + 1 + ' 0 obj\n' + object + '\nendobj\n'
    return String(offset).padStart(10, '0') + ' 00000 n \n'
  })
  const start = data.length
  return (
    data +
    'xref\n0 6\n0000000000 65535 f \n' +
    offsets.join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' +
    start +
    '\n%%EOF\n'
  )
}

function office(parts) {
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, data]) => [name, strToU8(data)])))
}

async function check() {
  const { createApp } = await import('../server/http.mjs')
  const dir = join(__dirname, '..', 'dist', 'assets')
  const chunk = (await readdir(dir)).find((name) => /^extractAttachment-[\w-]+\.js$/.test(name))
  assert.ok(chunk, 'Attachment parsing should stay in its own lazy chunk')
  const dataDir = await mkdtemp(join(tmpdir(), 'Concentus attachments '))
  const app = createApp({ discover: async () => [] }, undefined, { dataDir })
  let browser
  try {
    app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    const base = 'http://127.0.0.1:' + app.address().port + '/'
    browser = await chromium.launch({ channel: 'chrome' })
    const page = await browser.newPage({ locale: 'en-US', serviceWorkers: 'block' })
    const unexpected = []
    const loaded = []
    page.on('pageerror', (error) => unexpected.push(error.message))
    await page.route('**/*', async (route) => {
      const req = route.request()
      if (req.url().startsWith(base) && req.method() === 'GET') {
        loaded.push(req.url())
        return route.continue()
      }
      unexpected.push(req.method() + ' unexpected request')
      return route.abort()
    })
    const pagePolicy = (await page.goto(base)).headers()['content-security-policy']
    assert.ok(pagePolicy && !pagePolicy.includes('unsafe-eval'))
    assert.equal(
      loaded.some((path) => path.endsWith('/' + chunk)),
      false,
    )
    await page.evaluate(async (chunk) => {
      const entry = await import('/assets/' + chunk)
      const methods = Object.values(entry).filter((method) => typeof method === 'function')
      if (methods.length !== 1) throw Error('Unexpected attachment entry points')
      window.read = methods[0]
    }, chunk)
    async function read(name, source) {
      return page.evaluate(
        async ({ name, encoded }) => {
          const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
          return window.read(new File([bytes], name))
        },
        { name, encoded: Buffer.from(source).toString('base64') },
      )
    }
    assert.equal(await read('note.txt', '简体中文\nExcel'), '简体中文\nExcel')
    await assert.rejects(read('invalid.csv', [255, 255, 0]), /UTF-8/)
    await assert.rejects(read('large.log', 'a'.repeat(200001)), /200,000/)
    assert.equal(
      loaded.some((path) => /\/assets\/(ocr|pdfText|officeText)/.test(path)),
      false,
    )

    const doc =
      '<w:document xmlns:w="urn:word"><w:body><w:p>' +
      '<w:r><w:t>你好 &amp; hello</w:t></w:r><w:del><w:t>deleted</w:t></w:del>' +
      '<w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r></w:p></w:body></w:document>'
    assert.equal(await read('note.docx', office({ 'word/document.xml': doc })), '你好 & hello')
    await assert.rejects(
      read('macros.docx', office({ 'word/document.xml': doc, 'word/vbaProject.bin': 'x' })),
      /Macros/,
    )
    await assert.rejects(read('dtd.docx', office({ 'word/document.xml': '<!DOCTYPE doc>' + doc })), /Office/)
    await assert.rejects(
      read(
        'too-long.docx',
        office({
          'word/document.xml': doc.replace('你好', 'x'.repeat(200001)),
        }),
      ),
      /200,000/,
    )

    const table = office({
      'xl/workbook.xml':
        '<workbook xmlns:r="urn:rel"><sheets><sheet name="表格" r:id="r1"/>' +
        '<sheet name="hidden" r:id="r2" state="hidden"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData><row><c t="s" r="A1"><v>0</v></c>' +
        '<c r="B1"><f>SUM(A1)</f><v>3</v></c><c t="inlineStr" r="D1"><is><t>OK</t></is></c></row>' +
        '<row hidden="1"><c r="A2"><v>private</v></c></row></sheetData></worksheet>',
      'xl/sharedStrings.xml': '<sst><si><t>姓名</t></si><si><t>private</t></si></sst>',
      'xl/worksheets/sheet2.xml':
        '<worksheet><sheetData><row><c><v>private</v></c></row></sheetData></worksheet>',
    })
    assert.equal(await read('book.xlsx', table), '[表格]\n姓名\t3\t\tOK')
    assert.equal(await read('example.pdf', pdf()), 'Offline PDF')
    await assert.rejects(read('invalid.pdf', 'not PDF'), /PDF/)
    assert.equal(
      loaded.some((path) => /ocrText/i.test(path)),
      false,
    )

    const recognized = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 540
      canvas.height = 120
      const context = canvas.getContext('2d')
      context.fillStyle = 'white'
      context.fillRect(0, 0, 540, 120)
      context.fillStyle = 'black'
      context.font = 'bold 54px Arial, sans-serif'
      context.fillText('WELCOME 2026', 20, 80)
      const result = []
      for (const kind of ['png', 'jpeg', 'webp']) {
        const image = await new Promise((resolve) => canvas.toBlob(resolve, 'image/' + kind))
        result.push(await window.read(new File([image], 'screen.' + kind)))
      }
      return result
    })
    for (const text of recognized) assert.match(text.replace(/\s/g, ''), /WELCOME2026/i)
    const large = Buffer.alloc(24)
    large.write('89504e470d0a1a0a0000000d49484452', 0, 'hex')
    large.writeUInt32BE(20000, 16)
    large.writeUInt32BE(20000, 20)
    await assert.rejects(read('large.png', large), /8192/)
    assert.deepEqual(unexpected, [])
    console.log(
      'PASS local attachments: UTF-8, PDF, DOCX, XLSX, offline PNG/JPEG/WebP OCR, size and privacy checks',
    )
  } finally {
    await browser?.close()
    app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
}

check().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
