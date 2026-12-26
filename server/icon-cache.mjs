import { mkdir, readFile, writeFile, rename, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { brandKey, publisherKey } from '../shared/publisher.mjs'
import { iconResolver } from './icon-sources.mjs'
import { readPublic } from './icon-https.mjs'
import { normalizeIcon } from './icon-image.mjs'

const day = 86_400_000
const maxEntries = 128
const maxChars = 3 * 1024 * 1024
const validOwner = /^[a-z0-9][a-z0-9._-]{0,63}$/
const dataURL = ({ bytes, type }) => 'data:' + type + ';base64,' + bytes.toString('base64')

// Only the validated, public directory can supply new publishers. No account
// models, prompts, API connection details, or arbitrary URLs cross this boundary.
function candidates(models, bundled) {
  const owners = new Map()
  for (const { id } of models) {
    const owner = id.split('/')[0].toLowerCase()
    const key = publisherKey({ router: id })
    if (!validOwner.test(owner) || !key || key !== brandKey(owner) || bundled.has(key)) continue
    // A collision between two independent IDs is not evidence of a common brand.
    owners.set(key, owners.has(key) && owners.get(key) !== owner ? null : owner)
  }
  return new Map([...owners].filter(([, owner]) => owner))
}

function restore(item, now) {
  if (
    !validOwner.test(item.owner) ||
    typeof item.owner !== 'string' ||
    !Number.isSafeInteger(item.next) ||
    item.next > now + 31 * day ||
    !Number.isInteger(item.failures) ||
    item.failures < 0 ||
    item.failures > 4
  )
    throw Error()
  const record = { owner: item.owner, next: item.next, failures: item.failures }
  if (item.src) {
    if (typeof item.host !== 'string' || !/^[a-z0-9.-]{1,253}$/.test(item.host)) throw Error()
    const parts = /^data:(image\/(?:png|svg\+xml));base64,([a-z0-9+/=]+)$/i.exec(item.src)
    if (!parts || parts[2].length > 175000) throw Error()
    record.src = dataURL(normalizeIcon(Buffer.from(parts[2], 'base64'), parts[1]))
    record.host = item.host
  }
  return record
}

export function createIconCache({
  file = fileURLToPath(new URL('../.concentus/publisher-icons-v1.json', import.meta.url)),
  manifest = new URL('../dist/publishers.json', import.meta.url),
  now = Date.now,
  resolve = iconResolver,
  activity,
} = {}) {
  let bundled,
    issue = '',
    active = null,
    controller,
    pending = 0
  let revision = '',
    records = new Map()
  const images = () =>
    [...records].filter(([, r]) => r.src).map(([key, { host, src }]) => [key, { host, src }])
  async function load() {
    try {
      const ids = JSON.parse(await readFile(manifest, 'utf8'))
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        !ids.every((s) => typeof s === 'string' && validOwner.test(s))
      )
        throw Error()
      bundled = new Set(ids)
    } catch {
      issue = '请重新构建或升级应用以启用图标同步。'
      return
    }
    if (!file) return
    try {
      if ((await stat(file)).size > maxChars + 128 * 1024) throw Error()
      const saved = JSON.parse(await readFile(file, 'utf8'))
      if (saved.schema !== 1 || !Array.isArray(saved.records) || saved.records.length > maxEntries)
        throw Error()
      for (const row of saved.records) {
        try {
          const item = restore(row, now())
          const key = brandKey(item.owner)
          if (key && !bundled.has(key)) records.set(key, item)
        } catch {
          /* Recover each missing or damaged entry independently. */
        }
      }
      if (images().length) revision = randomUUID()
    } catch (e) {
      if (e.code !== 'ENOENT') issue = '图标缓存损坏，联网更新时会重新获取。'
    }
  }
  async function save() {
    if (!file) return
    const temp = file + '.' + randomUUID() + '.tmp'
    try {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      await writeFile(temp, JSON.stringify({ schema: 1, records: [...records.values()] }), {
        flag: 'wx',
        mode: 0o600,
      })
      await rename(temp, file)
      issue = ''
    } catch {
      issue = '图标缓存写入失败，本次更新仅在内存中有效。'
      await rm(temp, { force: true }).catch(() => {})
    }
  }
  function refresh(models, orgs = new Map(), permitted = () => true, manual = false) {
    if (!bundled || active) return active
    const needed = candidates(models, bundled)
    const staged = new Map([...records].filter(([key, item]) => needed.get(key) === item.owner))
    const missing = () => [...needed.keys()].filter((key) => !records.get(key)?.src).length
    pending = missing()
    const started = now()
    const queue = [...needed]
      .filter(([key]) => (staged.get(key)?.next ?? 0) <= started)
      .sort(([a], [b]) => (staged.get(a)?.next ?? 0) - (staged.get(b)?.next ?? 0))
      .slice(0, 12)
    const jobs = queue.map(() =>
      activity?.queue('icons', 'publishers', 'independent', manual ? 'manual' : 'background'),
    )
    if (!queue.length && staged.size === records.size) return
    controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)])
    const find = resolve({
      signal,
      read(url, options) {
        // One publisher can require several lookups. Recheck before each one
        // in case another service has since paused sync or enabled a proxy.
        if (!permitted()) controller.abort()
        signal.throwIfAborted()
        return readPublic(url, options)
      },
    })
    async function worker() {
      while (queue.length && !signal.aborted) {
        const [key, owner] = queue.shift()
        const old = staged.get(key)
        const entry = jobs.shift()
        const lookup = () => find(owner, orgs.get(owner))
        const image = await (entry ? entry.run(lookup) : lookup()).catch(() => null)
        if (controller.signal.aborted) return
        const failures = Math.min(4, (old?.failures ?? 0) + 1)
        const next = image
          ? { owner, src: dataURL(image), host: image.host, failures: 0, next: started + 30 * day }
          : { ...old, owner, failures, next: started + Math.min(7, 2 ** (failures - 1)) * day }
        staged.delete(key)
        staged.set(key, next)
      }
    }
    active = Promise.all([worker(), worker()])
      .then(async () => {
        if (controller.signal.aborted) return
        let size = 0
        for (const [key, row] of [...staged].reverse()) {
          const length = row.src?.length ?? 0
          if (size + length > maxChars) staged.delete(key)
          else size += length
        }
        while (staged.size > maxEntries) staged.delete(staged.keys().next().value)
        records = staged
        pending = missing()
        revision = images().length ? randomUUID() : ''
        await save()
      })
      .catch(() => {
        issue = '本次图标更新失败，保留已有图标。'
      })
      .finally(() => {
        for (const entry of jobs) entry?.cancel()
        active = null
      })
    return active
  }
  return {
    load,
    refresh,
    images,
    status: () => ({ revision, cached: images().length, pending, active: !!active, issue }),
    cancel: () => controller?.abort(),
  }
}
