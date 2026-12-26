// v0.10 and earlier rejected larger batches. Keep the original page usable while
// that process is running without ever resubmitting an unsuccessful paid request.
export const exceedsLegacyCapacity = (spec) => spec.steps.length > 6
