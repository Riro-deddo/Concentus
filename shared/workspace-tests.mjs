// Compare a module to its nearest test, not just its name. Reused by local
// file suggestions and the independent (explicitly approved) copy checks.
const testName = /(?:^|\/)(?:tests?|__tests__|spec)\/|(?:^|\/)test_|[._-](?:spec|test)\.[^./]+$/i

export function isTestPath(path) {
  return testName.test(path)
}

function stem(path) {
  return path
    .split('/')
    .at(-1)
    .replace(/\.[^.]+$/, '')
    .replace(/[._-](test|spec)$/i, '')
    .replace(/^test_/i, '')
}

function family(path) {
  return path
    .split('/')
    .slice(0, -1)
    .filter((s) => !/^(src|lib|tests?|spec|__tests__)$/i.test(s))
    .join('/')
}

export function pairedFiles(path, files) {
  const name = stem(path)
  if (!name) return []
  const tests = isTestPath(path)
  const sameName = files.filter((p) => isTestPath(p) !== tests && stem(p) === name)
  const parent = family(path)
  const sameFamily = sameName.filter((p) => family(p) === parent)
  if (sameFamily.length) return sameFamily
  if (sameName.length !== 1 || /^(index|main|app|init)$/i.test(name)) return []
  const other = family(sameName[0])
  // Allow a package-level test for a nested module, but never a test in
  // a sibling package solely because there is no closer match.
  return !parent || !other || parent.startsWith(other + '/') || other.startsWith(parent + '/') ? sameName : []
}
