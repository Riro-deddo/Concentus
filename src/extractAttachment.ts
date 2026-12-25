import { t } from './i18n'

const limit = 200000
const mib = 1024 * 1024
const image = new Set(['png', 'jpeg', 'webp'])
const documentType = new Set(['pdf', 'docx', 'xlsx'])

function failure(code: string) {
  switch (code) {
    case 'long':
      return t(
        '文件展开过大或正文超过 20 万字符，请拆分后再试。',
        'The expanded file is too large or exceeds 200,000 characters. Split it first.',
      )
    case 'pages':
      return t('一次最多提取 150 页 PDF，请先拆分。', 'Split PDFs longer than 150 pages first.')
    case 'timeout':
      return t('本机识别超时，请换用更小的文件。', 'Local extraction timed out. Try a smaller file.')
    case 'dimensions':
      return t(
        '图片最多 1200 万像素，单边不超过 8192 像素。请裁剪后再试。',
        'Crop the image to 12 megapixels or less, up to 8192 px per side.',
      )
    case 'image':
      return t(
        '未识别到文字，请提供清晰的中英文 PNG、JPEG 或 WebP 静态图片。',
        'No text recognized. Try a clear PNG, JPEG or WebP image with English or Chinese text.',
      )
    case 'pdf':
      return t(
        '无法提取 PDF 文字。请解除密码或把扫描页另存为图片。',
        'No PDF text could be extracted. Unlock the document or save scanned pages as images.',
      )
    case 'office':
      return t(
        '未读到 Office 正文。请选用未加密的 DOCX 或 XLSX 文件。',
        'No Office text found. Choose an unencrypted DOCX or XLSX file.',
      )
    case 'macro':
      return t(
        '不支持含宏的文件，请另存为 DOCX 或 XLSX。',
        'Macros are not supported. Save a DOCX or XLSX copy without macros.',
      )
    default:
      return t(
        '请添加非空 UTF-8 文本、PDF、DOCX、XLSX 或中英文截图。',
        'Choose nonempty UTF-8 text, PDF, DOCX, XLSX or a screenshot with English or Chinese text.',
      )
  }
}

async function inWorker(worker: Worker, type: string, buffer: ArrayBuffer) {
  let timer: number | undefined
  try {
    return await new Promise<string>((resolve, reject) => {
      timer = window.setTimeout(() => reject(Error('timeout')), 45000)
      worker.onerror = () => reject(Error('worker'))
      worker.onmessageerror = () => reject(Error('worker'))
      worker.onmessage = ({ data }) =>
        typeof data?.text === 'string' ? resolve(data.text) : reject(Error(data?.code))
      worker.postMessage({ type, buffer, limit }, [buffer])
    })
  } finally {
    clearTimeout(timer)
    worker.terminate()
  }
}

async function extract(file: File) {
  const extension = file.name.toLowerCase().split('.').at(-1)!
  const imageType = file.type.match(/^image\/(png|jpeg|webp)$/i)?.[1].toLowerCase()
  const type = imageType ?? (extension === 'jpg' ? 'jpeg' : extension)
  if (file.type.startsWith('image/') && !image.has(type)) throw Error(failure('image'))
  const rich = image.has(type) || documentType.has(type)
  if (file.size > (rich ? 12 : 1) * mib)
    throw Error(
      rich
        ? t('单个文档或图片不能超过 12 MiB。', 'Documents and images are limited to 12 MiB per file.')
        : t('单个文本文件不能超过 1 MiB。', 'Text files are limited to 1 MiB each.'),
    )
  const fallback = image.has(type) ? 'image' : type === 'pdf' ? 'pdf' : rich ? 'office' : 'text'
  try {
    const bytes = await file.arrayBuffer()
    let text: string
    if (image.has(type)) {
      text = await inWorker(new Worker('/assets/ocrText.js'), type, bytes)
    } else if (type === 'pdf') {
      const { pdfText } = await import('./pdfText')
      text = await pdfText(bytes, limit)
    } else if (type === 'docx' || type === 'xlsx') {
      text = await inWorker(
        new Worker(new URL('./officeText.ts', import.meta.url), { type: 'module' }),
        type,
        bytes,
      )
    } else {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    }
    if (text.length > limit) throw Error('long')
    if (!text.trim() || /[\x00-\x08\x0b\x0e-\x1f]/.test(text)) throw Error('empty')
    return text
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    throw Error(failure(['long', 'pages', 'timeout', 'dimensions', 'macro'].includes(code) ? code : fallback))
  }
}

// Bound peak memory when multiple files are dropped together, including when
// they originate in different composers. Do not retain the previous result.
let idle = Promise.resolve()
export function extractAttachment(file: File): Promise<string> {
  const job = idle.then(() => extract(file))
  idle = job.then(
    () => {},
    () => {},
  )
  return job
}
