import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('native upgrade checks keep historical fixtures and pin the previous patch on both platforms', async () => {
  const [windows, mac, { version }] = await Promise.all([
    readFile('desktop/windows/update-check.ps1', 'utf8'),
    readFile('desktop/macos/check.sh', 'utf8'),
    readFile('package.json', 'utf8').then(JSON.parse),
  ])
  const versions = version.split('.')
  const patch = Number(versions.pop())
  const previous = patch > 0 ? [versions.join('.') + '.' + (patch - 1)] : []
  const pinned = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1])
  const macPins = pinned(mac, /^previous_release ([\d.]+) [0-9a-f]{64}\s*$/gm)
  const windowsPins = pinned(
    windows,
    /Test-ConcentusPinnedUpdate @target -From '([\d.]+)' -Digest '[0-9a-f]{64}'/g,
  )
  const macRuns = mac.match(/^for previous in ([\d. ]+); do/m)?.[1].split(' ') ?? []
  for (const from of ['0.31.1', '0.33.11', ...previous]) {
    assert.ok(macPins.includes(from) && macRuns.includes(from), 'Missing macOS upgrade from ' + from)
    if (from !== '0.31.1') assert.ok(windowsPins.includes(from), 'Missing Windows upgrade from ' + from)
  }
})

if (process.platform === 'darwin') {
  test('only a busy temporary image is retried, at most twice, with separate outputs', async (t) => {
    const script = `
      set -euo pipefail
      source desktop/macos/fixture-image.sh
      attempts=0
      sleep() { echo "delay $1" >&2; }
      hdiutil() {
        attempts=$((attempts+1))
        echo "$attempts" >> "$stage/attempts"
        if (( attempts <= failCount )); then
          echo "hdiutil: create failed - $reason" >&2
          return 1
        fi
        shift "$(($#-1))"
        echo image > "$1"
      }
      create_fixture_image "$stage"
    `
    for (const [reason, failCount, expected] of [
      ['Resource busy', 2, 3],
      ['Resource busy', 3, 3],
      ['No space left on device', 3, 1],
    ]) {
      const stage = await mkdtemp(join(tmpdir(), 'Concentus update '))
      t.after(() => rm(stage, { recursive: true, force: true }))
      const result = spawnSync('/bin/bash', ['-c', script], {
        encoding: 'utf8',
        env: { ...process.env, stage, reason, failCount: String(failCount) },
      })
      assert.equal((await readFile(join(stage, 'attempts'), 'utf8')).trim().split('\n').length, expected)
      assert.equal(result.status, failCount < expected ? 0 : 1, result.stderr)
      if (result.status === 0) assert.equal(result.stdout.trim(), join(stage, 'broken-3.dmg'))
    }
  })
}
