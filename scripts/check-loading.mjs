// Check what ships to the browser, including any chunks Vite preloads via static imports.
// No files written: npm test must work without replacing a running workspace's dist/.
import assert from 'node:assert/strict'
import { basename } from 'node:path'
import { build } from 'vite'

const result = await build({ logLevel: 'error', build: { write: false } })
const { output } = Array.isArray(result) ? result[0] : result
const chunks = output.filter((item) => item.type === 'chunk')
const files = new Map(chunks.map((chunk) => [chunk.fileName, chunk]))
const entry = chunks.find((chunk) => chunk.isEntry && basename(chunk.facadeModuleId) === 'index.html')
assert.ok(entry, 'Missing app entry')

function staticGraph(start) {
  const graph = new Set([start])
  for (const chunk of graph)
    for (const file of chunk.imports) {
      const dependency = files.get(file)
      if (dependency) graph.add(dependency)
    }
  return [...graph]
}

const initial = staticGraph(entry)
const dictionary = chunks.find((chunk) =>
  chunk.moduleIds.some((id) => id.endsWith('/shared/system-messages.mjs')),
)
assert.ok(
  dictionary?.isDynamicEntry && !initial.includes(dictionary),
  'English system messages must stay on demand',
)
const initialBytes = initial.reduce((n, chunk) => n + Buffer.byteLength(chunk.code), 0)
assert.ok(initialBytes < 450_000, `Initial JS is ${initialBytes} bytes including dependencies`)
// Reused by the workflow editor and the composer. Budget validation and the
// single-model description stay immediate, the collaboration form does not.
for (const feature of ['TaskControls', 'FollowUpContext']) {
  const chunk = chunks.find(
    (item) => item.isDynamicEntry && basename(item.facadeModuleId) === feature + '.tsx',
  )
  assert.ok(chunk && !initial.includes(chunk), `${feature} should load on demand`)
}
const views = [
  'Connections',
  'ApiSettings',
  'Guide',
  'History',
  'FlowEditor',
  'Results',
  'AnswerDiff',
  'Workspace',
  'Board',
  'Materials',
  'TaskBoard',
  'LocalStoragePanel',
  'HealthPanel',
  'ModelEditor',
  'FollowUp',
  'RunReview',
  'ModelPicker',
  'SettingsPanel',
  'PrivacyCenter',
  'PendingWorkPanel',
  'QuoteDialog',
  'TaskDialogs',
  'SidebarHistory',
  'TaskDesk',
  'TaskList',
]
for (const view of views) {
  const chunk = chunks.find((item) => item.isDynamicEntry && basename(item.facadeModuleId) === view + '.tsx')
  assert.ok(chunk && !initial.includes(chunk), `${view} should load on demand`)
  const graph = staticGraph(chunk)
  for (const other of views) {
    if (other === view) continue
    assert.ok(
      !graph.some((item) => item.moduleIds.some((id) => basename(id) === other + '.tsx')),
      `Opening ${view} should not load ${other}`,
    )
  }
}
console.log(`Initial JS ${initialBytes} bytes. ${views.length} independent lazy features verified.`)
