import { editVerb } from './task-intent.mjs'

// These are local, reproducible checks, not an assessment of factual correctness.
// Prefer no signal over an ambiguous one. Only keys, never user text, leave this module.
const jsonRequest =
  /(?:^|并且?|然后)(?:请|务必|必须|仅|只|需要|最后){0,4}(?:输出|返回|生成|给出|回复|提供|写成|转为|转换为|转成|转换成|用|以)\s*(?:一个|一份|一行|单行|纯|合法的?|有效的?|严格的?|标准的?|紧凑的?|仅|只|为|\s){0,6}json(?![a-z0-9_])|(?:^|\band\s+)(?:(?:please|only|then|just)\s+){0,3}(?:return|respond|output|reply|provide|give|write|generate|convert to|answer)\s+(?:(?:with|only|as|in|a|an|valid|strict|raw|plain|compact|one-line|single-line|single|line|of|one|containing)\s+){0,6}json\b|^json\s+only\b|^json\s*格式(?:返回|输出|作答|回复)/i
const jsonOnly = /^\s*(?:(?:please\s+)?only\s+|请?只(?:要|需)\s*)json(?:\s+(?:please|output))?\s*$/i
const lineRequest =
  /(?:用|写成|只需|仅需|输出|返回|回复|只写|只要|必须|限|压缩成|在|仅|只)\s*(?:单行|一行|1行)|(?:一行|单行)(?:中文|英文|内)?(?:作答|回答|回复|输出|返回|写完)|\b(?:in|on|return|write|output|reply with|respond with|give|provide|to|use|answer with)\s+(?:(?:only|just|a|exactly)\s+){0,2}(?:one|single|1)[ -]line\b|\b(?:one|single)[ -]line only\b/i
const lengthRequest =
  /(不超过|不多于|至多|最多|限制在|上限为?|限|至少|不少于|不低于|恰好|正好|少于|小于|多于|超过|\b(?:at most|no more than|not more than|not exceeding|do not exceed|up to|within|maximum(?: of)?|max\.?|limit(?:ed)? to|at least|no fewer than|minimum(?: of)?|exactly|under|fewer than|less than|more than|over))\s*([1-9]\d{0,5})\s*(?:个)?(字符|字(?!节)|单词|characters?\b|chars?\b|words?\b)/i
const lengthSuffix =
  /(?:^|[^\d.])([1-9]\d{0,5})\s*(?:个)?(字符|字(?!节)|单词|characters?\b|chars?\b|words?\b)\s*(以内|之内|以下|以上|or less\b|or fewer\b|max(?:imum)?\b)/i
const partLabel =
  /每|标题|摘要|概要|引言|小结|字段|正文|首段|第[一二三四五六七八九十\d]+段|\b(?:each|per|title|field|paragraph|heading|summary|abstract|introduction)\b/i
const lineChoice = /(?:单|一|1)\s*行?\s*(?:或(?:者)?|还是|至|到|[~～-])\s*(?:两|[二三四五六七八九十\d])\s*行/

function lengthLimit(clause) {
  const prefix = lengthRequest.exec(clause)
  const match = prefix ?? lengthSuffix.exec(clause)
  if (!match) return
  const op = match[prefix ? 1 : 3]
  const size = Number(match[prefix ? 2 : 1])
  const words = /^(?:单词|word)/i.test(match[prefix ? 3 : 2])
  if (/^(?:少于|小于|under|fewer than|less than)$/i.test(op)) return { words, max: size - 1 }
  if (/^(?:超过|多于|more than|over)$/i.test(op)) return { words, min: size + 1 }
  if (/至少|不少于|不低于|以上|at least|no fewer than|minimum/i.test(op)) return { words, min: size }
  if (/恰好|正好|exactly/i.test(op)) return { words, min: size, max: size }
  return { words, max: size }
}

function normalizeMath(text) {
  return text
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replaceAll('\\times', '*')
    .replaceAll('\\div', '/')
    .replace(/[×·]/g, '*')
    .replaceAll('÷', '/')
    .replace(/[−－]/g, '-')
    .replaceAll('＋', '+')
    .replaceAll('＝', '=')
    .replaceAll('（', '(')
    .replaceAll('）', ')')
}

