import type { Client, Provider } from '../src/data'

export function workspaceChoices(clients: Client[]): { provider: Provider; model: string }[]
