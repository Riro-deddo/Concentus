import assert from 'node:assert/strict'
import test from 'node:test'
import { answerText, requestParts } from '../server/protocols.mjs'

const key = 'fixture-private-key'
const prompt = '请给出两条建议。'
const messages = [{ role: 'user', content: prompt }]
const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }

test('OpenAI Responses uses the original input, disables storage and leaves effort at its default', () => {
  const model = 'gpt-6.3-astra'
  assert.deepEqual(requestParts('openai', model, prompt, key), {
    headers,
    body: { model, input: prompt, store: false, stream: false },
  })
})

test('Anthropic Messages uses a versioned API key, a bounded response and no effort override', () => {
  const model = 'claude-opus-5-6'
  assert.deepEqual(requestParts('anthropic', model, prompt, key), {
    headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2026-10-21' },
    body: { model, messages, max_tokens: 8192, stream: false },
  })
})

test('Google and existing compatible providers retain the Bearer chat completions protocol', () => {
  for (const [provider, model] of [
    ['google', 'gemini-helium'],
    ['deepseek', 'deepseek-chat'],
  ]) {
    assert.deepEqual(requestParts(provider, model, prompt, key), {
      headers,
      body: { model, messages, stream: false },
    })
    assert.equal(
      answerText(provider, {
        choices: [{ message: { content: '回答', reasoning_content: 'private' } }],
      }),
      '回答',
    )
  }
})

test('structured chat responses forward only final text and omit private thinking blocks', () => {
  const content = [
    { type: 'thinking', text: key },
    { type: 'text', text: '第一行' },
    { type: 'text', text: '\n第二行' },
  ]
  const data = { choices: [{ message: { content } }] }
  assert.equal(answerText('mistral', data), '第一行\n第二行')
  assert.equal(answerText('openrouter', data), '第一行\n第二行')
})

const message = (text, extra) => ({
  type: 'message',
  role: 'assistant',
  status: 'completed',
  content: [{ type: 'output_text', text }],
  ...extra,
})

test('Responses reads assistant output_text blocks, never reasoning, progress, user echoes or tool results', () => {
  const data = {
    status: 'completed',
    output: [
      { type: 'reasoning', summary: [{ type: 'summary_text', text: 'private' }] },
      message('progress', { phase: 'commentary' }),
      message('user', { role: 'user' }),
      message('tool result', { type: 'function_call_output' }),
      message('第一句。'),
      message('第二句。', { phase: 'final_answer' }),
    ],
  }
  assert.equal(answerText('openai', data), '第一句。第二句。')
})

test('Messages only forwards text blocks from a completed turn', () => {
  assert.equal(
    answerText('anthropic', {
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: 'private' },
        { type: 'text', text: '第一句。' },
        { type: 'tool_result', text: 'private' },
        { type: 'text', text: '第二句。' },
      ],
    }),
    '第一句。第二句。',
  )
})

test('truncation, refusal and interrupted turns cannot pass partial text or upstream secrets to the relay', () => {
  for (const [provider, data, expected] of [
    ['openai', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }, /截断/],
    ['openai', { status: 'incomplete', incomplete_details: { reason: 'content_filter' } }, /拒绝/],
    ['openai', { status: 'failed', error: { message: key } }, /未完成/],
    ['openai', { output: [message('partial', { status: 'incomplete' })] }, /截断/],
    [
      'openai',
      { output: [message('partial'), message('', { content: [{ type: 'refusal', refusal: key }] })] },
      /拒绝/,
    ],
    ['anthropic', { stop_reason: 'refusal' }, /拒绝/],
    ['anthropic', { stop_reason: 'max_tokens' }, /截断/],
    ['anthropic', { stop_reason: 'model_context_window_exceeded' }, /截断/],
    ['anthropic', { stop_reason: 'pause_turn' }, /未完成/],
    ['anthropic', { stop_reason: 'tool_use' }, /未完成/],
  ]) {
    const payload = { output: [message(key)], content: [{ type: 'text', text: key }], ...data }
    assert.throws(
      () => answerText(provider, payload),
      (error) => {
        assert.match(error.message, expected)
        assert.ok(!error.message.includes(key))
        return true
      },
    )
  }
})