// Accept a small, complete grammar of decimal arithmetic. No eval, identifiers,
// exponents, code, or substring extraction. Bound both bigint sizes and nesting.
function calculate(text) {
  if (!text || text.length > 240 || /[^0-9.+*/()\s-]|\d\s+\d/.test(text)) return
  const source = text.replace(/\s/g, '')
  let pos = 0
  let operations = 0
  const decimal = /(\d{1,18})(?:\.(\d{1,12}))?/y
  function factor(depth) {
    const sign = source[pos] === '-' ? -1n : 1n
    if (source[pos] === '-' || source[pos] === '+') pos++
    if (source[pos] === '(' && depth < 12) {
      pos++
      const value = expression(depth + 1)
      if (!value || source[pos++] !== ')') return
      return [sign * value[0], value[1]]
    }
    decimal.lastIndex = pos
    const match = decimal.exec(source)
    if (!match) return
    pos = decimal.lastIndex
    const fraction = match[2] ?? ''
    return [sign * BigInt(match[1] + fraction), 10n ** BigInt(fraction.length)]
  }
  function term(depth) {
    const left = factor(depth)
    if (!left) return
    let [a, b] = left
    while (source[pos] === '*' || source[pos] === '/') {
      const operator = source[pos++]
      const right = factor(depth)
      if (!right || (operator === '/' && !right[0])) return
      operations++
      a *= operator === '*' ? right[0] : right[1]
      b *= operator === '*' ? right[1] : right[0]
    }
    return [a, b]
  }
  function expression(depth) {
    const left = term(depth)
    if (!left) return
    let [a, b] = left
    while (source[pos] === '+' || source[pos] === '-') {
      const operator = source[pos++]
      const right = term(depth)
      if (!right) return
      operations++
      a = a * right[1] + (operator === '+' ? 1n : -1n) * b * right[0]
      b *= right[1]
    }
    return [a, b]
  }
  const result = expression(0)
  return result && pos === source.length ? { value: result, operations, source } : undefined
}

function equality(left, right) {
  if (!left?.operations || !right || right.operations) return
  const [a, b] = left.value
  const [c, d] = right.value
  // An inexact decimal may be a rounded result rather than an error.
  const diff = a * d - c * b
  const abs = (n) => (n < 0n ? -n : n)
  if (diff !== 0n && abs(diff) < abs(b)) return
  return a * d === c * b
}

