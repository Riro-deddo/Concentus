// The desktop/browser build loads the legacy system-message dictionary only
// when English is selected. Node uses the original synchronous language module.
export let englishMessages: Record<string, string> = {}
export let englishPatterns: [RegExp, string][] = []
let loading: Promise<void> | undefined

export function prepareEnglish() {
  return (loading ??= import('../shared/system-messages.mjs')
    .then((module) => {
      englishMessages = module.englishMessages
      englishPatterns = module.englishPatterns
    })
    .catch(() => {
      // A stale tab can retry when the service comes back. Inline labels still
      // work and server messages retain their source text in the meantime.
      loading = undefined
    }))
}
