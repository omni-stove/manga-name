// @vitest-environment jsdom
import { m } from '@manga/i18n'
import { Button, Dialog, Field, SegmentedControl, Typography } from '@manga/ui'
import { type PointerEvent, useId, useReducer, useState } from 'react'
import styles from './mask-painter.module.css'
import { encodeMaskPng } from './mask-png'
import {
  type Point,
  rasterizeStrokes,
  type Stroke,
  stampStroke,
  strokePath,
} from './mask-strokes'
import type { MaskPainterProps } from './types'

type Tool = 'brush' | 'eraser'

/** ブラシの直径。画面の px で持ち、塗るときに絵の画素へ換算する */
const BRUSH_MIN = 4
const BRUSH_MAX = 120
const BRUSH_DEFAULT = 32

/** 塗りの結果。bits は絵の画素ごとの 0/1 で、何も塗っていなければ null */
interface Snapshot {
  strokes: Stroke[]
  bits: Uint8Array | null
  painted: boolean
}

interface PaintState extends Snapshot {
  /** Undo で戻る先のなぞり。bits は原寸で大きいので積まず、戻すときに塗り直す */
  past: Stroke[][]
  /** bits の寸法。最初のなぞりを確定したときに決まる */
  size: Size | null
  /** なぞっている最中のもの。同時に置いた別の指は無視する */
  drawing: { pointerId: number; stroke: Stroke } | null
}

type PaintAction =
  | { type: 'start'; pointerId: number; stroke: Stroke }
  | { type: 'move'; pointerId: number; point: Point }
  | { type: 'end'; pointerId: number; size: Size }
  | { type: 'undo' }
  | { type: 'clear' }

const INITIAL: PaintState = { strokes: [], bits: null, painted: false,
  past: [],
  size: null,
  drawing: null,
}

/**
 * 塗りの履歴を進める。pointermove は描画を待たずに続けて届くので、
 * 描画時点の state を閉じ込めたハンドラで足すと点を取りこぼす。reducer なら常に最新に足せる
 */
function paint(state: PaintState, action: PaintAction): PaintState {
  switch (action.type) {
    case 'start':
      if (state.drawing) return state
      return { ...state, drawing: { pointerId: action.pointerId, stroke: action.stroke } }
    case 'move': {
      const drawing = state.drawing
      if (drawing?.pointerId !== action.pointerId) return state
      const last = drawing.stroke.points.at(-1)
      if (last && last.x === action.point.x && last.y === action.point.y) return state
      const points = [...drawing.stroke.points, action.point]
      return { ...state, drawing: { ...drawing, stroke: { ...drawing.stroke, points } } }
    }
    case 'end': {
      if (state.drawing?.pointerId !== action.pointerId) return state
      const { stroke } = state.drawing
      const { width, height } = action.size
      // 毎回全部を塗り直さず、前の結果に新しいなぞりだけを重ねる
      const bits = state.bits ? state.bits.slice() : new Uint8Array(width * height)
      stampStroke(bits, width, height, stroke)
      return {
        strokes: [...state.strokes, stroke],
        bits,
        painted: bits.includes(1),
        past: [...state.past, state.strokes],
        size: action.size,
        drawing: null,
      }
    }
    case 'undo': {
      const previous = state.past.at(-1)
      const { size } = state
      if (!previous || !size) return state
      const bits = previous.length > 0 ? rasterizeStrokes(previous, size.width, size.height) : null
      return {
        strokes: previous,
        bits,
        painted: bits?.includes(1) ?? false,
        past: state.past.slice(0, -1),
        size,
        drawing: null,
      }
    }
    case 'clear':
      if (state.strokes.length === 0) return state
      return {
        strokes: [],
        bits: null,
        painted: false,
        past: [...state.past, state.strokes],
        size: state.size,
        drawing: null,
      }
  }
}

interface Size {
  width: number
  height: number
}

