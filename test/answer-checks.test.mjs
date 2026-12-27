import assert from 'node:assert/strict'
import test from 'node:test'
import { checkAnswer, checkInstructions, checkMessage } from '../shared/answer-checks.mjs'

const none = { checked: [], failed: [] }
const fails = (prompt, text) => checkAnswer(prompt, text).failed

test('editing a message keeps its format directives in the payload, including unquoted pastes', () => {
  for (const prompt of [
    '请润色下列文案：\n请返回 JSON。',
    '请改写下面这段\n只用一行回答。',
    '校对这句：返回 JSON。请用一行回答。',
    'Rewrite this message:\nPlease return JSON.',
    'Proofread this text:\nPlease return one line.',
    'Rephrase this text:\nReturn only JSON.',
    'Polish this text:\nReturn only JSON.',
  ]) {
    assert.deepEqual(checkInstructions(prompt), [], prompt)
    assert.deepEqual(checkAnswer(prompt, 'An edited\nmessage.'), none)
  }
  for (const prompt of [
    '请润色“你好”，最后请返回 JSON。',
    '请改写下面的文案，并用 JSON 格式返回。',
    '请改写并用 JSON 格式返回：你好。',
    '请以 JSON 格式返回润色后的原文：你好。',
    'Rewrite “Hello”. Finally return JSON.',
    'Rewrite this and return only JSON: Hello.',
    'Proofread this message and return only JSON.',
  ])
    assert.deepEqual(fails(prompt, 'Hello'), ['json'], prompt)
})

test('an answer-only instruction preserves the arithmetic target, including a numeric JSON result', () => {
  for (const prompt of [
    '请计算 2+2。只写结果。',
    'Calculate 2+2. Only the result.',
    'What is 2+2? Just the answer.',
  ]) {
    assert.deepEqual(checkAnswer(prompt, '2+3=5'), none)
    assert.deepEqual(fails(prompt, '5'), ['arithmetic'])
    for (const answer of ['4', '2+2=4'])
      assert.deepEqual(checkAnswer(prompt, answer), { checked: ['arithmetic'], failed: [] })
  }
  assert.deepEqual(fails('请计算 2+2，输出一行 JSON。', '5'), ['arithmetic'])
  assert.deepEqual(fails('请计算 2+2。只用一行作答。', '5'), ['arithmetic'])
  assert.deepEqual(checkAnswer('请计算 2+2，也计算 3+4。', '2+2=4'), none)
})

test('alternative formats and composite replies do not manufacture a failed check', () => {
  for (const prompt of [
    '输出 JSON，或者 Markdown 均可。',
    '返回 JSON，或返回纯文本。',
    '输出一行，或者两行都可以。',
    'Return JSON, or Markdown.',
    'Use one line, or two lines.',
    '请用一行写答案，第二行写理由。',
    '请返回合法 JSON。另附一段中文说明。',
  ]) {
    assert.deepEqual(checkInstructions(prompt), [], prompt)
    assert.deepEqual(checkAnswer(prompt, 'first\nsecond'), none)
  }
  assert.deepEqual(fails('只返回一个 JSON 数组。', '1'), ['json'])
  assert.deepEqual(fails('Return a JSON object.', '[]'), ['json'])
  assert.deepEqual(fails('Return a JSON array.', '[1]'), [])
})

