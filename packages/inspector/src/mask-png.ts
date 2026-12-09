/**
 * 塗った範囲を白、それ以外を黒にした 8 bit グレースケールの PNG を作る。
 * @manga/ai の encodeGrayPng を使わないのは、inspector から読めるのが @manga/schema・i18n・ui に限られるため
 * （packages 同士は apps/web が配線する規約）。
 */

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(new TextEncoder().encode(type), 4)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

/** zlib 形式で圧縮する。書き込みと読み出しを並べないと、背圧で書き込みが止まったままになる */
async function deflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new CompressionStream('deflate')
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
  await Promise.all([writer.write(data).then(() => writer.close()), read()])
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

/** width × height の行優先の 0 / 1 を、1 を白、0 を黒にした PNG の Blob にする */
export async function encodeMaskPng(
  width: number,
  height: number,
  bits: Uint8Array,
): Promise<Blob> {
  if (bits.length !== width * height) throw new Error('bits does not match width * height')
  const raw = new Uint8Array((width + 1) * height)
  for (let y = 0; y < height; y++) {
    const row = y * (width + 1) + 1
    for (let x = 0; x < width; x++) raw[row + x] = bits[y * width + x] ? 255 : 0
  }
  const ihdr = new Uint8Array(13)
  const view = new DataView(ihdr.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  ihdr.set([8, 0, 0, 0, 0], 8)
  return new Blob(
    [
      Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', await deflate(raw)),
      chunk('IEND', new Uint8Array(0)),
    ],
    { type: 'image/png' },
  )
}

if (import.meta.vitest) {
  const { expect, test } = import.meta.vitest
  const { decodeMaskPng } = await import('./mask-png-test-utils')

  test('round-trips the bits as white and black 8 bit grayscale pixels', async () => {
    const bits = Uint8Array.from({ length: 5 * 3 }, (_, i) => (i % 3 === 0 ? 1 : 0))
    const png = await decodeMaskPng(await encodeMaskPng(5, 3, bits))
    expect([png.width, png.height]).toEqual([5, 3])
    expect(png.depthAndColor).toEqual([8, 0])
    expect([...png.pixels]).toEqual([...bits].map((b) => (b ? 255 : 0)))
  })

  test('IEND carries its fixed CRC', () => {
    expect(new DataView(chunk('IEND', new Uint8Array(0)).buffer).getUint32(8)).toBe(0xae426082)
  })

  test('throws when bits do not match width * height', async () => {
    await expect(encodeMaskPng(2, 2, new Uint8Array(3))).rejects.toThrow('width * height')
  })
}
