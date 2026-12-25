// Scheduled availability check. Do not fetch component contents into memory
// or install anything. Full-file digest validation happens on each native host.
import catalog from '../server/client-packages.json' with { type: 'json' }
import { getFile } from '../server/update-download.mjs'
import { setTimeout as pause } from 'node:timers/promises'

async function check(asset) {
  for (let n = 0; n < 3; n++) {
    try {
      const response = await getFile(asset.url, AbortSignal.timeout(20000), fetch, asset.bytes - 1, true)
      const length = response.headers.get('content-length')
      const range = response.headers.get('content-range')
      await response.body?.cancel()
      if (
        response.status === 206 &&
        range === 'bytes ' + (asset.bytes - 1) + '-' + (asset.bytes - 1) + '/' + asset.bytes
      )
        return 'range'
      if (response.status === 200 && Number(length) === asset.bytes) return 'full-only'
      return 'unexpected size or range'
    } catch (error) {
      if (
        n === 2 ||
        !['dns', 'connect', 'timeout', 'upstream', 'throttled'].includes(error.issue) ||
        error.retryAfter > 60000
      )
        return 'failed (' + (error.issue || 'unavailable') + ')'
      await pause(Math.max(1500 * (n + 1), error.retryAfter || 0))
    }
  }
}

const seen = new Map()
for (const [group, entries] of Object.entries(catalog)) {
  for (const [id, asset] of Object.entries(entries)) {
    if (!seen.has(asset.url)) seen.set(asset.url, await check(asset))
    const result = seen.get(asset.url)
    console.log(group + '/' + id, result)
    if (!['full-only', 'range'].includes(result)) process.exitCode = 1
  }
}
