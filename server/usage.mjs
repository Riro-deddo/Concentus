// Provider counters are untrusted. Emit only known scalar totals, never the
// provider's full metadata, estimates, costs or credential-bearing strings.
function valid(n, secret) {
  return Number.isSafeInteger(n) && n >= 0 && !(secret && String(n).includes(secret))
}

export function reportUsage(onUsage, inputTokens, outputTokens, secret) {
  const counts = {}
  if (valid(inputTokens, secret)) counts.inputTokens = inputTokens
  if (valid(outputTokens, secret)) counts.outputTokens = outputTokens
  if (typeof onUsage === 'function' && Object.keys(counts).length) onUsage(counts)
  return counts.outputTokens
}

export function apiUsage(provider, usage, secret, onUsage) {
  if (!usage) return
  if (provider === 'anthropic') {
    // Messages separates uncached input, cache writes and cache reads. OpenAI
    // already includes cached input and reasoning output in its two totals.
    const parts = [
      usage.input_tokens,
      usage.cache_creation_input_tokens ?? 0,
      usage.cache_read_input_tokens ?? 0,
    ]
    const input = parts.every((n) => valid(n, secret)) ? parts.reduce((sum, n) => sum + n, 0) : undefined
    return reportUsage(onUsage, input, usage.output_tokens, secret)
  }
  if (provider === 'openai') return reportUsage(onUsage, usage.input_tokens, usage.output_tokens, secret)
  return reportUsage(onUsage, usage.prompt_tokens, usage.completion_tokens, secret)
}

// Match Gemini CLI's own per-invocation counters. Model-level totals can
// include additional categories. Missing a counter is not the same as zero.
export function geminiUsage(onUsage, models) {
  if (!models || typeof models !== 'object' || Array.isArray(models)) return
  const entries = Object.values(models)
  if (!entries.length) return
  function total(field) {
    let sum = 0
    for (const entry of entries) {
      const n = entry?.tokens?.[field]
      if (!valid(n)) return
      sum += n
    }
    return sum
  }
  reportUsage(onUsage, total('prompt'), total('candidates'))
}
