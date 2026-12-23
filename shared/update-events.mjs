// The first trigger wins even if a React render has not yet run its cleanup.
function listen(target, events, onEvent, delay, onTimeout) {
  const controller = new AbortController()
  const { signal } = controller
  let timeout
  function stop() {
    controller.abort()
    clearTimeout(timeout)
  }
  function handle() {
    stop()
    onEvent()
  }
  for (const event of events) target.addEventListener(event, handle, { capture: true, signal })
  if (delay !== undefined) {
    timeout = setTimeout(() => {
      stop()
      onTimeout()
    }, delay)
  }
  return stop
}

export function retryUpdateCheck(target, check) {
  return listen(target, ['online'], check, 5 * 60_000, check)
}

// New input after approval revokes automatic restart, including the start of
// an IME composition. Do not read or persist field values or credentials.
export function guardUpdateRestart(target, pause, install, delay) {
  return listen(target, ['input', 'compositionstart', 'concentus:draft-change'], pause, delay, install)
}
