import { brandKey } from '../shared/publisher.mjs'
import { readPublic } from './icon-https.mjs'
import { normalizeIcon } from './icon-image.mjs'

const router = 'https://openrouter.ai'
const hub = 'https://huggingface.co'
const root = (url) => new URL('/', url).href
const htmlLimit = 1024 * 1024
const maxImage = 128 * 1024
const prefix = /^(?:www|platform|chat|console|api|docs)\./
const authorId = /^[a-z0-9][a-z0-9._-]{0,63}$/i

// Never turn a model name into a guessed domain. Only accept named origins
// corroborated by the public publisher's ID, with no custom port or credentials.
function official(value, owner) {
  if (typeof value !== 'string' || value.length > 1024) return
  const u = URL.parse(value)
  if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return
  const domain = u.hostname.replace(prefix, '')
  const match = /^([a-z0-9-]+)\.(?:[a-z]{2,20}|com\.cn|co\.uk|co\.jp|co\.kr)$/.exec(domain)
  if (!match) return
  const id = brandKey(owner)
  const company = brandKey(match[1])
  if (company.length < 2 || (![id, id + 'ai', id + 'llm'].includes(company) && brandKey(domain) !== id))
    return
  return u
}

function providerSite(data, owner) {
  const p = data.find((entry) => entry?.slug === owner)
  const terms = official(p?.terms_of_service_url, owner)
  const privacy = official(p?.privacy_policy_url, owner)
  if (terms && privacy && terms.hostname.replace(/^www\./, '') === privacy.hostname.replace(/^www\./, ''))
    return root(terms)
}

// Only the homepage's own icon links are eligible. Never follow a CDN, a
// redirect, a <base> URL, or a general link from a model description.
export function iconLinks(html, home) {
  const head = html
    .split(/<\/head\s*>|<body\b/i, 1)[0]
    .replace(/<!--[\s\S]*?(?:-->|$)|<script\b[^<>]*>[\s\S]*?(?:<\/script\s*>|$)/gi, '')
  const icons = []
  for (const [tag] of head.matchAll(/<link\s[^>]{1,2048}>/gi)) {
    const attrs = new Map()
    for (const [, key, value] of tag.matchAll(/\s(rel|href|sizes)\s*=\s*("[^"]*"|'[^']*')/gi))
      attrs.set(key.toLowerCase(), value.slice(1, -1))
    const rel = attrs.get('rel')?.toLowerCase()
    if (!['icon', 'apple-touch-icon', 'apple-touch-icon-precomposed', 'shortcut icon'].includes(rel)) continue
    const url = URL.parse(attrs.get('href')?.replaceAll('&amp;', '&'), home)
    if (!url || url.origin !== new URL(home).origin || url.username || url.password) continue
    if (!/\.(?:ico|png|svg)$/i.test(url.pathname) || url.href.length > 512) continue
    const size = parseInt(attrs.get('sizes')) || (rel.startsWith('apple') ? 180 : 32)
    const weight = (url.pathname.endsWith('.png') ? 1024 : 0) + (size <= 512 ? size : 0)
    icons.push({ url: url.href, weight })
  }
  return [
    ...new Set([
      ...icons
        .sort((a, b) => b.weight - a.weight)
        .map((i) => i.url)
        .slice(0, 3),
      new URL('/favicon.ico', home).href,
    ]),
  ]
}

// An org must be named on the public model, match its author, and be verified.
// Only consider the profile website, never arbitrary card text.
async function organizationHome(org, owner, text) {
  if (!authorId.test(org || '') || brandKey(org) !== brandKey(owner)) return
  const profile = JSON.parse(await text(hub + '/api/organizations/' + org + '/overview', true))
  if (profile?.name?.toLowerCase() !== org.toLowerCase() || profile.isVerified !== true) return
  const html = await text(hub + '/' + org)
  for (const [, link] of html.matchAll(
    /<a\b[^>]{0,400}\bhref="(https:\/\/[a-z0-9.-]+\/?)"\s+rel="nofollow"[^>]{0,160}>\1<\/a>/gi,
  )) {
    const site = official(link, owner)
    if (site) return root(site)
  }
}

// OpenRouter's public author page is optional. Fail closed if its markup changes.
// External image services and generic fallback avatars are not used.
function authorHints(html, owner) {
  const page = html.replaceAll('\\"', '"')
  const hints = {}
  for (const [, author, uri] of page.matchAll(
    /"author":"([^"]{1,64})","author_icon_uri":"(https:\/\/[^"\\]{1,512})"/g,
  )) {
    if (author !== owner) continue
    const url = official(uri, owner)
    if (url) {
      hints.site = root(url)
      if (/\.(png|ico|svg)$/i.test(url.pathname)) hints.image = url.href
      break
    }
  }
  for (const [, source, label] of page.matchAll(/"iconInfo":(\{[^{}]{1,1500}\}),"label":"([^"]{1,64})"/g)) {
    if (label !== owner) continue
    const icon = JSON.parse(source)
    if (
      ['registry', 'local'].includes(icon.kind) &&
      /^\/images\/icons\/(?:brands\/)?[a-z0-9_-]+\.(svg|png)(\?v=[a-f0-9]+)?$/i.test(icon.url)
    )
      hints.directory = router + icon.url
    break
  }
  return hints
}

export function iconResolver({ signal, read = readPublic }) {
  let providers
  const text = async (url, json = false) => {
    signal.throwIfAborted()
    const { bytes, type } = await read(url, {
      signal,
      limit: htmlLimit,
      accept: json ? 'application/json' : 'text/html',
    })
    if (type !== (json ? 'application/json' : 'text/html')) throw Error('无法读取厂商资料。')
    return bytes.toString()
  }
  async function image(url) {
    signal.throwIfAborted()
    const { bytes, type } = await read(url, {
      signal,
      limit: maxImage,
      accept: 'image/png, image/x-icon, image/vnd.microsoft.icon, image/svg+xml',
    })
    return { ...normalizeIcon(bytes, type), host: new URL(url).hostname }
  }
  return async function resolve(owner, org) {
    if (!authorId.test(owner)) return
    providers ??= text(router + '/api/v1/providers', true)
      .then((body) => JSON.parse(body)?.data)
      .then((rows) => (Array.isArray(rows) ? rows : []))
      .catch(() => [])
    const tried = new Set()
    async function fromHome(site, direct) {
      if (direct && tried.has(site)) return image(direct).catch(() => null)
      if (!site || tried.has(site)) return
      tried.add(site)
      const html = await text(site).catch(() => '')
      for (const url of new Set([direct, ...iconLinks(html, site)].filter(Boolean))) {
        const icon = await image(url).catch(() => null)
        if (icon) return icon
      }
    }
    let result = await fromHome(providerSite(await providers, owner))
    if (result) return result
    const hints = await text(router + '/' + owner)
      .then((html) => authorHints(html, owner))
      .catch(() => ({}))
    result = await fromHome(hints.site, hints.image)
    if (result) return result
    if (org) {
      const site = await organizationHome(org, owner, text).catch(() => null)
      result = await fromHome(site)
      if (result) return result
    }
    if (hints.directory) return image(hints.directory).catch(() => null)
  }
}