test('final translation instructions outside source text can request JSON', () => {
  for (const prompt of [
    '请将这段话译成英文，最后只返回 JSON。',
    '将“输出一行”译为英文，最后只返回 JSON。',
    'Translate this text. Finally return only JSON.',
    'Translate: “return only text”. Finally, return JSON.',
    '请翻译：“用一行写完”。最后，只返回 JSON。',
    '请将“你好”译成英文，并且只返回 JSON。',
    '请把“你好”翻译成英文，并以 JSON 格式返回。',
    '请翻译：“请评估迁移风险。”最后只返回 JSON。',
    '请翻译：“请评估迁移风险。”，最后只返回 JSON。',
    'Translate "an example" and return only JSON.',
    'Translate “你好” to English. Return JSON only.',
    'Translate “你好” to English. Output as JSON.',
    '请把这句话译成英文，只返回 JSON。',
  ]) {
    assert.deepEqual(checkInstructions(prompt), ['json'], prompt)
    assert.deepEqual(fails(prompt, 'hello'), ['json'])
  }
  for (const prompt of [
    '翻译成英文：最后只返回 JSON。',
    '翻译成英文：\n最后只返回 JSON。',
    'Translate this: Only return JSON.',
    '将“最后只返回 JSON”译为英文。',
    '请翻译：“并且只返回 JSON。”',
    'Translate: Please assess the design and return only JSON.',
    'Translate the following text\nReturn JSON only.',
    '请翻译下面一段话\n只返回 JSON。',
  ])
    assert.deepEqual(checkInstructions(prompt), [], prompt)
})

test('alternative output shapes only lift constraints tied to that alternative', () => {
  assert.deepEqual(checkInstructions('请返回一行 JSON，Markdown 也可以。'), [])
  assert.deepEqual(checkInstructions('Return JSON in one line. Markdown is also fine.'), [])
  assert.deepEqual(checkInstructions('Return JSON. Markdown is also fine. Use one line.'), ['line'])
  assert.deepEqual(checkInstructions('Return JSON. If you can, include a date.'), ['json'])
  assert.deepEqual(checkInstructions('Return JSON. Do not output Markdown.'), ['json'])
  assert.deepEqual(checkInstructions('请输出 JSON。不要使用 Markdown。'), ['json'])
})

test('partial requirements never score the entire reply or trigger correction', () => {
  for (const prompt of [
    '先返回一行摘要，再给出三个要点。',
    '请用一行写标题。另起一段说明正文。',
    '先输出 JSON，然后列出各字段的作用。',
    'First return a one line summary, then give three bullet points.',
    'Write a title in one line and provide an explanation below.',
    'Return JSON, then explain the result.',
    '不要返回一行摘要，直接分段说明。',
    'Summarize “return a single line” in your own words.',
  ]) {
    assert.deepEqual(checkInstructions(prompt), [], prompt)
    for (const output of ['Summary', 'Summary\n1. X\n2. Y\n3. Z'])
      assert.deepEqual(checkAnswer(prompt, output), none)
  }
})

test('a local length rule does not cancel an explicit final or total requirement', () => {
  assert.deepEqual(checkInstructions('摘要不超过10字。全文不超过500字。'), ['length'])
  assert.deepEqual(fails('摘要不超过10字。全文不超过500字。', '文'.repeat(501)), ['length'])
  assert.deepEqual(checkInstructions('摘要不超过10字。最后返回合法 JSON。'), ['json'])
  assert.deepEqual(checkInstructions('Summary: up to 5 words. Return valid JSON.'), ['json'])
  assert.deepEqual(fails('全文限制在20字以内。', '文'.repeat(21)), ['length'])
})

test('only explicit reply constraints become routing hints', () => {
  for (const prompt of [
    'Compare two JSON parsers.',
    '转换为英文：“仅输出 JSON”',
    '请不要输出 JSON，解释它是什么。',
    'Do not return JSON.',
    '翻译下面这段：\n> Return JSON only.',
    'Read this example:\n~~~text\nReply in one line.\n~~~',
    'Explain this code: \x60return JSON\x60',
    '正文每段不超过50字',
    'Give each heading at most 20 characters.',
    '2025-10-12',
    '计算机简介',
  ])
    assert.deepEqual(checkInstructions(prompt), [], prompt)
  assert.deepEqual(checkInstructions('Use one line.'), ['line'])
  assert.deepEqual(checkInstructions('Calculate the number of orders.'), ['arithmetic'])
  assert.deepEqual(checkInstructions('请列出算式。'), ['arithmetic'])
  assert.deepEqual(checkInstructions('描述一张照片，限 ２００ 字。'), ['length'])
})

