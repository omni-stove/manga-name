import {
  currentArt,
  type Episode,
  type ID,
  type Page,
  type PageSlot,
  pageSlots,
  type ReadingDirection,
  wantsArt,
} from '@manga/schema'

/** 読む画面で一度に見せるページ。読む順に並び、2 枚なら左右に 1 枚ずつ、見開きのページは 1 枚で両側を占める */
export type ReaderView = PageSlot[]

/** めくる向き。1 が次、-1 が前 */
export type Turn = 1 | -1

/**
 * エピソードを読む画面の見開きに分ける。片ページは読み始めの側（rtl なら右、ltr なら左）から次のノンブルの
 * 反対側までを 1 つにし、相手が無ければ 1 枚で出す。`single` では見開きのページ以外も 1 枚ずつにする
 */
export function readerViews(
  episode: Pick<Episode, 'pages' | 'startsRight'>,
  direction: ReadingDirection,
  single: boolean,
): ReaderView[] {
  const slots = pageSlots(episode)
  if (single) return slots.map((s) => [s])
  const startSide = direction === 'rtl' ? 'right' : 'left'
  const views: ReaderView[] = []
  for (const slot of slots) {
    const last = views.at(-1)
    const [first] = last ?? []
    const pairs =
      slot.side !== 'spread' &&
      slot.side !== startSide &&
      last?.length === 1 &&
      first?.side === startSide &&
      first.number === slot.number - 1
    if (pairs) last.push(slot)
    else views.push([slot])
  }
  return views
}

/** ページ id を含む見開きの位置。見つからなければ 0 */
export function viewIndexOf(views: readonly ReaderView[], pageId: ID | undefined): number {
  const i = views.findIndex((v) => v.some((s) => s.page.id === pageId))
  return i < 0 ? 0 : i
}

/** 「ページ n / m」の n と m。n は見開きに含むノンブルの範囲、m はエピソードの最後のノンブル */
export function viewPageNumbers(
  views: readonly ReaderView[],
  index: number,
): { page: string; total: number } {
  const numbers = (views[index] ?? []).flatMap((s) =>
    s.side === 'spread' ? [s.number, s.number + 1] : [s.number],
  )
  const from = Math.min(...numbers)
  const to = Math.max(...numbers)
  const lastSlot = views.at(-1)?.at(-1)
  const total = lastSlot ? lastSlot.number + (lastSlot.side === 'spread' ? 1 : 0) : 0
  return { page: numbers.length === 0 ? '0' : from === to ? `${from}` : `${from}–${to}`, total }
}

/**
 * 画面の左右どちらをめくると次になるか。右綴じ（rtl）は左へ読み進むので左が次、左綴じ（ltr）は右が次。
 * クリック、矢印キー（← は左）、スワイプ（指を動かした先の反対側から次のページが出る）のどれもこれで決める
 */
export function turnOfSide(side: 'left' | 'right', direction: ReadingDirection): Turn {
  const nextSide = direction === 'rtl' ? 'left' : 'right'
  return side === nextSide ? 1 : -1
}

/** 矢印キーのめくり。左右の矢印以外は undefined */
export function turnOfKey(key: string, direction: ReadingDirection): Turn | undefined {
  if (key === 'ArrowLeft') return turnOfSide('left', direction)
  if (key === 'ArrowRight') return turnOfSide('right', direction)
  return undefined
}

/** スワイプと見なす横の移動量（CSS px）。これより短い動きはタップとして扱う */
const SWIPE_MIN = 40

/**
 * 横に dx 動かしたスワイプのめくり。紙をめくるのと同じく、右へ払うと左側のページが出てくる。
 * 短すぎる動きと縦の動きの方が大きいものは undefined
 */
export function turnOfSwipe(dx: number, dy: number, direction: ReadingDirection): Turn | undefined {
  if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) < Math.abs(dy)) return undefined
  return turnOfSide(dx > 0 ? 'left' : 'right', direction)
}

/** index から turn だけめくった位置。端より先へはめくらない */
export function turned(index: number, turn: Turn, count: number): number {
  return Math.min(Math.max(index + turn, 0), Math.max(count - 1, 0))
}

/**
 * ページを描く順。今の見開き、次、前を先に描き、残りは今の見開きから近い順（同じ距離なら次の側が先）にする
 */
export function renderOrder(views: readonly ReaderView[], index: number): ID[] {
  const order: ID[] = []
  const push = (i: number) => {
    for (const s of views[i] ?? []) order.push(s.page.id)
  }
  push(index)
  for (let d = 1; d < views.length; d++) {
    push(index + d)
    push(index - d)
  }
  return order
}

/** 絵の要るコマがあるのに、採用中の絵が 1 枚も無いページ */
export function lacksArt(page: Page): boolean {
  return page.panels.some(wantsArt) && !page.panels.some((p) => currentArt(p))
}

