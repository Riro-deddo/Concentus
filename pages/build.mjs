// This target has no server, local API or desktop dependencies. Do not copy
// the root public directory, user files, or the browser launcher's dist.
import { build } from 'vite'
import { fileURLToPath } from 'node:url'

await build({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: './',
  configFile: false,
  publicDir: false,
  build: {
    outDir: fileURLToPath(new URL('../dist/pages/', import.meta.url)),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    target: 'es2022',
  },
})
