// Only a hostname and user-selected text cross the native boundary. Never
// attach a page URL, query string or other browsing state to a task.
export const maxSelection = 4000

// Classify names locally. Resolving a host to decide whether it is public
// would itself expose the user's private hostname to a DNS service.
function sourceHost(host) {
  if (!host || !/^[\p{L}\p{N}.-]+$/u.test(host)) return ''
  try {
    const name = new URL('https://' + host).hostname.replace(/\.+$/, '')
    if (!name.includes('.') || /(?:^|\.)(?:\d+\.){3}\d+(?:\.|$)/.test(name)) return ''
    if (
      /\.(?:localhost|local|internal|lan|home|arpa|corp|intranet|private|localdomain|test|invalid|onion)$/.test(
        name,
      )
    )
      return ''
    return host
  } catch {
    return ''
  }
}

export function quoteText(text) {
  return typeof text === 'string' && text.length <= maxSelection && !text.includes('\0')
    ? text.replace(/\r\n?/g, '\n').trim()
    : ''
}

export function browserSelection(detail) {
  const host = detail?.host
  const text = quoteText(detail?.text)
  if (!text || typeof host !== 'string' || !host || host.length > 253) return
  if (host.includes(':')) {
    if (
      !URL.canParse('https://' + (host.startsWith('[') ? host : '[' + host + ']')) ||
      !/^\[?[a-f0-9:.]+\]?$/i.test(host)
    )
      return
    return { host: '', text }
  }
  if (/^[\p{L}\p{N}._-]+$/u.test(host)) return { host: sourceHost(host), text }
}

export function appendSelection(previous, selection, reply, comment, source) {
  // Web replies must keep their original plain text, especially for JSON steps.
  const body = reply
    ? selection.text
    : [
        [source, sourceHost(selection.host)].filter(Boolean).join(' · '),
        selection.text
          .split('\n')
          .map((line) => '> ' + line)
          .join('\n'),
        comment.trim() && '\n' + comment.trim(),
      ]
        .filter(Boolean)
        .join('\n')
  return previous ? previous + '\n\n' + body : body
}