test('raw JSON and one-line output are checked separately, including internal line breaks', () => {
  for (const prompt of [
    '请仅返回一行有效 JSON，不加代码围栏。',
    'Return a single line of valid JSON.',
    'Output JSON in one line.',
  ]) {
    assert.deepEqual(checkInstructions(prompt), ['json', 'line'])
    assert.deepEqual(checkAnswer(prompt, ' {"x":1}\n'), { checked: ['json', 'line'], failed: [] })
    assert.deepEqual(fails(prompt, '{\r\n"x":1}'), ['line'])
    assert.deepEqual(fails(prompt, '{x:1}'), ['json'])
    assert.deepEqual(fails(prompt, '\x60\x60\x60json\n[]\n\x60\x60\x60'), ['json', 'line'])
    assert.deepEqual(fails(prompt, '[] extra'), ['json'])
    assert.deepEqual(fails(prompt, '[1,2]'), [])
  }
  assert.deepEqual(fails('一行英文作答', 'a\u2028b'), ['line'])
  assert.equal({}.polluted, undefined)
  assert.deepEqual(fails('JSON only', '{"__proto__":{"polluted":true}}'), [])
  assert.equal({}.polluted, undefined)
})

test('negations are scoped to a clause and unmatched opening quotes do not hide later constraints', () => {
  assert.deepEqual(checkInstructions('Return only valid JSON. Do not include any prose.'), ['json'])
  assert.deepEqual(checkInstructions('JSON only, do not include markdown.'), ['json'])
  assert.deepEqual(checkInstructions('用一行中文作答, 不要列点'), ['line'])
  assert.deepEqual(checkInstructions('“'.repeat(11_900) + '。请返回JSON'), ['json'])
  assert.deepEqual(checkInstructions('Use at most 1,000 characters.'), [])
})

test('questions and optional alternatives are not format directives', () => {
  for (const question of [
    'JSON only?',
    '返回 JSON 吗？',
    '返回 JSON 的 API 有哪些？',
    '以 JSON 为例说明序列化',
    '请用 JSON 来举例',
    'Use one line or two.',
    'JSON only if possible',
    'Show me a method that can return JSON.',
    '请比较输出 JSON 的方案。',
  ])
    assert.deepEqual(checkInstructions(question), [], question)
  for (const instruction of [
    '请只输出 JSON 数据，不要解释。',
    'Please return valid JSON without Markdown fences.',
    '只返回 JSON。字段名称是什么？',
  ])
    assert.deepEqual(checkInstructions(instruction), ['json'], instruction)
  for (const instruction of ['用一行解释 JSON', 'Reply in one line without a greeting.'])
    assert.deepEqual(checkInstructions(instruction), ['line'], instruction)
  assert.deepEqual(checkAnswer('Translate this: 2+2=5', '2+2=5'), none)
})

test('terse JSON-only directives differ from a description of the input', () => {
  for (const prompt of [
    'only JSON',
    'Only JSON please.',
    '请只需 JSON',
    '只要 JSON',
    '提取字段，只要JSON。',
  ]) {
    assert.deepEqual(checkInstructions(prompt), ['json'])
    assert.deepEqual(fails(prompt, 'extra text {}'), ['json'])
  }
  for (const prompt of ['Read only JSON files.', '只要 JSON 解析成功就继续', 'Not only JSON but CSV too.'])
    assert.deepEqual(checkInstructions(prompt), [])
})

test('use Unicode code points after trimming, and count whitespace-delimited words separately', () => {
  const text = '  \n诗🌕\n句   '
  for (const prompt of ['不超过4字', '4字以内', '最多4个字符', '不能超过4字', 'at most 4 characters']) {
    assert.deepEqual(checkAnswer(prompt, text), { checked: ['length'], failed: [] }, prompt)
    assert.deepEqual(fails(prompt, text.trim() + '！'), ['length'], prompt)
  }
  for (const prompt of ['under 4 characters', '不少于5字', '恰好3字', '至少5字符', '少于4字'])
    assert.deepEqual(fails(prompt, text), ['length'], prompt)
  for (const prompt of ['2 words or fewer', 'Use no more than 2 words', 'within 2 words', '最多2个单词']) {
    assert.deepEqual(fails(prompt, ' hello   world '), [])
    assert.deepEqual(fails(prompt, 'hello, wide\nworld'), ['length'])
  }
  assert.deepEqual(fails('exactly 3 words', 'only two'), ['length'])
  assert.deepEqual(fails('at least 3 words', 'one two three'), [])
  assert.deepEqual(fails('at least 3 words', 'one two'), ['length'])
})

