import assert from 'node:assert/strict'
import test from 'node:test'
import { conversationRows, groupHistory, searchHistory } from '../shared/history-search.mjs'

test('sidebar links only direct follow-ups and keeps interrupted, branched and orphaned records reachable', () => {
  const root = { id: 'a', prompt: 'same' }
  const unrelated = { id: 'b', prompt: 'same' }
  const next = { id: 'c', thread: { parentId: 'a' } }
  const last = { id: 'd', thread: { parentId: 'c' } }
  const stopped = { id: 'e', thread: { parentId: 'd' }, interrupted: true }
  const branch = { id: 'f', thread: { parentId: 'c' } }
  const all = [stopped, last, branch, next, unrelated, root]
  const rows = conversationRows(all)
  assert.deepEqual([...rows.keys()], [stopped, last, branch, unrelated])
  assert.deepEqual(rows.get(last), [root, next, last])
  assert.deepEqual(conversationRows([last, root]).get(last), [last])
  const cycle = [
    { id: 'one', thread: { parentId: 'two' } },
    { id: 'two', thread: { parentId: 'one' } },
  ]
  assert.equal(new Set([...conversationRows(cycle).values()].flat()).size, 2)
})

test('history groups use local calendar days, keep row order and omit empty groups', () => {
  const now = new Date(2026, 0, 1, 1).getTime()
  const first = { time: now }
  const midnight = { time: new Date(2026, 0, 1).getTime() }
  const previous = { time: midnight.time - 1 }
  const yesterday = { time: new Date(2025, 11, 31).getTime() }
  const older = { time: yesterday.time - 1 }
  const runs = [first, midnight, previous, yesterday, older]
  assert.deepEqual(groupHistory(runs, now), [
    { label: '今天', runs: [first, midnight] },
    { label: '昨天', runs: [previous, yesterday] },
    { label: '更早', runs: [older] },
  ])
  assert.deepEqual(groupHistory([older], now), [{ label: '更早', runs: [older] }])
  assert.deepEqual(groupHistory([], now), [])
})

const a = {
  prompt: '整理书单',
  steps: [{ provider: 'codex', model: 'model-1' }],
  results: [{ output: '初稿' }, { output: 'x'.repeat(1500) + 'README.md' + 'y'.repeat(1500) }],
}
const b = {
  prompt: '修改文件',
  steps: [{ provider: 'ollama', model: 'local' }],
  results: [{ assignment: '检查拼写' }, { error: '文件缺失' }],
}
const find = (query) =>
  searchHistory([a, b], query, (run) => (run === a ? ['并行协作', '书目助手'] : ['单模型']))

test('search recognizes task text, model IDs, providers, modes and display names', () => {
  for (const query of [' 书单 ', 'MODEL-1', 'Codex', '并行协作', '书目助手']) {
    assert.deepEqual(find(query).matches, [a])
  }
  assert.deepEqual(find('  ').matches, [a, b])
  assert.deepEqual(find('.*').matches, [])
})

test('search covers reports, task assignments and failures and bounds result excerpts', () => {
  const { matches, excerpts } = find('readme.md')
  assert.deepEqual(matches, [a])
  assert.deepEqual(excerpts.get(a), { before: '…xxxxxxxx', match: 'README.md', after: 'y'.repeat(60) })
  assert.deepEqual(find('检查拼写').matches, [b])
  assert.deepEqual(find('文件缺失').matches, [b])
})
