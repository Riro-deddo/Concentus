// Routing and history should agree on what was requested. Discard quoted data
// and declined actions only for classification. Keep the user's task intact.
export function taskIntent(prompt) {
  const text = prompt
    .trim()
    .replace(/“[^“”]*”|‘[^‘’]*’|「[^「」]*」|"[^"\n]*"|'[^'\n]*'|\x60[^\x60\n]*\x60/g, ' ')
    .replace(
      /(?:不需要|无需|不必|不要|不用)(?:(?:分析|审查|审核|评估|验证|核实|比较|讨论|对比)(?:或|和|及|、)?)+/g,
      '',
    )
    .replace(
      /\b(?:no need to|do not|don't|without)\s+(?:analy[sz]e|analysis|review|compare|discuss|verify|discussion|assess|evaluate)(?:\s+(?:or|and)\s+(?:analy[sz]e|analysis|review|compare|discuss|verify|discussion|assess|evaluate))*\b/gi,
      '',
    )
    .trim()
  const transformation =
    /^(?:请|帮我|只需?|仅需?|仅仅|please\s+|only\s+|just\s+){0,5}(?:用(?:英|中|日|法|德)文)?(?:(?:将|把)[^，。！？；\n]{0,500}(?:翻译|译成|译为)|翻译|译成|译为|润色|改错|纠正错别字|改写|缩写|translate\b|proofread\b|rephrase\b|rewrite\b)/i
  const additionalWork =
    /(?:并且?|然后|同时|再|另请|[，。！？；\n]|[.;,!?]\s+|\b(?:and|then|also)\s+)\s*(?:请|再|please\s+)?(?:分析|审[查核阅]|评估|比较|对比|核实|验证|讨论|analy[sz]e\b|review\b|assess\b|evaluate\b|compare\b|verify\b|discuss\b)/i
  return { text, writing: transformation.test(text) && !additionalWork.test(text) }
}
