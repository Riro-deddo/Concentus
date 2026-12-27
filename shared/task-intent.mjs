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
  const transformation =
    /^(?:请|麻烦|帮忙|帮我|只需?|仅需?|仅仅|please\s+|only\s+|just\s+|could you\s+|help me\s+){0,5}(?:用(?:英|中|日|法|德)文)?(?:(?:将|把)[^，。！？；\n]{0,500}(?:翻译|译成|译为)|翻译|译成|译为|润色|改错|纠正错别字|改写|缩写|translate\b|proofread\b|rephrase\b|rewrite\b)/i
  const additionalWork =
    /(?:并且?|然后|同时|再|另请|[，。！？；\n]|[.;,!?]\s+|\b(?:and|then|also)\s+)\s*(?:请|再|please\s+)?(?:分析|审[查核阅]|评估|比较|对比|核实|验证|讨论|(?:指出|识别|列出|找出)[^，。；\n]{0,80}(?:风险|问题|隐患)|analy[sz]e\b|review\b|assess\b|evaluate\b|compare\b|verify\b|discuss\b|(?:identify|list|flag|point out)\b[^.;!?\n]{0,80}\b(?:risks?|issues?|problems?)\b)/i
  return { text, writing: transformation.test(text) && !additionalWork.test(text.split(/[:：]/, 1)[0]) }
}
