// Keep literal whitespace, indentation, symbols and Unicode distinctions.
// Ignore only line endings, the reply header and simple prose sentence endings.
export function contentKey(text) {
  const key = text
    .replace(/\r\n/g, '\n')
    .replace(/^(?:回应|reply(?: to)?)[ \t]*#[ \t]*\d+[ \t]*[,:，：、。—]?[ \t]*\n?/iu, '')
  return key.replace(/^(\p{Script=Han}{2,}|[a-z]+(?: [a-z]+)+)[。.!！]$/iu, '$1')
}

// Only whole, unqualified filler phrases are quiet. An objection, question
// mark or new evidence after an apparent agreement must remain visible.
export function quietReply(key) {
  if (key.length > 120) return false
  const phrase = key.trim().replace(/[。.!！]+$/u, '')
  return (
    /^(?:同意|赞同|无异议|同上|(?:i )?agree|agreed|no objections?|same here)$/iu.test(phrase) ||
    /^(?:(?:同意|赞同|无异议)[，,。 ]+)?(?:无|暂无|没有)(?:任何|其他|其它|更多|新的?)?(?:补充|观点|意见|建议|内容)$/u.test(
      phrase,
    ) ||
    /^(?:(?:(?:i )?agree|agreed|no objections?)[., ]+)?(?:nothing (?:else |more )?to add|no (?:new|further|additional) (?:ideas?|points?|comments?|suggestions?))$/iu.test(
      phrase,
    )
  )
}

export function noNewPoints(previous, replies) {
  const old = new Set(previous.filter((p) => p.report && !p.shortened).map((p) => contentKey(p.report)))
  return replies.every(({ report, shortened }) => {
    if (shortened || !report) return false
    const key = contentKey(report)
    return old.has(key) || quietReply(key)
  })
}
