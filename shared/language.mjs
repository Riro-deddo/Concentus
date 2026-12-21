import { runMessage } from './run-messages.mjs'
import { englishMessages, englishPatterns } from './system-messages.mjs'

// Model instructions use the language captured when the task was submitted.
const chinese = (zh) => zh
const english = (_, en) => en

export function translator(language) {
  return language === 'en' ? english : chinese
}

export function resolveLanguage(saved, preferred) {
  if (saved === 'en' || saved === 'zh') return saved
  for (const tag of preferred) {
    const primary = tag.split('-')[0].toLowerCase()
    if (primary === 'zh' || primary === 'en') return primary
  }
  return 'zh'
}

// Only apply to messages owned by the app. Prompts, model output, model IDs
// and user-provided names never go through this lookup.
export function translateSystem(value, language) {
  if (!value) return value
  if (language !== 'en') return runMessage(value, language)
  if (Object.hasOwn(englishMessages, value)) return englishMessages[value]
  for (const [pattern, render] of englishPatterns) {
    if (pattern.test(value)) return value.replace(pattern, render)
  }
  return runMessage(value, language)
}
