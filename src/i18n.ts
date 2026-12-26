import { useSyncExternalStore } from 'react'
import { prepareEnglish } from './deferredMessages'
import { resolveLanguage, translator, translateSystem, type Language } from '../shared/language.mjs'

const key = 'concentus:language'
const listeners = new Set<() => void>()
function read() {
  let saved
  try {
    saved = localStorage.getItem(key)
  } catch {
    /* Session-only preferences. */
  }
  return resolveLanguage(
    saved,
    navigator.languages?.length ? navigator.languages : [navigator.language || 'zh'],
  )
}

let current = read()
export const languageReady = current === 'en' ? prepareEnglish() : undefined
let requested = 0
export const language = () => current
export const locale = () => (current === 'en' ? 'en-US' : 'zh-CN')
export const t = (zh: string, en: string) => translator(current)(zh, en)
export const systemText = (text: string) => translateSystem(text, current)

function updateDocument() {
  document.documentElement.lang = locale()
  document.title = t('Concentus · 和声 | 本地多模型工作台', 'Concentus | Local multi-model workspace')
  document
    .querySelector('meta[name="description"]')
    ?.setAttribute(
      'content',
      t(
        '用本机已有账号选择模型、并行对比答案或分步接力。',
        'Use your connected AI models to discuss a task, compare responses or continue work in a relay.',
      ),
    )
}

async function apply(next: Language) {
  const revision = ++requested
  if (next === current) return
  if (next === 'en') await prepareEnglish()
  if (revision !== requested) return
  current = next
  updateDocument()
  for (const notify of listeners) notify()
}
export function setLanguage(next: Language) {
  try {
    localStorage.setItem(key, next)
  } catch {
    /* Keep the in-memory selection. */
  }
  apply(next)
}
function subscribe(notify: () => void) {
  listeners.add(notify)
  return () => {
    listeners.delete(notify)
  }
}
// Subscribe at the application root so components update in place without
// replacing draft inputs, unsaved presets or active model connections.
export function useLanguage() {
  return useSyncExternalStore(subscribe, language)
}
window.addEventListener('storage', (event) => {
  if (!event.key || event.key === key) apply(read())
})
updateDocument()
