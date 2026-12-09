import { m } from '@manga/i18n'

/** 描き直しの API に渡す前に揃える、短辺の最小の長さ */
const INPAINT_MIN_SIDE = 512

/** RGBA で並んだ画素。ImageData と同じ形 */
interface Pixels {
  width: number
  height: number
  data: Uint8ClampedArray<ArrayBuffer>
}

/** 画像の読み書き。テストでは canvas の無い環境向けに差し替える */
interface InpaintCodec {
  decode(blob: Blob): Promise<Pixels>
  /** PNG にする */
  encode(pixels: Pixels): Promise<Blob>
  /** 補間して width × height に拡大する。絵に使う */
  resize(pixels: Pixels, width: number, height: number): Promise<Pixels>
}

/**
 * width × height の絵を、短辺が INPAINT_MIN_SIDE 以上になるよう縦横同じ倍率で拡大した寸法。
 * 短辺がすでに足りていれば元の寸法
 */
function inpaintSize(width: number, height: number): { width: number; height: number } {
  const short = Math.min(width, height)
  if (short >= INPAINT_MIN_SIDE) return { width, height }
  const scale = INPAINT_MIN_SIDE / short
  // 短辺は丸めの誤差で 511 にならないよう、倍率を掛けずにそのまま置く
  return width <= height
    ? { width: INPAINT_MIN_SIDE, height: Math.round(height * scale) }
    : { width: Math.round(width * scale), height: INPAINT_MIN_SIDE }
}

/**
 * マスクを最近傍で width × height に拡大する。輝度が半分以上の画素を白、それ以外を黒にし、
 * 不透明な白黒の 2 値で返す
 */
function scaleMaskNearest(mask: Pixels, width: number, height: number): Pixels {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    const sy = Math.min(mask.height - 1, Math.floor(((y + 0.5) * mask.height) / height))
    for (let x = 0; x < width; x++) {
      const sx = Math.min(mask.width - 1, Math.floor(((x + 0.5) * mask.width) / width))
      const s = (sy * mask.width + sx) * 4
      const lum = ((mask.data[s] ?? 0) + (mask.data[s + 1] ?? 0) + (mask.data[s + 2] ?? 0)) / 3
      const v = lum >= 128 ? 255 : 0
      const d = (y * width + x) * 4
      data[d] = v
      data[d + 1] = v
      data[d + 2] = v
      data[d + 3] = 255
    }
  }
  return { width, height, data }
}

/**
 * 描き直しに渡す元の絵とマスクの PNG を、短辺が INPAINT_MIN_SIDE 以上になるよう同じ倍率で拡大して返す。
 * 寸法は元の絵で決め、マスクは最近傍で同じ寸法にする。短辺が足りていれば受け取った Blob をそのまま返す
 */
export async function upscaleForInpaint(
  image: Blob,
  mask: Blob,
  codec: InpaintCodec = browserCodec,
): Promise<{ image: Blob; mask: Blob }> {
  const picture = await codec.decode(image)
  const size = inpaintSize(picture.width, picture.height)
  if (size.width === picture.width && size.height === picture.height) return { image, mask }
  const [scaled, maskPixels] = await Promise.all([
    codec.resize(picture, size.width, size.height),
    codec.decode(mask),
  ])
  const [imageOut, maskOut] = await Promise.all([
    codec.encode(scaled),
    codec.encode(scaleMaskNearest(maskPixels, size.width, size.height)),
  ])
  return { image: imageOut, mask: maskOut }
}

function canvasOf(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas 2d context is unavailable')
  return { canvas, ctx }
}

function canvasWith(pixels: Pixels) {
  const target = canvasOf(pixels.width, pixels.height)
  target.ctx.putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0)
  return target
}

const browserCodec: InpaintCodec = {
  async decode(blob) {
    const bitmap = await createImageBitmap(blob)
    try {
      const { ctx } = canvasOf(bitmap.width, bitmap.height)
      ctx.drawImage(bitmap, 0, 0)
      return ctx.getImageData(0, 0, bitmap.width, bitmap.height)
    } finally {
      bitmap.close()
    }
  },
  encode(pixels) {
    const { canvas } = canvasWith(pixels)
    return new Promise((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error(m.web_reference_encode_failed()))),
        'image/png',
      ),
    )
  },
  async resize(pixels, width, height) {
    const source = canvasWith(pixels).canvas
    const { ctx } = canvasOf(width, height)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, 0, 0, width, height)
    return ctx.getImageData(0, 0, width, height)
  },
}

