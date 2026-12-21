export type Language = 'zh' | 'en'
export function translator(language?: Language): (zh: string, en: string) => string
export function resolveLanguage(saved: unknown, preferred: readonly string[]): Language
export function translateSystem(value: string, language: Language): string
