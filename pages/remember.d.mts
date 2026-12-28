import type { Connection } from './api.mjs'
import type { Lang } from './engine.mjs'

/** Call only after explicit consent and a successful HTTPS gateway connection. */
export function remember(connection: Connection): Promise<void>
/** Rebuilds live connections locally. Does not refresh models or send prompts. */
export function restore(lang: Lang, onWarning?: () => void): Promise<Connection[]>
export function canRemember(baseURL: string, key: string): boolean
export function forget(baseURL: string): Promise<void>
export function forgetAll(): Promise<void>
