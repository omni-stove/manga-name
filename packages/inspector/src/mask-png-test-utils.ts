/**
 * テストが encodeMaskPng の出力を画素に戻すための道具。テストブロックの中から `await import` で読む。
 * 圧縮は実行環境の DecompressionStream で解き、フィルタは encodeMaskPng が書く 0（None）だけを扱う。
 */

/** jsdom の Blob は arrayBuffer を持たないことがあるので、あれば FileReader で読む */
function bytesOf(blob: Blob): Promise<Uint8Array> {
  if (typeof FileReader === 'undefined') return blob.arrayBuffer().then((b) => new Uint8Array(b))
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new DecompressionStream('deflate')
  const writer = stream.writable.getWriter()
  const reader = stream.readable.getReader()
  const parts: Uint8Array[] = []
  const read = async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      parts.push(value)
    }
  }
  await Promise.all([writer.write(data.slice()).then(() => writer.close()), read()])
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

/** PNG の寸法、ビット深度と色の種類、行優先のグレーの画素列 */
export async function decodeMaskPng(blob: Blob) {
  const png = await bytesOf(blob)
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  let width = 0
  let height = 0
  let depthAndColor: number[] = []
  const idat: Uint8Array[] = []
  for (let i = 8; i < png.length; ) {
    const length = view.getUint32(i)
    const type = new TextDecoder().decode(png.subarray(i + 4, i + 8))
    const data = png.subarray(i + 8, i + 8 + length)
    if (type === 'IHDR') {
      width = view.getUint32(i + 8)
      height = view.getUint32(i + 12)
      depthAndColor = [data[8] ?? -1, data[9] ?? -1]
    }
    if (type === 'IDAT') idat.push(data)
    i += 12 + length
  }
  const joined = new Uint8Array(idat.reduce((n, d) => n + d.length, 0))
  let offset = 0
  for (const d of idat) {
    joined.set(d, offset)
    offset += d.length
  }
  const raw = await inflate(joined)
  const pixels = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    if (raw[y * (width + 1)] !== 0) throw new Error('only filter type 0 is supported')
    pixels.set(raw.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)), y * width)
  }
  return { width, height, depthAndColor, pixels }
}