if (import.meta.vitest) {
  const { describe, expect, test } = import.meta.vitest

  const page = (id: string, spread?: true): Page => ({
    id,
    ...(spread && { spread }),
    panels: [],
    scribbles: [],
  })
  const ids = (views: ReaderView[]) => views.map((v) => v.map((s) => s.page.id))
  const four = [page('a'), page('b'), page('c'), page('d')]

  describe('readerViews', () => {
    test('rtl starting on the left: page 1 alone, then right-left pairs', () => {
      expect(ids(readerViews({ pages: four }, 'rtl', false))).toEqual([['a'], ['b', 'c'], ['d']])
    })

    test('rtl starting on the right pairs from page 1', () => {
      expect(ids(readerViews({ pages: four, startsRight: true }, 'rtl', false))).toEqual([
        ['a', 'b'],
        ['c', 'd'],
      ])
    })

    test('ltr starting on the left pairs from page 1', () => {
      expect(ids(readerViews({ pages: four }, 'ltr', false))).toEqual([
        ['a', 'b'],
        ['c', 'd'],
      ])
      expect(ids(readerViews({ pages: four, startsRight: true }, 'ltr', false))).toEqual([
        ['a'],
        ['b', 'c'],
        ['d'],
      ])
    })

    test('a spread page is a view of its own', () => {
      const pages = [page('a'), page('b', true), page('c', true), page('d')]
      const views = readerViews({ pages }, 'rtl', false)
      expect(ids(views)).toEqual([['a'], ['b'], ['c'], ['d']])
      expect(views[1]?.[0]?.side).toBe('spread')
      expect(
        ids(readerViews({ pages: [page('a'), page('b'), page('c', true)] }, 'rtl', true)),
      ).toEqual([['a'], ['b'], ['c']])
    })

    test('a page does not pair across a broken spread', () => {
      // b は左から始まって割れる見開き。c は 4 ページ目で左なので、相手の右ページが無い
      const pages = [page('a'), page('b', true), page('c')]
      expect(ids(readerViews({ pages, startsRight: true }, 'rtl', false))).toEqual([
        ['a'],
        ['b'],
        ['c'],
      ])
    })

    test('single shows one page at a time', () => {
      expect(ids(readerViews({ pages: four, startsRight: true }, 'rtl', true))).toEqual([
        ['a'],
        ['b'],
        ['c'],
        ['d'],
      ])
    })

    test('an empty episode has no views', () => {
      expect(readerViews({ pages: [] }, 'rtl', false)).toEqual([])
    })
  })

  test('viewIndexOf finds the view holding the page and falls back to 0', () => {
    const views = readerViews({ pages: four }, 'rtl', false)
    expect(viewIndexOf(views, 'c')).toBe(1)
    expect(viewIndexOf(views, 'd')).toBe(2)
    expect(viewIndexOf(views, 'gone')).toBe(0)
    expect(viewIndexOf(views, undefined)).toBe(0)
  })

  test('viewPageNumbers gives the range of the view and the last page number', () => {
    const views = readerViews({ pages: [page('a'), page('b'), page('c', true)] }, 'rtl', false)
    expect(viewPageNumbers(views, 0)).toEqual({ page: '1', total: 4 })
    expect(viewPageNumbers(views, 1)).toEqual({ page: '2', total: 4 })
    expect(viewPageNumbers(views, 2)).toEqual({ page: '3–4', total: 4 })
    const pairs = readerViews({ pages: four, startsRight: true }, 'rtl', false)
    expect(viewPageNumbers(pairs, 1)).toEqual({ page: '3–4', total: 4 })
    expect(viewPageNumbers([], 0)).toEqual({ page: '0', total: 0 })
  })

  describe('turns', () => {
    test('rtl reads leftward: the left side and ← go next', () => {
      expect(turnOfSide('left', 'rtl')).toBe(1)
      expect(turnOfSide('right', 'rtl')).toBe(-1)
      expect(turnOfKey('ArrowLeft', 'rtl')).toBe(1)
      expect(turnOfKey('ArrowRight', 'rtl')).toBe(-1)
    })

    test('ltr reads rightward: the right side and → go next', () => {
      expect(turnOfSide('right', 'ltr')).toBe(1)
      expect(turnOfKey('ArrowRight', 'ltr')).toBe(1)
      expect(turnOfKey('ArrowLeft', 'ltr')).toBe(-1)
      expect(turnOfKey('ArrowUp', 'ltr')).toBeUndefined()
    })

    test('swiping right goes next in rtl and back in ltr; short or vertical moves do not turn', () => {
      expect(turnOfSwipe(80, 0, 'rtl')).toBe(1)
      expect(turnOfSwipe(-80, 10, 'rtl')).toBe(-1)
      expect(turnOfSwipe(80, 0, 'ltr')).toBe(-1)
      expect(turnOfSwipe(-80, 0, 'ltr')).toBe(1)
      expect(turnOfSwipe(20, 0, 'rtl')).toBeUndefined()
      expect(turnOfSwipe(60, 120, 'rtl')).toBeUndefined()
    })

    test('turned stops at both ends', () => {
      expect(turned(0, -1, 3)).toBe(0)
      expect(turned(0, 1, 3)).toBe(1)
      expect(turned(2, 1, 3)).toBe(2)
      expect(turned(0, 1, 0)).toBe(0)
    })
  })

  test('renderOrder draws the current view, then next, then previous, then the rest', () => {
    const pages = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => page(id))
    const views = readerViews({ pages }, 'rtl', true)
    expect(renderOrder(views, 2)).toEqual(['c', 'd', 'b', 'e', 'a', 'f'])
    const pairs = readerViews({ pages, startsRight: true }, 'rtl', false)
    expect(renderOrder(pairs, 0)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  })

  test('lacksArt is true only when art is wanted and none is adopted', () => {
    const rect = { x: 0, y: 0, w: 1, h: 1 }
    const panel = { id: 'p', rect, bubbles: [] } as unknown as Page['panels'][number]
    expect(lacksArt(page('a'))).toBe(false)
    expect(lacksArt({ ...page('a'), panels: [panel] })).toBe(true)
    expect(lacksArt({ ...page('a'), panels: [{ ...panel, noArt: true }] })).toBe(false)
    const art = {
      id: 'art',
      ref: 'r',
      provider: 'fake',
      prompt: '',
      createdAt: '2026-11-30T00:00:00.000Z',
    }
    expect(lacksArt({ ...page('a'), panels: [{ ...panel, artId: 'art', arts: [art] }] })).toBe(
      false,
    )
  })
}