if (import.meta.vitest) {
  const { describe, expect, test } = import.meta.vitest

  /** 左半分が白、右半分が黒の w × h のマスク */
  const halfMask = (w: number, h: number): Pixels => {
    const data = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = x < w / 2 ? 255 : 0
        data.set([v, v, v, 255], (y * w + x) * 4)
      }
    }
    return { width: w, height: h, data }
  }

  const solid = (w: number, h: number): Pixels => ({
    width: w,
    height: h,
    data: new Uint8ClampedArray(w * h * 4).fill(128),
  })

  /** Blob ごとに画素を覚えておく codec。resize は寸法だけ変える */
  function fakeCodec(entries: [Blob, Pixels][]) {
    const store = new Map(entries)
    const codec: InpaintCodec = {
      async decode(blob) {
        const p = store.get(blob)
        if (!p) throw new Error('unknown blob')
        return p
      },
      async encode(pixels) {
        const blob = new Blob([], { type: 'image/png' })
        store.set(blob, pixels)
        return blob
      },
      async resize(_, width, height) {
        return solid(width, height)
      },
    }
    return { codec, pixelsOf: (b: Blob) => store.get(b) }
  }

  describe('inpaintSize', () => {
    test('scales the short side up to 512 with one factor for both sides', () => {
      expect(inpaintSize(256, 384)).toEqual({ width: 512, height: 768 })
      expect(inpaintSize(400, 300)).toEqual({ width: 683, height: 512 })
      expect(inpaintSize(300, 300)).toEqual({ width: 512, height: 512 })
    })

    test('keeps a picture whose short side is already 512 or more', () => {
      expect(inpaintSize(512, 900)).toEqual({ width: 512, height: 900 })
      expect(inpaintSize(1024, 768)).toEqual({ width: 1024, height: 768 })
    })
  })

  describe('scaleMaskNearest', () => {
    test('keeps only pure black and white and the painted shape', () => {
      const out = scaleMaskNearest(halfMask(10, 6), 25, 15)
      expect(out.width).toBe(25)
      expect(out.height).toBe(15)
      expect(out.data.length).toBe(25 * 15 * 4)
      const values = new Set<number>()
      for (let i = 0; i < out.data.length; i += 4) {
        values.add(out.data[i] ?? -1)
        expect(out.data[i + 3]).toBe(255)
      }
      expect([...values].sort((a, b) => a - b)).toEqual([0, 255])
      const at = (x: number, y: number) => out.data[(y * 25 + x) * 4]
      expect(at(0, 0)).toBe(255)
      expect(at(11, 7)).toBe(255)
      expect(at(13, 7)).toBe(0)
      expect(at(24, 14)).toBe(0)
    })

    test('turns gray from smoothing into black or white', () => {
      const gray: Pixels = {
        width: 2,
        height: 1,
        data: new Uint8ClampedArray([200, 200, 200, 255, 60, 60, 60, 255]),
      }
      expect([...scaleMaskNearest(gray, 2, 1).data]).toEqual([
        255, 255, 255, 255, 0, 0, 0, 255,
      ])
    })
  })

  describe('upscaleForInpaint', () => {
    test('enlarges a small picture and its mask to the same size, keeping the mask binary', async () => {
      const image = new Blob(['image'])
      const mask = new Blob(['mask'])
      const { codec, pixelsOf } = fakeCodec([
        [image, solid(200, 100)],
        [mask, halfMask(200, 100)],
      ])
      const out = await upscaleForInpaint(image, mask, codec)
      const picture = pixelsOf(out.image)
      const scaled = pixelsOf(out.mask)
      expect([picture?.width, picture?.height]).toEqual([1024, 512])
      expect([scaled?.width, scaled?.height]).toEqual([1024, 512])
      const values = new Set<number>()
      for (let i = 0; i < (scaled?.data.length ?? 0); i += 4) values.add(scaled?.data[i] ?? -1)
      expect([...values].sort((a, b) => a - b)).toEqual([0, 255])
    })

    test('returns the given blobs when the short side is already 512 or more', async () => {
      const image = new Blob(['image'])
      const mask = new Blob(['mask'])
      const { codec } = fakeCodec([
        [image, solid(512, 768)],
        [mask, halfMask(512, 768)],
      ])
      const out = await upscaleForInpaint(image, mask, codec)
      expect(out.image).toBe(image)
      expect(out.mask).toBe(mask)
    })
  })
}