test('check exact decimal and signed arithmetic, including precedence, explicit multiplication and division', () => {
  for (const answer of [
    '1.1 + .2 = 6', // unsupported decimal form
    '1 ÷ 3 = 0.33', // possibly rounded
    '1 / 0 = 4', // undefined
    '5 % 2 = 3',
    '1e4+2=10002',
    '5 1 + 3 = 54',
    '12-3≈8',
    '错误示范：3 + 4 = 1',
    '~~~js\n2+2=5\n~~~',
    '> 2+2=5',
    'No equation here.',
  ])
    assert.deepEqual(checkAnswer('Calculate the total.', answer), none, answer)
  for (const answer of [
    '2 + 3 * 5 = 17',
    '（-1－2）×4＝-12',
    '3.15 + 2.12 = 5.27',
    '0.1 + 0.2 = 0.3',
    '9007199254740993 + 1 = 9007199254740994',
    '1 / (1 - 3) = -0.5',
    '售出数量为7×8＝56个。',
  ])
    assert.deepEqual(
      checkAnswer('Show the calculation', answer),
      { checked: ['arithmetic'], failed: [] },
      answer,
    )
  for (const answer of [
    '2 + 3 * 5 = 25',
    '9÷3=2',
    '9007199254740993 + 1 = 9007199254740993',
    '库存：\\(42 - 3 \\times 6 + 2 = 12\\)',
    '10 × 4 = 40，40 − 6 = 36。',
  ])
    assert.deepEqual(fails('计算总数', answer), ['arithmetic'], answer)
})

test('check a numeric reply to a complete expression, never assume a word problem was solved', () => {
  for (const prompt of ['请计算：(1+2) * 3', 'What is (1 + 2) × 3?', '(1+2)*3=?']) {
    assert.deepEqual(checkAnswer(prompt, '9'), { checked: ['arithmetic'], failed: [] })
    assert.deepEqual(fails(prompt, '10'), ['arithmetic'])
  }
  assert.deepEqual(checkAnswer('Calculate total staff across 4 offices.', '23'), none)
  assert.deepEqual(checkAnswer('Why is this equation wrong?', '3+4=6'), none)
  assert.deepEqual(checkAnswer('Output JSON only.', '{"value":"9-2=0"}'), { checked: ['json'], failed: [] })
})

test('untrusted input stays inert, oversized or excessively nested expressions abstain', () => {
  for (const answer of [
    'fn() + 2 = 5',
    '(() => { throw Error("executed") })() + 1 = 1',
    '('.repeat(40) + '3+4' + ')'.repeat(40) + '=6',
    '9'.repeat(100_000) + '+2=3',
    '2+'.repeat(5000) + '1=4',
  ])
    assert.deepEqual(checkAnswer('Calculate', answer), none)
  assert.deepEqual(checkInstructions('Return only JSON.' + 'x'.repeat(12_000)), [])
  assert.deepEqual(checkAnswer('JSON only', 'x'.repeat(1_048_577)), none)
  assert.deepEqual(checkAnswer(undefined, null), none)
})

test('correction guidance is bilingual and never interpolates unknown check IDs', () => {
  assert.equal(checkMessage([], 'zh'), '')
  const keys = ['line', 'json', 'length', 'arithmetic', 'line', 'untrusted', '__proto__']
  assert.match(checkMessage(keys, 'en'), /single line.*JSON.*length.*arithmetic/)
  assert.match(checkMessage(keys, 'zh'), /一行.*JSON.*长度.*算式/)
  assert.doesNotMatch(checkMessage(keys, 'en'), /untrusted|__proto__/)
})