/** pointer の位置を絵の画素の座標にし、画面の px の長さを絵の画素に換算する倍率を添える */
function locate(e: PointerEvent<SVGSVGElement>, size: Size) {
  const r = e.currentTarget.getBoundingClientRect()
  const sx = r.width > 0 ? size.width / r.width : 1
  const sy = r.height > 0 ? size.height / r.height : 1
  return { point: { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy }, scale: sx }
}

/** 枠の外へはみ出しても pointerup を受けて、なぞりを閉じられるようにする */
function capture(el: Element, pointerId: number) {
  try {
    el.setPointerCapture(pointerId)
  } catch {
    // pointerdown の処理中に指が離れていると NotFoundError になる。キャプチャ無しでも塗れる
  }
}

/**
 * 採用中の絵の上をなぞって描き直す範囲を塗るダイアログ。開いている間だけマウントする。
 * 決定で、絵と同じピクセル寸法のマスク PNG を onConfirm に渡す。別の絵を塗らせるときは key を変えて作り直す
 */
export function MaskPainter({ src, onConfirm, onCancel }: MaskPainterProps) {
  // url(#id) に入れるので、CSS の識別子に使えない文字を落とす
  const maskId = `mask-${useId().replace(/[^\w-]/g, '')}`
  const [size, setSize] = useState<Size | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [tool, setTool] = useState<Tool>('brush')
  const [brush, setBrush] = useState(BRUSH_DEFAULT)
  const [state, dispatch] = useReducer(paint, INITIAL)
  const [hover, setHover] = useState<{ point: Point; radius: number } | null>(null)
  const [encoding, setEncoding] = useState(false)
  const [encodeFailed, setEncodeFailed] = useState(false)

  const { bits, painted } = state
  const shown = state.drawing ? [...state.strokes, state.drawing.stroke] : state.strokes

  const confirm = () => {
    if (!size || !bits || !painted || encoding) return
    setEncoding(true)
    setEncodeFailed(false)
    encodeMaskPng(size.width, size.height, bits).then(
      (mask) => {
        setEncoding(false)
        onConfirm(mask)
      },
      () => {
        setEncoding(false)
        setEncodeFailed(true)
      },
    )
  }

  const pointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!size) return
    const { point, scale } = locate(e, size)
    setHover({ point, radius: (brush / 2) * scale })
    dispatch({ type: 'move', pointerId: e.pointerId, point })
  }

  const pointerEnd = (e: PointerEvent<SVGSVGElement>) => {
    if (size) dispatch({ type: 'move', pointerId: e.pointerId, point: locate(e, size).point })
    if (size) dispatch({ type: 'end', pointerId: e.pointerId, size })
  }

  return (
    <Dialog
      title={m.inspector_mask_title()}
      onClose={onCancel}
      // 塗りかけを背景の押し間違いで失わないよう、閉じるのはキャンセルと Esc だけにする
      closeOnBackdrop={false}
      className={styles.dialog}
      actions={
        <>
          <Button onClick={onCancel}>{m.inspector_mask_cancel()}</Button>
          <Button variant="primary" disabled={!painted || encoding} onClick={confirm}>
            {m.inspector_mask_confirm()}
          </Button>
        </>
      }
    >
      <div className={styles.toolbar}>
        <SegmentedControl<Tool>
          label={m.inspector_mask_tool()}
          value={tool}
          options={[
            { value: 'brush', label: m.inspector_mask_brush() },
            { value: 'eraser', label: m.inspector_mask_eraser() },
          ]}
          onChange={setTool}
        />
        <Field label={m.inspector_mask_brush_size()} inline>
          {(described) => (
            <input
              {...described}
              type="range"
              className={styles.size}
              min={BRUSH_MIN}
              max={BRUSH_MAX}
              value={brush}
              onChange={(e) => setBrush(Number(e.currentTarget.value))}
            />
          )}
        </Field>
        <Button
          size="small"
          disabled={state.past.length === 0}
          onClick={() => dispatch({ type: 'undo' })}
        >
          {m.inspector_mask_undo()}
        </Button>
        <Button
          size="small"
          disabled={state.strokes.length === 0}
          onClick={() => dispatch({ type: 'clear' })}
        >
          {m.inspector_mask_clear()}
        </Button>
      </div>
      <div className={styles.stage}>
        <div className={styles.frame}>
          <img
            className={styles.picture}
            src={src}
            alt={m.inspector_panel_art_alt()}
            draggable={false}
            onLoad={(e) => {
              const { naturalWidth: width, naturalHeight: height } = e.currentTarget
              setLoadFailed(false)
              setSize(width > 0 && height > 0 ? { width, height } : null)
            }}
            onError={() => setLoadFailed(true)}
          />
          {size && (
            <svg
              className={styles.overlay}
              viewBox={`0 0 ${size.width} ${size.height}`}
              preserveAspectRatio="none"
              aria-hidden="true"
              data-mask-canvas=""
              onPointerDown={(e) => {
                if (encoding) return
                if (e.pointerType === 'mouse' && e.button !== 0) return
                e.preventDefault()
                capture(e.currentTarget, e.pointerId)
                const { point, scale } = locate(e, size)
                dispatch({
                  type: 'start',
                  pointerId: e.pointerId,
                  stroke: {
                    erase: tool === 'eraser',
                    radius: (brush / 2) * scale,
                    points: [point],
                  },
                })
              }}
              onPointerMove={pointerMove}
              onPointerUp={pointerEnd}
              onPointerCancel={(e) => dispatch({ type: 'end', pointerId: e.pointerId, size })}
              onPointerLeave={() => setHover(null)}
            >
              <defs>
                <mask
                  id={maskId}
                  maskUnits="userSpaceOnUse"
                  x={0}
                  y={0}
                  width={size.width}
                  height={size.height}
                >
                  {shown.map((stroke, i) => (
                    <path
                      // biome-ignore lint/suspicious/noArrayIndexKey: なぞりは ID を持たず、末尾にだけ足し引きするので位置で同じなぞりを指せる
                      key={i}
                      d={strokePath(stroke.points)}
                      fill="none"
                      stroke={stroke.erase ? '#000' : '#fff'}
                      strokeWidth={stroke.radius * 2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ))}
                </mask>
              </defs>
              <rect
                className={styles.paint}
                width={size.width}
                height={size.height}
                mask={`url(#${maskId})`}
              />
              {hover && (
                <circle
                  className={styles.cursor}
                  cx={hover.point.x}
                  cy={hover.point.y}
                  r={hover.radius}
                />
              )}
            </svg>
          )}
        </div>
      </div>
      {loadFailed ? (
        <Typography tone="alert" className={styles.status}>
          {m.inspector_load_failed()}
        </Typography>
      ) : (
        <Typography tone={painted ? 'default' : 'muted'} className={styles.status} role="status">
          {painted ? m.inspector_mask_painted() : m.inspector_mask_empty()}
        </Typography>
      )}
      {encodeFailed && (
        <Typography tone="alert" className={styles.status} role="alert">
          {m.inspector_mask_encode_failed()}
        </Typography>
      )}
    </Dialog>
  )
}

