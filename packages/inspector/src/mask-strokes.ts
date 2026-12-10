/** 絵の画素の座標 */
export interface Point {
  x: number
  y: number
}

/** 1 回のなぞり。座標と半径は絵の画素で持ち、表示の大きさに左右されない */
export interface Stroke {
  erase: boolean
  radius: number
  points: Point[]
}

/** points を順に結ぶ SVG の path。1 点なら同じ点へ線を引き、丸い線端で点として出す */
export function strokePath(points: readonly Point[]): string {
  const [first, ...rest] = points
  if (!first) return ''
  const tail = rest.length > 0 ? rest : [first]
  return `M${first.x} ${first.y}${tail.map((p) => `L${p.x} ${p.y}`).join('')}`
}

/** 画素の中心から線分 a–b までが半径以内の画素を value にする。丸い線端と継ぎ目の線と同じ形になる */
function stampSegment(
  bits: Uint8Array,
  width: number,
  height: number,
  a: Point,
  b: Point,
  radius: number,
  value: number,
) {
  const minX = Math.max(0, Math.floor(Math.min(a.x, b.x) - radius))
  const maxX = Math.min(width - 1, Math.ceil(Math.max(a.x, b.x) + radius))
  const minY = Math.max(0, Math.floor(Math.min(a.y, b.y) - radius))
  const maxY = Math.min(height - 1, Math.ceil(Math.max(a.y, b.y) + radius))
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length2 = dx * dx + dy * dy
  const r2 = radius * radius
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5
      const t =
        length2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / length2))
      const ex = a.x + t * dx - px
      const ey = a.y + t * dy - py
      if (ex * ex + ey * ey <= r2) bits[y * width + x] = value
    }
  }
}

/** stroke 1 本を bits（width × height の行優先）へ重ねる。塗りなら 1、消しなら 0 にする */
export function stampStroke(bits: Uint8Array, width: number, height: number, stroke: Stroke) {
  const value = stroke.erase ? 0 : 1
  const [first, ...rest] = stroke.points
  if (!first) return
  let prev = first
  for (const p of rest.length > 0 ? rest : [first]) {
    stampSegment(bits, width, height, prev, p, stroke.radius, value)
    prev = p
  }
}

/** strokes を順に重ね、塗った画素を 1、消した画素と塗っていない画素を 0 にした width × height の行優先の列 */
export function rasterizeStrokes(
  strokes: readonly Stroke[],
  width: number,
  height: number,
): Uint8Array {
  const bits = new Uint8Array(width * height)
  for (const stroke of strokes) stampStroke(bits, width, height, stroke)
  return bits
}

if (import.meta.vitest) {
  const { expect, test } = import.meta.vitest

  const count = (bits: Uint8Array) => bits.reduce((n, b) => n + b, 0)

  test('a single point paints a disc of the radius', () => {
    const bits = rasterizeStrokes([{ erase: false, radius: 2, points: [{ x: 5, y: 5 }] }], 10, 10)
    expect(bits[5 * 10 + 5]).toBe(1)
    expect(bits[5 * 10 + 6]).toBe(1)
    expect(bits[5 * 10 + 7]).toBe(0)
    expect(bits[0]).toBe(0)
    // 半径 2 の円に中心が入る画素は 12 個
    expect(count(bits)).toBe(12)
  })

  test('a line paints the band between its points, and an eraser stroke after it clears it', () => {
    const line: Stroke = {
      erase: false,
      radius: 1,
      points: [
        { x: 1, y: 5 },
        { x: 9, y: 5 },
      ],
    }
    const bits = rasterizeStrokes([line], 10, 10)
    for (let x = 1; x < 9; x++) expect(bits[4 * 10 + x]).toBe(1)
    expect(bits[2 * 10 + 5]).toBe(0)
    expect(count(rasterizeStrokes([line, { ...line, erase: true, radius: 2 }], 10, 10))).toBe(0)
  })

  test('clips strokes that run off the picture', () => {
    const bits = rasterizeStrokes(
      [
        {
          erase: false,
          radius: 3,
          points: [
            { x: -5, y: -5 },
            { x: 1, y: 1 },
          ],
        },
      ],
      4,
      4,
    )
    expect(bits.length).toBe(16)
    expect(bits[0]).toBe(1)
  })

  test('strokePath draws a lone point as a zero-length line', () => {
    expect(strokePath([])).toBe('')
    expect(strokePath([{ x: 1, y: 2 }])).toBe('M1 2L1 2')
    expect(
      strokePath([
        { x: 1, y: 2 },
        { x: 3, y: 4 },
      ]),
    ).toBe('M1 2L3 4')
  })
}
