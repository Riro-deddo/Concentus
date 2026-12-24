import { test } from 'node:test'
import assert from 'node:assert/strict'
import { packHistory, unpackHistory } from '../shared/history-archive.mjs'
const sample = Array.from({ length: 3 }, (_, i) => ({ id: 'm' + i, prompt: '讨论😀\n"'.repeat(210) + i }))
test('small backups remain readable and old exports can still be imported', async () => {
  const old = new Blob([JSON.stringify({ format: 'concentus-history-v1', runs: sample })])
  assert.deepEqual(await unpackHistory(old), sample)
  const packed = await packHistory(sample)
  assert.deepEqual(JSON.parse(await packed.blob.text()).runs, sample)
  assert.deepEqual(await unpackHistory(packed.blob), sample)
})
test('bounded volumes preserve UTF-8 and reject truncated, reordered or corrupted bodies', async () => {
  const { blob, volumes } = await packHistory(sample, 1024)
  assert.ok(volumes > 1)
  assert.deepEqual(JSON.parse(await blob.text()).runs, sample)
  assert.deepEqual(await unpackHistory(blob), sample)
  const text = await blob.text()
  for (const data of [
    blob.slice(0, -1),
    new Blob([text.replace('讨论', '记录')]),
    new Blob([text.replace('m1', 'm0')]),
    new Blob([text, 'x']),
  ])
    await assert.rejects(unpackHistory(data))
})
test('invalid and empty history packages fail atomically', async () => {
  for (const obj of [
    {},
    { format: 'concentus-history-v1', runs: [] },
    { format: 'concentus-history-v2', runs: [{}] },
  ])
    await assert.rejects(unpackHistory(new Blob([JSON.stringify(obj)])))
})
