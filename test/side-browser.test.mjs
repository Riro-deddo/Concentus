import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const read = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8')

test('the header toggle and both desktop hosts agree on the side browser address', async () => {
  const address = 'https://side-browser.concentus.invalid/'
  for (const path of ['src/data.ts', 'desktop/windows/Concentus.cs', 'desktop/macos/main.swift'])
    assert.equal((await read(path)).split(address).length, 2, path)
  assert.match(await read('src/Web.tsx'), /sideBrowser \+ '\?open='/)
  assert.match(await read('desktop/windows/build.ps1'), /Browser\.cs/)
  assert.match(await read('desktop/macos/build.sh'), /Browser\.swift/)
})
