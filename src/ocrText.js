// Classic worker, served only by the local application. The page itself has no
// permission to compile WebAssembly. No image bytes or filenames are sent out.
importScripts('/assets/ocrCore.js')

// Reject oversized canvases before asking the browser to decode the image.
// Decode and re-encode as PNG to keep untrusted metadata out of the OCR engine.
function dimensions(buffer, type) {
  const data = new DataView(buffer)
  const tag = (offset) => data.getUint32(offset)
  const byte = (offset) => data.getUint8(offset)
  if (type === 'png' && tag(0) === 0x89504e47 && tag(4) === 0x0d0a1a0a && tag(12) === 0x49484452)
    return [tag(16), tag(20)]
  if (type === 'webp' && tag(0) === 0x52494646 && tag(8) === 0x57454250) {
    const variant = tag(12)
    if (variant === 0x56503858 && !(byte(20) & 2)) {
      const size = (i) => 1 + byte(i) + (byte(i + 1) << 8) + (byte(i + 2) << 16)
      return [size(24), size(27)]
    }
    if (variant === 0x5650384c && byte(20) === 47) {
      const sizes = data.getUint32(21, true)
      return [1 + (sizes & 0x3fff), 1 + ((sizes >>> 14) & 0x3fff)]
    }
    if (variant === 0x56503820) return [data.getUint16(26, true) & 0x3fff, data.getUint16(28, true) & 0x3fff]
  }
  if (type === 'jpeg' && data.getUint16(0) === 0xffd8) {
    let i = 2
    while (i + 9 <= data.byteLength && byte(i) === 0xff) {
      while (byte(i) === 0xff) i++
      const marker = byte(i++)
      if ([0xc0, 0xc1, 0xc2].includes(marker)) return [data.getUint16(i + 5), data.getUint16(i + 3)]
      if (marker === 0xda || marker === 0xd9 || data.getUint16(i) < 2) break
      i += data.getUint16(i)
    }
  }
  throw Error('invalid')
}

function check(width, height) {
  if (!width || !height || width > 8192 || height > 8192 || width * height > 12000000)
    throw Error('dimensions')
}

async function readImage(buffer, type) {
  check(...dimensions(buffer, type))
  const image = await createImageBitmap(new Blob([buffer], { type: 'image/' + type }))
  const { width, height } = image
  check(width, height)
  const scale = width * height < 1200000 && Math.max(width, height) <= 2048 ? 2 : 1
  const canvas = new OffscreenCanvas(width * scale, height * scale)
  const context = canvas.getContext('2d')
  context.fillStyle = 'white'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  image.close()
  const png = await canvas.convertToBlob({ type: 'image/png' })
  const runtime = await TesseractCore({ TesseractProgress() {} })
  for (const language of ['eng', 'chi_sim']) {
    const name = language + '.traineddata'
    const response = await fetch('/assets/' + name, { redirect: 'error', mode: 'same-origin' })
    if (!response.ok) throw Error('data')
    runtime.FS.writeFile('/' + name, new Uint8Array(await response.arrayBuffer()))
  }
  const api = new runtime.TessBaseAPI()
  try {
    if (api.Init(null, 'chi_sim+eng', 1, null) !== 0) throw Error('init')
    api.SetVariable('tessedit_pageseg_mode', '11')
    api.SetVariable('user_defined_dpi', '240')
    runtime.FS.writeFile('/input', new Uint8Array(await png.arrayBuffer()))
    if (api.SetImageFile(1, 0) === 1 || api.Recognize(null) < 0) throw Error('recognize')
    return api.GetUTF8Text().trim()
  } finally {
    api.End()
  }
}

self.onmessage = async ({ data: { buffer, type } }) => {
  try {
    self.postMessage({ text: await readImage(buffer, type) })
  } catch (error) {
    self.postMessage({ code: error.message === 'dimensions' ? 'dimensions' : 'image' })
  }
}
