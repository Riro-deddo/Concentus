export function retryUpdateCheck(target: EventTarget, check: () => void): () => void
export function guardUpdateRestart(
  target: EventTarget,
  pause: () => void,
  install: () => void,
  delay?: number,
): () => void
