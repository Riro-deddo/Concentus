export const validModel = /^[a-z0-9][a-z0-9_.:/-]{0,127}(?:\[1m\])?$/i
export const localTag = (model) => !!model && !/(?:^|[_.:/-])cloud(?:$|[_.:/-])/i.test(model)
