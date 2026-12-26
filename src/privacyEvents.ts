// A counter key can only be one of these fixed categories. Never accept a
// payload, model, timestamp or snippet, even from a malformed browser store.
export const privacyEvents = ['blocked', 'redacted', 'warning', 'notSaved'] as const
type Category = (typeof privacyEvents)[number]
const prefix = 'concentus:privacy-count:v1:'

export function privacyCounts() {
  try {
    return privacyEvents.map((kind) => {
      const value = Number(localStorage.getItem(prefix + kind))
      return Number.isSafeInteger(value) && value > 0 ? value : 0
    })
  } catch {
    return undefined
  }
}

function announce() {
  window.dispatchEvent(new Event('concentus:privacy-count'))
}
export function recordPrivacyEvent(kind: Category) {
  try {
    const index = privacyEvents.indexOf(kind)
    const current = privacyCounts()?.[index]
    if (current === undefined || current >= Number.MAX_SAFE_INTEGER) return
    localStorage.setItem(prefix + kind, String(current + 1))
    announce()
  } catch {
    // A disabled or full store must never prevent a privacy check.
  }
}
export function clearPrivacyEvents() {
  try {
    for (const kind of privacyEvents) localStorage.removeItem(prefix + kind)
    announce()
    return privacyEvents.every((kind) => localStorage.getItem(prefix + kind) === null)
  } catch {
    return false
  }
}