if (import.meta.vitest) {
  const { describe, expect, test, vi } = import.meta.vitest
  const { act } = await import('react')
  const { buttonNamed, must, render, setValue } = await import('./dom-harness')
  const { decodeMaskPng } = await import('./mask-png-test-utils')

  /** 絵は 80 × 60 画素、画面では 40 × 30 px に出ている */
  const NATURAL = { width: 80, height: 60 }
  const SHOWN = { width: 40, height: 30 }

  async function open(props: Partial<MaskPainterProps> = {}) {
    const onConfirm = vi.fn<(mask: Blob) => void>()
    const onCancel = vi.fn<() => void>()
    const { container } = await render(
      <MaskPainter src="art.png" onConfirm={onConfirm} onCancel={onCancel} {...props} />,
    )
    const img = must(container.querySelector('img'))
    Object.defineProperties(img, {
      naturalWidth: { value: NATURAL.width },
      naturalHeight: { value: NATURAL.height },
    })
    await act(async () => {
      img.dispatchEvent(new Event('load'))
    })
    const svg = must(container.querySelector<SVGSVGElement>('svg[data-mask-canvas]'))
    svg.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        x: 0,
        y: 0,
        width: SHOWN.width,
        height: SHOWN.height,
        right: SHOWN.width,
        bottom: SHOWN.height,
      }) as DOMRect
    return { container, svg, onConfirm, onCancel }
  }

  // jsdom の PointerEvent の有無に依存しないよう、MouseEvent に pointer の属性を足す
  function pointer(type: string, x: number, y: number, id = 1) {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y })
    Object.defineProperties(e, { pointerId: { value: id }, pointerType: { value: 'pen' } })
    return e
  }

  /** 画面の px で points を順になぞる */
  async function stroke(svg: SVGSVGElement, points: [number, number][], id = 1) {
    const [first, ...rest] = points
    if (!first) return
    await act(async () => {
      svg.dispatchEvent(pointer('pointerdown', ...first, id))
      for (const p of rest) svg.dispatchEvent(pointer('pointermove', ...p, id))
      const last = rest.at(-1) ?? first
      svg.dispatchEvent(pointer('pointerup', ...last, id))
    })
  }

  const confirmButton = (c: HTMLElement) => buttonNamed(c, m.inspector_mask_confirm())

  /** 太さを画面の px で変える */
  const setBrush = (c: HTMLElement, px: number) =>
    act(async () => setValue(must(c.querySelector('input[type="range"]')), String(px)))

  describe('MaskPainter', () => {
    test('confirming after painting hands over a mask PNG of the picture size, white where painted', async () => {
      const { container, svg, onConfirm } = await open()
      await setBrush(container, 4)
      // 画面の (5, 5)→(15, 5) は絵の (10, 10)→(30, 10)。太さ 4px は絵の 8 画素
      await stroke(svg, [
        [5, 5],
        [10, 5],
        [15, 5],
      ])
      expect(container.querySelector('[role="status"]')?.textContent).toBe(
        m.inspector_mask_painted(),
      )
      const confirm = confirmButton(container)
      expect(confirm.disabled).toBe(false)
      await act(async () => confirm.click())
      await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))

      const blob = must(onConfirm.mock.calls[0]?.[0])
      expect(blob.type).toBe('image/png')
      const png = await decodeMaskPng(blob)
      expect([png.width, png.height]).toEqual([NATURAL.width, NATURAL.height])
      expect(png.depthAndColor).toEqual([8, 0])
      expect(new Set(png.pixels)).toEqual(new Set([0, 255]))
      const at = (x: number, y: number) => png.pixels[y * NATURAL.width + x]
      expect(at(10, 10)).toBe(255)
      expect(at(20, 10)).toBe(255)
      expect(at(30, 10)).toBe(255)
      expect(at(20, 13)).toBe(255)
      expect(at(20, 16)).toBe(0)
      expect(at(40, 10)).toBe(0)
      expect(at(70, 50)).toBe(0)
    })

    test('the eraser clears what the brush painted, after which nothing can be confirmed', async () => {
      const { container, svg } = await open()
      await setBrush(container, 4)
      await stroke(svg, [
        [5, 5],
        [15, 5],
      ])
      expect(confirmButton(container).disabled).toBe(false)
      const eraser = must(container.querySelector<HTMLInputElement>('input[value="eraser"]'))
      await act(async () => eraser.click())
      await setBrush(container, 20)
      await stroke(svg, [
        [5, 5],
        [15, 5],
      ])
      expect(confirmButton(container).disabled).toBe(true)
      expect(container.querySelector('[role="status"]')?.textContent).toBe(m.inspector_mask_empty())
    })

    test('nothing painted means the confirm button cannot be pressed', async () => {
      const { container, onConfirm } = await open()
      const confirm = confirmButton(container)
      expect(confirm.disabled).toBe(true)
      expect(buttonNamed(container, m.inspector_mask_undo()).disabled).toBe(true)
      expect(buttonNamed(container, m.inspector_mask_clear()).disabled).toBe(true)
      await act(async () => confirm.click())
      expect(onConfirm).not.toHaveBeenCalled()
    })

    test('clear all empties the picture, and undo brings back each step', async () => {
      const { container, svg } = await open()
      await stroke(svg, [[5, 5]])
      await stroke(svg, [[30, 20]])
      expect(svg.querySelectorAll('mask path')).toHaveLength(2)

      await act(async () => buttonNamed(container, m.inspector_mask_clear()).click())
      expect(svg.querySelectorAll('mask path')).toHaveLength(0)
      expect(confirmButton(container).disabled).toBe(true)

      const undo = buttonNamed(container, m.inspector_mask_undo())
      await act(async () => undo.click())
      expect(svg.querySelectorAll('mask path')).toHaveLength(2)
      await act(async () => undo.click())
      expect(svg.querySelectorAll('mask path')).toHaveLength(1)
      await act(async () => undo.click())
      expect(svg.querySelectorAll('mask path')).toHaveLength(0)
      expect(undo.disabled).toBe(true)
    })

    test('a second finger does not paint while the first is still drawing', async () => {
      const { svg } = await open()
      await act(async () => {
        svg.dispatchEvent(pointer('pointerdown', 5, 5, 1))
        svg.dispatchEvent(pointer('pointerdown', 30, 20, 2))
        svg.dispatchEvent(pointer('pointermove', 35, 25, 2))
        svg.dispatchEvent(pointer('pointerup', 35, 25, 2))
        svg.dispatchEvent(pointer('pointerup', 6, 5, 1))
      })
      const paths = svg.querySelectorAll('mask path')
      expect(paths).toHaveLength(1)
      expect(paths[0]?.getAttribute('d')).toBe('M10 10L12 10')
    })

    test('cancel and Esc call onCancel', async () => {
      const { container, onCancel } = await open()
      await act(async () => buttonNamed(container, m.inspector_mask_cancel()).click())
      expect(onCancel).toHaveBeenCalledTimes(1)
      // Esc は dialog を閉じ、close イベントになる
      await act(async () => {
        must(container.querySelector('dialog')).dispatchEvent(new Event('close'))
      })
      expect(onCancel).toHaveBeenCalledTimes(2)
    })

    test('a picture that fails to load says so and offers no canvas', async () => {
      const { container } = await render(
        <MaskPainter src="missing.png" onConfirm={() => {}} onCancel={() => {}} />,
      )
      await act(async () => {
        must(container.querySelector('img')).dispatchEvent(new Event('error'))
      })
      expect(container.textContent).toContain(m.inspector_load_failed())
      expect(container.querySelector('svg[data-mask-canvas]')).toBeNull()
      expect(confirmButton(container).disabled).toBe(true)
    })
  })

  describe('paint', () => {
    const dot = (x: number): Stroke => ({ erase: false, radius: 1, points: [{ x, y: 0 }] })

    test('ignores moves and ends from a pointer that is not drawing', () => {
      const started = paint(INITIAL, { type: 'start', pointerId: 1, stroke: dot(0) })
      const size = { width: 4, height: 4 }
      expect(paint(started, { type: 'move', pointerId: 2, point: { x: 5, y: 5 } })).toBe(started)
      expect(paint(started, { type: 'end', pointerId: 2, size })).toBe(started)
      expect(paint(INITIAL, { type: 'end', pointerId: 1, size })).toBe(INITIAL)
    })

    test('does not add the same point twice in a row', () => {
      const started = paint(INITIAL, { type: 'start', pointerId: 1, stroke: dot(0) })
      expect(paint(started, { type: 'move', pointerId: 1, point: { x: 0, y: 0 } })).toBe(started)
    })

    test('undo with no history and clear with nothing painted change nothing', () => {
      expect(paint(INITIAL, { type: 'undo' })).toBe(INITIAL)
      expect(paint(INITIAL, { type: 'clear' })).toBe(INITIAL)
    })
  })
}
