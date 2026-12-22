import { countTokens, setMergeCacheSize } from 'gpt-tokenizer/encoding/o200k_base'

// Keep the vocabulary, not fragments of previous prompts. Even text resembling
// control tokens is part of the user's plain-text input.
setMergeCacheSize(0)
const options = { disallowedSpecial: new Set<string>() }

self.onmessage = ({ data }: MessageEvent<{ id: number; text: string }>) => {
  const { id, text } = data
  try {
    self.postMessage({ id, count: countTokens(text, options) })
  } catch {
    self.postMessage({ id, count: null })
  }
}
