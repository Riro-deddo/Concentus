import { readdirSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { defineConfig } from 'vite'

// Some upstream SVG titles name another product or omit the publisher's casing.
const names = new Map(
  Object.entries({
    aws: 'Amazon',
    xai: 'xAI',
    microsoft: 'Microsoft',
    upstage: 'Upstage',
    xiaomimimo: 'Xiaomi',
    ling: 'inclusionAI',
    zhipu: '智谱 · Z.ai',
    stepfun: 'StepFun',
    minimax: 'MiniMax',
    thinkingmachines: 'Thinking Machines',
    nexagi: 'Nex AGI',
    kt: 'KT',
    ricursiveai: 'ricursiveAI',
    radixark: 'RadixArk',
    prismml: 'PrismML',
    particleai: 'Particle AI',
    tngtech: 'TNG Technology',
    sao10k: 'Sao10K',
    thedrummer: 'TheDrummer',
    nvidia: 'NVIDIA',
    inferencenet: 'Inference.net',
    scaledown: 'ScaleDown',
    juice: 'MagicPath',
  }),
)

// Build a local, fixed lookup table. User and catalog strings never become asset URLs.
function publisherIcons() {
  const entries = new Map()
  const lobe = '@lobehub/icons-static-svg/icons/'
  for (const file of readdirSync('node_modules/' + lobe)) {
    const match = /^([a-z0-9]+)(-color)?\.svg$/.exec(file)
    if (!match) continue
    const key = match[1]
    if (!match[2] && entries.has(key)) continue
    const svg = readFileSync('node_modules/' + lobe + file, 'utf8')
    const name = svg.match(/<title>([^<]+)<\/title>/)?.[1] || key
    entries.set(key, { name, mono: !match[2], path: lobe + file })
  }
  for (const file of readdirSync('src/publishers')) {
    const match = /^([a-z0-9-]+?)(-mono)?\.(svg|png|webp)$/.exec(file)
    if (!match) continue
    const name = match[1].replace(/-/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase())
    entries.set(match[1].replace(/-/g, ''), {
      name,
      mono: !!match[2],
      path: '/src/publishers/' + file,
    })
  }
  entries.set('subq', { name: 'Subquadratic', mono: false, path: '/src/subq.svg' })
  return [...entries]
}

// The common local clients need just four publishers on first paint.
// Keep the full catalog on demand even when a model is already selected.
const launcherBrands = new Set(['openai', 'anthropic', 'google', 'qwen'])

export default defineConfig({
  // Embed only URLs in the lookup tables. The browser fetches a logo when it is rendered.
  build: { assetsInlineLimit: 0 },
  plugins: [
    {
      name: 'defer-english-dictionary',
      apply: 'build',
      enforce: 'pre',
      resolveId(id, importer) {
        if (
          id === './system-messages.mjs' &&
          importer?.replaceAll('\\', '/').endsWith('/shared/language.mjs')
        )
          return this.resolve('/src/deferredMessages.ts', importer, { skipSelf: true })
      },
    },
    {
      // The OCR runtime, trained models and PDF worker have no CDN fallback.
      // Stable paths use the local server's default no-store policy.
      name: 'attachment-readers',
      apply: 'build',
      buildStart() {
        const asset = (file, source) => this.emitFile({ type: 'asset', fileName: 'assets/' + file, source })
        const pdf = 'node_modules/pdfjs-dist/'
        asset('pdfText.js', readFileSync(pdf + 'legacy/build/pdf.worker.min.mjs'))
        for (const name of readdirSync(pdf + 'cmaps'))
          if (/^[\w-]+\.bcmap$/.test(name)) asset(name, readFileSync(pdf + 'cmaps/' + name))
        asset('ocrText.js', readFileSync('src/ocrText.js'))
        asset('ocrCore.js', readFileSync('node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js'))
        for (const lang of ['eng', 'chi_sim']) {
          const folder = 'node_modules/@tesseract.js-data/' + lang + '/4.0.0_best_int/'
          asset(lang + '.traineddata', gunzipSync(readFileSync(folder + lang + '.traineddata.gz')))
        }
      },
    },
    {
      name: 'publisher-icons',
      resolveId(id) {
        if (id === 'virtual:publisher-icons' || id === 'virtual:launcher-icons') return '\0' + id
      },
      load(id) {
        const launcher = id === '\0virtual:launcher-icons'
        if (!launcher && id !== '\0virtual:publisher-icons') return
        const icons = publisherIcons().filter(([key]) => !launcher || launcherBrands.has(key))
        if (!launcher)
          this.emitFile({
            type: 'asset',
            fileName: 'publishers.json',
            source: JSON.stringify(icons.map(([key]) => key)),
          })
        const imports = icons.map(([, icon], i) => 'import u' + i + ' from ' + JSON.stringify(icon.path))
        const rows = icons.map(
          ([key, { name, mono }], i) =>
            `[${JSON.stringify(key)}, { name: ${JSON.stringify(names.get(key) ?? name)}, mono: ${mono}, src: u${i} }]`,
        )
        return imports.join('\n') + '\nexport default new Map([' + rows.join(',') + '])'
      },
    },
  ],
})