const expressionInText = /\d[\s)]*[-+*/]\s*[-+(\d]/

function directCalculation(prompt) {
  const normalized = normalizeMath(prompt)
  const target = expressionInText.test(normalized)
  if (/^\d{4}[-/]\d\d?[-/]\d\d?$/.test(normalized)) return
  if (prompt.length > 320) return target ? { ambiguous: true } : undefined
  const [question, ...rest] = normalized.split(/[，。！？?；;!\n]|[,.](?!\d)/)
  const expr = question
    .replace(
      /^(?:(?:请问|请[你您]?|麻烦您?|帮我|帮忙|能否|可否|能不能|please\b|(?:could|can|would) you\b|help me\b)\s*){0,5}(?:计算|求值|算|求|what is|calculate|compute|evaluate|solve)?(?:一下)?\s*[:：]?\s*/i,
      '',
    )
    .replace(/(?:等于多少|是多少|=)?\s*[?？。]?\s*$/, '')
  const direct = calculate(expr)
  if (!direct?.operations) return target ? { ambiguous: true } : undefined
  // Separate presentation instructions from the expression. A second
  // mathematical question makes the target ambiguous, never award a point
  // merely because an unrelated equation in the answer happens to be true.
  for (const part of rest) {
    const clause = part.trim()
    if (!clause) continue
    if (expressionInText.test(clause)) return { ambiguous: true }
    if (
      !lineRequest.test(clause) &&
      !jsonRequest.test(clause) &&
      !jsonOnly.test(clause) &&
      !/^(?:请|最后|只需?|仅需?){0,4}(?:写|给[出我]?|返回|输出|回复)?(?:一个|最终)?(?:数字|答案|结果)|^(?:不要|无需|不用)(?:解释|过程|步骤)|^(?:(?:please|just|only|return|write|output|give|show|a|the|final)\s+){0,7}(?:answer|result|number|no explanation)\b/i.test(
        clause,
      )
    )
      return { ambiguous: true }
  }
  return direct
}

function arithmetic(prompt, answer, direct) {
  if (answer.length > 32_000 || /错误|错例|举反例|纠错|incorrect|false|wrong|counterexample/i.test(prompt))
    return
  const normalized = normalizeMath(answer)
  if (direct?.ambiguous) return
  if (direct?.operations) {
    const number = normalized
      .replace(/^(?:答案|结果|answer|result)\s*(?:为|是|is|[:：])\s*/i, '')
      .replace(/[。.]$/, '')
      .replace(/^\\\((.*)\\\)$/, '$1')
    // A correct intermediate or unrelated equation doesn't answer a direct
    // calculation. Only score a complete reply with the requested value.
    const sides = number.split('=')
    if (sides.length === 1) return equality(direct, calculate(number))
    if (sides.length !== 2) return
    const left = calculate(sides[0])
    if (!left?.operations) return
    // Equal values alone are insufficient: 2 × 2 is not the submitted 2 + 2.
    // Permit redundant parentheses around the complete expression.
    const expression = (source) => {
      while (source.startsWith('(') && source.endsWith(')') && calculate(source.slice(1, -1)))
        source = source.slice(1, -1)
      return source
    }
    if (expression(left.source) !== expression(direct.source)) return
    return equality(direct, calculate(sides[1]))
  }
  // Ignore code and quotes. Verify only standalone equalities with a numeric RHS.
  if (!normalized.includes('=')) return
  let passed
  let fenced = false
  let count = 0
  for (const line of normalized.split(/\r\n?|\n/)) {
    if (/^\s*(?:~~~|\x60\x60\x60)/.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced || /^\s*>/.test(line) || /[≈≠]|错误|举例|错例|不对|原式|incorrect|wrong|false/i.test(line))
      continue
    for (let part of line.split(/[，。；;：:]/)) {
      if (part.length > 300 || !part.includes('=') || ++count > 64) continue
      part = part
        .trim()
        .replace(/^\\\((.*)\\\)$/, '$1')
        .replace(/\.$/, '')
      const sides = part.split('=')
      if (sides.length !== 2) continue
      const lhs = sides[0].replace(/^[\p{Script=Han}]{1,20}(?:是|为|共)/u, '')
      const rhs = sides[1].replace(/(?:个|件|元|千克|人|次|本|杯|箱|天|小时|分钟|秒)$/, '')
      const ok = equality(calculate(lhs), calculate(rhs))
      if (ok === false) return false
      if (ok === true) passed = true
    }
  }
  return passed
}

// Treat the source text of a translation, transcript or example as data, even
// if the user pasted it without quotes or on a new line. When unsure, abstain.
const literalTask =
  /原样|逐字|复述|抄写|原文[：:]|(?:示例|例子)[：:]|\b(?:transcribe|verbatim|repeat exactly|example\s*:|source text\s*:)/i
const ambiguous =
  /[?？]|如何|怎么|为何|为什么|能否|是否|可不可以|什么意思|为例|举例|哪些|或(?:者)?\s*(?:文本|文字|表格|纯|markdown|csv|json)|\b(?:how|why|what|whether|example|can i|can you|should|may|instructions? say|instead of|rather than|or(?!\s+(?:less|fewer)\b)|if possible)\b/i
const negated =
  /别(?:再|给|用|输出|返回|写|回复|生成)|不要|不必|无需|禁止|避免|不用|不得|不想|不需要|不应该|不允许|不能|\b(?:do not|don['’]t|never|avoid|without (?:using |returning |outputting )?json|no need to|not required|not to)\b/i

// Alternatives are often given in the following clause. Apply this only to
// explicit permissions or preferences, never to "do not use Markdown".
const formatChoice =
  /(?:也(?:可以|可|接受|允许)|还可以|优先|尽量|建议使用)\s*(?:用|使用|输出|返回|给出|为)?\s*(?:纯文本|文本|文字|表格|markdown|csv|json)|(?:纯文本|文本|文字|表格|其他格式|markdown|csv|json)\s*(?:格式)?\s*(?:也可以|也行|也可|均可|都可以|优先)|\b(?:markdown|csv|plain text|text|other formats?|json)\s+(?:is |are )?(?:also )?(?:fine|ok(?:ay)?|allowed|accepted|acceptable|optional|preferred)\b|\b(?:you (?:may|can) also|alternatively|feel free to)\s+(?:use|return|output|provide)\s+(?:plain text|markdown|csv|json)\b/iu

const finalDirection = /^(?:最后|最终|成品|译文|finally\b|for (?:the )?final (?:output|answer)\b)\s*/i
const continuation = /^(?:并且?|然后|随后|接着|and\b|then\b)\s*/i

function instructions(prompt) {
  const keys = new Set()
  const jsonTypes = new Set()
  const limits = []
  const direct = directCalculation(prompt)
  const text = prompt
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/不(?:可以|能|可|得|要)(超过|少于|多于|低于)/g, '不$1')
    .replace(
      /(?:[：:]\s*)?(?:“[^“”]*”|‘[^‘’]*’|「[^「」]*」|"[^"]*"|'[^'\n]*'|\x60[^\x60\n]+\x60)/g,
      '\ufffc',
    )
    // A closing quote delimits its source even without adjacent punctuation.
    .replace(/\ufffc[ \t]*(?=最后|最终|并且?|随后|然后|\b(?:finally|and|then)\b)/gi, '\ufffc，')
    .replace(/(最后|最终|finally\b)\s*[,，]\s*/gi, '$1 ')
    // Keep a comma before an explicit alternative within the same clause.
    .replace(/[，,]\s*(?=或(?:者)?|\bor\b)/gi, ' ')
  let fenced = false
  let literal = false
  // A rule on the first deliverable cannot grade a composite answer. Only
  // abstain from format checks. Independent arithmetic is still checkable.
  const moreOutput =
    /(?:再|然后|另起|接着|随后|另外|并且?)\s*(?:请|再)?(?:列|给|写|说明|解释|分析|附|补充|输出|返回|提供|分段)|\b(?:then|and|also|followed by)\s+(?:please\s+)?(?:list|give|add|write|explain|summari[sz]e|describe|provide|return|output|append|show|[a-z]+ bullet points?)\b/i
  let parts = false
  let source = false
  let editing = false
  let optionalFormat = false
  let standaloneLine = false
  let closedSource = false
  for (const line of text.split(/\r\n?|\n/)) {
    if (/^\s*(?:~~~|\x60\x60\x60)/.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced || /^\s*>/.test(line)) continue
    // Keep a short local label attached to its limit, e.g. “摘要，10字以内”.
    const labeled = line.replace(
      /(摘要|概要|标题|字段|正文|\b(?:summary|title|abstract|heading))\s*[,，]\s*(?=\d|不超过|最多|限|at most|up to)/gi,
      '$1 ',
    )
    const quoted = labeled.includes('\ufffc')
    for (const part of labeled.split(/(?<=[?？])|[。；，;！!]|[,.](?!\d)/)) {
      if (source) break
      let clause = part.replaceAll('\ufffc', ' ').trim()
      const edit = clause.match(editVerb)
      const translation = /\btranslation\b/i.test(clause)
      if (edit || translation || literalTask.test(clause)) {
        literal = true
        editing = !!edit || translation
        closedSource ||= quoted
        // An unquoted payload after a source delimiter may contain arbitrary
        // directions. Preserve explicit requirements before that delimiter.
        const boundary = clause.search(/[:：]/)
        if (boundary >= 0) {
          source = true
          clause = clause.slice(0, boundary)
        }
        if (!edit || edit.index >= clause.length) continue
        const tail = clause
          .slice(edit.index + edit[0].length)
          .match(/(?:并且?|最后|最终|然后|随后|\b(?:and|then|finally)\s+)(.+)$/i)
        const prefix = clause.slice(0, edit.index).trim()
        if (tail) clause = tail[1].trim()
        else if (jsonRequest.test(prefix) || lineRequest.test(prefix)) clause = prefix
        else continue
      }
      if (literal) {
        if (!editing && !finalDirection.test(clause)) continue
        clause = clause.replace(continuation, '').replace(finalDirection, '')
      }
      const jsonClause = /json\b/i.test(clause)
      const preference = jsonClause && /\b(?:if you can|if available|preferably)\b/i.test(clause)
      if ((preference || formatChoice.test(clause)) && !negated.test(clause)) optionalFormat = true
      if (/(?:或|任选|均可|都可以)/.test(clause)) continue
      if (ambiguous.test(clause) || negated.test(clause.replace(/\bdo not exceed\b/gi, ''))) continue
      // "Extract fields and return JSON" states the final format. "Return
      // JSON, then explain" constrains only the first part of the response.
      const at = clause.search(moreOutput)
      if (
        at !== -1 &&
        (keys.has('json') ||
          keys.has('line') ||
          limits.length ||
          /json\b|一行|单行|\bline\b/i.test(clause.slice(0, at)))
      )
        parts = true
      if (
        jsonOnly.test(clause) ||
        (jsonRequest.test(clause) &&
          !/json\s*(?:schema|lines|l\b|示例|文件|解析|或|files?|parsers?|examples?)|代码块|code block/i.test(
            clause,
          ))
      ) {
        keys.add('json')
        if (/json\s*(?:数组|arrays?\b)/i.test(clause)) jsonTypes.add('array')
        if (/json\s*(?:对象|objects?\b)/i.test(clause)) jsonTypes.add('object')
      }
      if (!partLabel.test(clause)) {
        if (lineRequest.test(clause) && !lineChoice.test(clause)) {
          keys.add('line')
          if (!jsonClause) standaloneLine = true
        }
        const limit = lengthLimit(clause)
        if (limit) limits.push({ ...limit, jsonClause })
      }
      if (/算式|计算(?!机|器)|列式|求和|\b(?:calculate|compute|arithmetic|equation)\b/i.test(clause))
        keys.add('arithmetic')
    }
    // A new line after an unbounded editing request can itself be the
    // source. Do not treat its contents as directions for the final output.
    if (editing && !closedSource) source = true
  }
  if (optionalFormat) {
    keys.delete('json')
    if (!standaloneLine) keys.delete('line')
  }
  const applicable = limits.filter((limit) => !optionalFormat || !limit.jsonClause)
  if (applicable.length === 1) keys.add('length')
  if (keys.has('line') && /第[二2]行(?:写|输出|说明|返回)|\b(?:on |in )?(?:the )?second line\b/i.test(text))
    parts = true
  if (keys.has('json') && /另附|附上(?:一段)?(?:解释|说明)|\bappend (?:an? )?explanation\b/i.test(text))
    parts = true
  if (parts) {
    keys.delete('json')
    keys.delete('line')
    keys.delete('length')
  }
  if (direct?.operations) keys.add('arithmetic')
  return {
    keys,
    limit: applicable[0],
    direct,
    literal,
    jsonType: jsonTypes.size === 1 ? [...jsonTypes][0] : undefined,
  }
}

export function checkInstructions(prompt) {
  if (typeof prompt !== 'string' || prompt.length > 12000) return []
  return [...instructions(prompt.trim()).keys]
}

export function unverifiedArithmetic(prompt, checked) {
  if (checked.includes('arithmetic') || typeof prompt !== 'string' || prompt.length > 12000) return false
  const { keys, direct, literal } = instructions(prompt.trim())
  return !literal && (keys.has('arithmetic') || direct?.ambiguous === true)
}

export function checkAnswer(prompt, answer) {
  const checked = [],
    failed = []
  if (
    typeof prompt !== 'string' ||
    typeof answer !== 'string' ||
    prompt.length > 12000 ||
    answer.length > 1_048_576
  )
    return { checked, failed }
  const { keys, limit, direct, literal, jsonType } = instructions(prompt.trim())
  const text = answer.trim()
  function record(key, ok) {
    if (ok === undefined) return
    checked.push(key)
    if (!ok) failed.push(key)
  }
  if (keys.has('json')) {
    try {
      const value = JSON.parse(text)
      record(
        'json',
        jsonType === 'array'
          ? Array.isArray(value)
          : jsonType === 'object'
            ? !!value && typeof value === 'object' && !Array.isArray(value)
            : true,
      )
      if (direct?.operations && typeof value === 'number')
        record('arithmetic', arithmetic(prompt, text, direct))
    } catch {
      record('json', false)
    }
  }
  if (keys.has('line')) record('line', !!text && !/[\n\r\u2028\u2029]/.test(text))
  if (keys.has('length')) {
    let size = 0
    if (limit.words) {
      for (const _ of text.matchAll(/\S+/g)) size++
    } else {
      for (const _ of text) size++
    }
    record('length', size >= (limit.min ?? 0) && size <= (limit.max ?? Infinity))
  }
  if (!keys.has('json') && !literal) record('arithmetic', arithmetic(prompt, text, direct))
  return { checked, failed }
}

export function checkMessage(failed, language) {
  const en = language === 'en'
  const messages = {
    json: en ? 'Return only valid JSON, without code fences.' : '仅返回合法 JSON，不加代码围栏。',
    line: en ? 'Use a single line.' : '只用一行回答。',
    length: en ? 'Respect the requested length.' : '遵守题目规定的长度。',
    arithmetic: en ? 'Recalculate and verify the arithmetic.' : '重新计算并核对算式。',
  }
  return [...new Set(failed)]
    .filter((key) => Object.hasOwn(messages, key))
    .map((key) => messages[key])
    .join(en ? ' ' : '')
}
