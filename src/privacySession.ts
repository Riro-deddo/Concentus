import { useSyncExternalStore } from 'react'

// Never persist session versions alongside chats. A different process gets
// a fresh version even if it starts with the same model names.
let stamp = ''
const event = 'concentus:privacy-revision'
export const privacyRevision = () => stamp
export function setPrivacyRevision(next: unknown) {
  const value = typeof next === 'string' ? next : ''
  if (value === stamp) return
  stamp = value
  window.dispatchEvent(new Event(event))
}
function subscribe(notify: () => void) {
  window.addEventListener(event, notify)
  return () => window.removeEventListener(event, notify)
}
export function usePrivacyRevision() {
  return useSyncExternalStore(subscribe, privacyRevision, () => '')
}
