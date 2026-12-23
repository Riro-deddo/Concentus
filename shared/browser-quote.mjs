// Only a hostname and user-selected text cross the native boundary. Never
// attach a page URL, query string or other browsing state to a task.
export const maxSelection = 4000

export function browserSelection(detail) {
  const { host, text } = detail ?? {}
  if (
    typeof host !== 'string' ||
    !host ||
    host.length > 253 ||
    !/^[\p{L}\p{N}._-]+$/u.test(host) ||
    typeof text !== 'string' ||
    text.length > maxSelection ||
    !text.trim() ||
    text.includes('\0')
  )
    return
  return { host, text: text.replace(/\r\n?/g, '\n').trim() }
}

export function appendSelection(previous, selection, reply, comment, source) {
  // Web replies must keep their original plain text, especially for JSON steps.
  const body = reply
    ? selection.text
    : [
        source + ' · ' + selection.host,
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
