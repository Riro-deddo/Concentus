// Plan and grade editing tasks with the same verbs. A pasted instruction can
// be part of the text to edit even when there are no quotation marks.
export const editVerb =
  /翻译|译成|译为|润色|改错|纠正错别字|改写|缩写|校对|校订|\b(?:translate|proofread|rephrase|rewrite|polish|copyedit)\b/i
const transformation = new RegExp(
  /^(?:(?:请[你您]?|烦请|麻烦[你您]?|可否|能否|能不能|可以|帮忙|帮我|只需?|仅需?|仅仅|先|please\b|only\b|just\b|(?:can|could|would) you\b|help me\b)\s*){0,6}(?:用(?:英|中|日|法|德)文)?(?:(?:将|把)[^，。！？；\n]{0,500})?/
    .source +
    '(?:' +
    editVerb.source +
    ')',
  'i',
)

// Routing and history should agree on what was requested. Discard quoted data
// and declined actions only for classification. Keep the user's task intact.
export function taskIntent(prompt) {
  const text = prompt
    .trim()
    .replace(/(?:[：:]\s*)?(?:“[^“”]*”|‘[^‘’]*’|「[^「」]*」|"[^"\n]*"|'[^'\n]*'|\x60[^\x60\n]*\x60)/g, ' ')
    .replace(
      /(?:不需要|无需|不必|不要|不用)(?:分析|审查|审核|评估|验证|核实|比较|讨论|对比)[^，。；！？,\n]*/g,
      '',
    )
    .replace(
      /\b(?:no need to|do not|don't|without)\s+(?:analy[sz]e|analysis|review|compare|discuss|verify|discussion|assess|evaluate)\b[^,.;!?\n]*/gi,
      '',
    )
    .trim()
  if (!transformation.test(text)) return { text, writing: false }
  // Quoted payloads were removed above. After an unquoted source delimiter
  // a pasted sentence is data, unless a new line explicitly resumes the task.
  const boundary = text.search(/[:：\n]/)
  let request = text
  if (boundary >= 0) {
    const [, ...lines] = text
      .slice(boundary + 1)
      .trimStart()
      .split('\n')
    const additions = lines.filter((line) =>
      /^\s*(?:此外|另外|另请|随后|接着|然后|next\b|then\b|also\b|in addition\b)/i.test(line),
    )
    request = [text.slice(0, boundary), ...additions].join('\n')
  }
  const additionalWork =
    /(?:并且?|然后|随后|接着|同时|再|另外|此外|另请|[，。！？；\n]|[.;,!?]\s+|\b(?:and|then|next|also|in addition|afterwards?)\s+)\s*(?:(?:请[你您]?|帮忙|帮我|再|please\b)\s*){0,3}(?:分析|审[查核阅]|评估|比较|对比|核实|验证|讨论|(?:指出|识别|列出|找出|给出|提供|说明|描述|做|进行|补充|附上)[^，。；\n]{0,80}(?:风险|问题|隐患)|analy[sz]e\b|review\b|assess\b|evaluate\b|compare\b|verify\b|discuss\b|(?:identify|list|flag|point out|provide|give|explain|describe|outline|include|add|perform|conduct)\b[^.;!?\n]{0,80}\b(?:risks?|issues?|problems?)\b)/i
  const extraAnalysis = additionalWork.test(request)
  return { text, writing: !extraAnalysis, extraAnalysis }
}
