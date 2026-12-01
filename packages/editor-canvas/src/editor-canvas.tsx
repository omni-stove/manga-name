// @vitest-environment jsdom
import { m } from '@manga/i18n'
import {
  type Bubble,
  FILL_COLORS,
  type ID,
  type Page,
  type Panel,
  type Patch,
  pageSizeOf,
  type Stroke,
} from '@manga/schema'
import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
} from 'react'
import type { Root } from 'react-dom/client'
import { BreakoutToolLayer } from './breakout-tool-layer'
import { bodyPath, bubbleGeometry } from './bubble-shape'
import { BubbleToolLayer } from './bubble-tool-layer'
import { DiagnosisLayer } from './diagnosis-layer'
import { FrameLayer } from './frame-layer'
import { GhostLayer } from './ghost-layer'
import { findFocus, findVector, focusRadius, toPagePoint } from './hint-ops'
import { HintsLayer } from './hints-layer'
import { panelBox, panelPolygon, polygonPoints } from './hit-test'
import { GUIDE, PageLayer } from './page-layer'
import { PanelToolLayer } from './panel-tool-layer'
import { pressurePath } from './pressure-stroke'
import { SfxToolLayer } from './sfx-tool-layer'
import { TurnLayer } from './turn-layer'
import type { CanvasViewport, EditorCanvasProps, Selection } from './types'
import { useBreakoutTool } from './use-breakout-tool'
import { useBubbleTool } from './use-bubble-tool'
import { fillPoints, useFill } from './use-fill'
import { useHintTool } from './use-hint-tool'
import { useLongPress } from './use-long-press'
import { useMove } from './use-move'
import { usePanelTool } from './use-panel-tool'
import { polylinePoints, SCRIBBLE_WIDTH, useScribble } from './use-scribble'
import { type ClientPoint, sameSelection, useSelection } from './use-selection'
import { useViewport } from './use-viewport'
import { zoomOf } from './view'

// SVG の中では :hover を属性で書けないので、生成ボタンの出し入れだけスタイルシートにする
const STYLE = `
.ec-generate { opacity: 0; pointer-events: none; transition: opacity 120ms; }
.ec-overlay:hover .ec-generate, .ec-generate:focus-visible { opacity: 1; pointer-events: auto; }
[data-layer="panel-tool"] [role="button"]:focus:not(:focus-visible) { outline: none; }
`

const HOVER = 'var(--guide-soft)'

const SCRIBBLE_COLORS: Record<Stroke['color'], string> = {
  ink: '#1f2937',
  red: '#dc2626',
  blue: '#2563eb',
}

// 赤入れの黒と見分けられるよう、下描きは鉛筆の色にする
const SKETCH_COLOR = '#64748b'

const IDLE_POINTER = { onPointerDown() {}, onPointerMove() {} }

/**
 * 1 ページを SVG で描くキャンバス。ユーザー単位は紙面の mm（`settings.pageSize`、見開きなら幅が 2 倍）で、
 * ズームとパンは viewBox で表す。ページの外側は作業台の色（`--surface-desk`）。
 * クリックで選択、ホバーで強調、Delete で削除、矢印キーで 0.01 刻みの移動。
 * `select` ツールでは選択中のコマかフキダシをドラッグで動かす。
 * 動かすコマとリサイズで引く辺は、画面上で 6px 以内なら隣のコマの辺、隣のコマからページのコマ間だけ離れた位置、
 * ページの内枠と端に吸い付き、Alt を押している間は吸い付かない。
 * `panel` ツールと手描きの最中を除き、要素の無いところ（作業台とコマの外）のドラッグでページを動かす。
 * 右クリックは押した要素を選んでから `onContextMenu` に渡す。手描きの最中を除き、タッチの長押しも右クリックとして扱う。
 * `panel` ツールではドラッグでコマを作り、選択中のコマをハンドルでリサイズ、ボタンで縦横に分割、
 * 「線で分割」か Alt + ドラッグで引いた斜めの線で分割、「結合」か Shift + クリックで押したコマと結合する。多角形のコマは
 * 頂点をドラッグで動かし、矩形のコマも Alt + 隅のドラッグで頂点を動かせる。
 * 作るコマの端は他のコマとページの端に 0.01 以内で吸い付き、頂点は他のコマの頂点にも吸い付く。
 * `bubble` ツールではコマのクリックでフキダシを作り、ドラッグで移動、隅のハンドルでリサイズ、
 * しっぽごとの先端のドラッグでそのしっぽを動かし、しっぽを足すハンドルのドラッグでしっぽを増やす。セリフは縦書きで、収まらなければ末尾を省略記号にする。
 * Patch はページ root 基準で `onChange` に 1 操作 1 回出し、Undo / Redo は持たない。
 * `focus` ツールではクリックで焦点を置き、ドラッグで動かし、選んだ描き文字を回転のハンドルのドラッグで傾ける。
 * `vector` ツールではドラッグでベクトルを作り、
 * 終点（と始点）が焦点かフキダシの上なら `targetFocusId`（と `sourceFocusId`）を付ける。
 * `layers.frames` が立っていれば、タチキリ枠、外枠、内枠をコマの上に重ねる。
 * シーンの見出しを持つコマには、右綴じは左上、左綴じは右上に出力に出ない見出しを出す。
 * 参考画像はページの白地の上、コマの下に描く。焦点とベクトルはフキダシの上に描き、
 * `layers.hints` を切ると描画も選択も操作もしない。
 * `scribble` ツールでは手描きの線を引き、消しゴムで 1 本ずつ消す。手描きのレイヤーが非表示なら何もしない。
 * `sketch` ツールも同じ操作で、線は `Page.sketch` に足す。下描きのレイヤーが非表示なら何もしない。
 * `fill` ツールではなぞった線を閉じた多角形にして `fillTool` の色で `Page.fills` に足し、クリックで選んだ塗りを Delete で消す。
 * `breakoutPanelId` を渡すと、ツールによらずクリックでそのコマのはみ出しの頂点を置き、最初の頂点のクリックか Enter で閉じる。
 * `diagnosis` があり `layers.diagnosis` が立っていれば、視線経路、bubble chain、焦点ごとの診断ラベル、
 * ページ下の集計行と凡例を重ねる。そのとき焦点の素のラベルは診断ラベルに譲る。
 * `turn` があれば、めくりの直前のページの最後のコマに「めくり」、直後のページの最初のコマに「めくり後」の印を重ねる。
 * ズームは `onViewportChange` で外に知らせ、受け取った `fit` と `zoomBy` で外からも変えられる。
 * `ghostPage` があれば、AI の提案で動く焦点とフキダシ、増えるベクトルを元の位置と提案の位置の両方で重ねる。
 * 作業用の色は `@manga/ui/tokens.css` の変数を参照するので、使う側でそれを読み込んでおく
 */
export function EditorCanvas(props: EditorCanvasProps) {
  const { page, settings, layers } = props
  const { w: pageW, h: pageH } = pageSizeOf(page, settings.pageSize)
  const svgRef = useRef<SVGSVGElement>(null)
  const idPrefix = `ec${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const viewport = useViewport(svgRef, pageW, pageH)
  const { view, base, spaceHeld, panning } = viewport
  const selection = useSelection({
    page,
    width: pageW,
    height: pageH,
    view,
    panning,
    hints: layers.hints,
    selection: props.selection,
    onChange: props.onChange,
    onSelect: props.onSelect,
  })
  const hintTool = useHintTool({
    page,
    width: pageW,
    height: pageH,
    view,
    panning,
    tool: props.tool,
    focusKind: props.focusKind ?? 'face',
    enabled: layers.hints,
    selection: props.selection,
    onChange: props.onChange,
    onSelect: props.onSelect,
  })
  const panelTool = usePanelTool({
    page,
    width: pageW,
    height: pageH,
    view,
    panning,
    tool: props.tool,
    direction: settings.direction,
    selection: props.selection,
    onChange: props.onChange,
    onSelect: props.onSelect,
  })
  const bubbleTool = useBubbleTool({
    page,
    width: pageW,
    height: pageH,
    view,
    panning,
    tool: props.tool,
    selection: props.selection,
    onChange: props.onChange,
    onSelect: props.onSelect,
  })
  const breakoutTool = useBreakoutTool({
    page,
    width: pageW,
    height: pageH,
    view,
    panning,
    panelId: props.breakoutPanelId ?? null,
    onChange: props.onChange,
    onEnd: () => props.onBreakoutEnd?.(),
  })
  const move = useMove({
    page,
    width: pageW,
    height: pageH,
    view,
    panning,
    active: props.tool === 'select',
    selection: props.selection,
    hitAt: selection.hitAt,
    onChange: props.onChange,
  })
  const liveRef = useRef<SVGPolylineElement>(null)
  const livePenRef = useRef<SVGPathElement>(null)
  const scribbleTool = props.scribbleTool ?? 'ink'
  const scribble = useScribble({
    page,
    key: 'scribbles',
    width: pageW,
    height: pageH,
    view,
    tool: scribbleTool,
    liveRef,
    livePenRef,
    onChange: props.onChange,
  })
  const sketchLiveRef = useRef<SVGPolylineElement>(null)
  const sketchLivePenRef = useRef<SVGPathElement>(null)
  const sketch = useScribble({
    page,
    key: 'sketch',
    width: pageW,
    height: pageH,
    view,
    tool: props.sketchTool === 'eraser' ? 'eraser' : 'ink',
    liveRef: sketchLiveRef,
    livePenRef: sketchLivePenRef,
    onChange: props.onChange,
  })
  const fillLiveRef = useRef<SVGPolygonElement>(null)
  const fillTool = props.fillTool ?? 'black'
  const fill = useFill({
    page,
    width: pageW,
    height: pageH,
    view,
    active: props.tool === 'fill',
    tool: fillTool,
    liveRef: fillLiveRef,
    onChange: props.onChange,
  })
  // 塗りも手描きと同じく、どこからでもなぞり始められるよう要素の選択とパンに回さない
  const scribbleSelected =
    props.tool === 'scribble' || props.tool === 'sketch' || props.tool === 'fill'
  const diagnosis = layers.diagnosis ? props.diagnosis : null
  const scribbling =
    (props.tool === 'scribble' && layers.scribble) ||
    (props.tool === 'sketch' && layers.sketch) ||
    props.tool === 'fill'
  const pointer = scribbling
    ? props.tool === 'fill'
      ? fill.handlers
      : props.tool === 'sketch'
        ? sketch.handlers
        : scribble.handlers
    : scribbleSelected
      ? IDLE_POINTER
      : selection.handlers
  const hovered =
    scribbleSelected ||
    panelTool.draft !== null ||
    bubbleTool.draft !== null ||
    hintTool.draft !== null ||
    move.panelDraft !== null ||
    move.bubbleDraft !== null ||
    sameSelection(selection.hovered, props.selection)
      ? null
      : selection.hovered

  // 親が毎回作り直す onGenerate で PageLayer の memo が外れないよう、identity を固定して最新を呼ぶ
  const onGenerateRef = useRef(props.onGenerate)
  useLayoutEffect(() => {
    onGenerateRef.current = props.onGenerate
  })
  const generate = useCallback((panelId: ID) => onGenerateRef.current?.(panelId), [])

  const zoom = zoomOf(view, base)
  const { fit, zoomBy } = viewport
  const reportViewport = useEffectEvent((v: CanvasViewport) => props.onViewportChange?.(v))
  // base が変わると古い fit と zoomBy は何もしなくなるので、倍率が同じでも渡し直す
  useEffect(() => reportViewport({ zoom, fit, zoomBy }), [zoom, fit, zoomBy])

  const openMenu = (at: ClientPoint) => {
    if (!props.onContextMenu) return
    // メニューを閉じたときにフォーカスがキャンバスへ戻り、続けて Delete や矢印キーが効くようにする
    at.currentTarget.focus({ preventScroll: true })
    const target = selection.hitAt(at)
    if (target !== null && !sameSelection(target, props.selection)) props.onSelect(target)
    props.onContextMenu({ x: at.clientX, y: at.clientY, target, fit: viewport.fit })
  }
  const longPress = useLongPress((el, at) =>
    openMenu({ currentTarget: el, clientX: at.x, clientY: at.y }),
  )
  const cancelPointer = (e: ReactPointerEvent<SVGSVGElement>) => {
    viewport.handlers.onPointerCancel(e)
    panelTool.handlers.onPointerCancel(e)
    bubbleTool.handlers.onPointerCancel(e)
    hintTool.handlers.onPointerCancel(e)
    move.handlers.onPointerCancel(e)
    selection.handlers.onPointerCancel()
    scribble.handlers.onPointerCancel(e)
    sketch.handlers.onPointerCancel(e)
    fill.handlers.onPointerCancel(e)
  }

  const cursor = panning
    ? 'grabbing'
    : spaceHeld
      ? 'grab'
      : breakoutTool.draft || props.tool === 'panel' || hintTool.active || scribbling
        ? 'crosshair'
        : props.tool === 'bubble'
          ? selection.hovered?.kind === 'bubble'
            ? 'move'
            : 'crosshair'
          : move.panelDraft !== null ||
              move.bubbleDraft !== null ||
              (props.tool === 'select' &&
                (selection.hovered?.kind === 'panel' || selection.hovered?.kind === 'bubble') &&
                sameSelection(selection.hovered, props.selection))
            ? 'move'
            : !scribbleSelected && selection.hovered !== null
              ? 'pointer'
              : undefined

  return (
    <svg
      ref={svgRef}
      viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      preserveAspectRatio="xMidYMid meet"
      width="100%"
      height="100%"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: 選択要素のキー操作を受けるためキャンバスにフォーカスを置く
      tabIndex={0}
      data-zoom={zoom.toFixed(3)}
      style={{
        display: 'block',
        background: 'var(--surface-desk)',
        touchAction: 'none',
        userSelect: 'none',
        // iPad Safari は接頭辞付きしか効かず、1 本指の長押しで選択や吹き出しメニューが出て描画が止まる
        WebkitUserSelect: 'none',
        WebkitTouchCallout: 'none',
        outline: 'none',
        cursor,
      }}
      onPointerEnter={viewport.handlers.onPointerEnter}
      onPointerLeave={() => {
        viewport.handlers.onPointerLeave()
        selection.handlers.onPointerLeave()
      }}
      onPointerDown={(e) => {
        if (props.onContextMenu && !scribbling) longPress.onPointerDown(e)
        // 頂点を置くクリックを、パンや他のツールより先に取る
        breakoutTool.handlers.onPointerDown(e)
        viewport.handlers.onPointerDown(e)
        panelTool.handlers.onPointerDown(e)
        bubbleTool.handlers.onPointerDown(e)
        hintTool.handlers.onPointerDown(e)
        move.handlers.onPointerDown(e)
        pointer.onPointerDown(e)
        // panel ツールは何も無いところのドラッグでコマを作り、手描きはどこからでも線を引くので、パンに回さない
        if (props.tool !== 'panel' && !scribbling && selection.hitAt(e) === null) {
          viewport.panFromPress(e)
        }
      }}
      onPointerMove={(e) => {
        // 長押しはタイマーで発火し、各フックへ取り消しを渡せるイベントが無いので、その後の最初のイベントで渡す
        if (longPress.held(e)) {
          cancelPointer(e)
          return
        }
        longPress.onPointerMove(e)
        breakoutTool.handlers.onPointerMove(e)
        viewport.handlers.onPointerMove(e)
        panelTool.handlers.onPointerMove(e)
        bubbleTool.handlers.onPointerMove(e)
        hintTool.handlers.onPointerMove(e)
        move.handlers.onPointerMove(e)
        pointer.onPointerMove(e)
      }}
      onPointerUp={(e) => {
        // メニューを開いた指を離しても、クリックやドラッグの確定にしない
        if (longPress.end(e)) {
          cancelPointer(e)
          return
        }
        viewport.handlers.onPointerUp(e)
        panelTool.handlers.onPointerUp(e)
        bubbleTool.handlers.onPointerUp(e)
        hintTool.handlers.onPointerUp(e)
        move.handlers.onPointerUp(e)
        // 押している間にツールが切り替わっても、各フックの状態が取り残されないよう両方に渡す
        selection.handlers.onPointerUp(e)
        scribble.handlers.onPointerUp(e)
        sketch.handlers.onPointerUp(e)
        fill.handlers.onPointerUp(e)
      }}
      onPointerCancel={(e) => {
        longPress.end(e)
        cancelPointer(e)
      }}
      onContextMenu={(e) => {
        if (!props.onContextMenu) return
        e.preventDefault()
        if (!longPress.contextMenu()) openMenu(e)
      }}
      onKeyDown={(e) => {
        if (
          breakoutTool.handlers.onKeyDown(e) ||
          fill.handlers.onKeyDown(e) ||
          panelTool.handlers.onKeyDown(e) ||
          bubbleTool.handlers.onKeyDown(e) ||
          hintTool.handlers.onKeyDown(e) ||
          move.handlers.onKeyDown(e)
        ) {
          return
        }
        selection.handlers.onKeyDown(e)
      }}
    >
      <title>{m.page()}</title>
      <style>{STYLE}</style>
      <PageLayer
        page={page}
        width={pageW}
        height={pageH}
        direction={settings.direction}
        showArt={layers.art}
        showReference={layers.reference}
        resolveAsset={props.resolveAsset}
        generating={props.generating}
        generatingPage={props.generatingPage ?? false}
        selection={props.selection}
        idPrefix={idPrefix}
        onGenerate={props.onGenerate ? generate : undefined}
      />
      {layers.frames && <FrameLayer page={page} width={pageW} height={pageH} />}
      {layers.sketch && (
        <g data-layer="sketch" pointerEvents="none">
          <Scribbles
            scribbles={page.sketch ?? NO_STROKES}
            width={pageW}
            height={pageH}
            color={SKETCH_COLOR}
          />
          {scribbling && props.tool === 'sketch' && (
            <>
              <polyline
                ref={sketchLiveRef}
                data-live-stroke
                fill="none"
                stroke={SKETCH_COLOR}
                strokeWidth={SCRIBBLE_WIDTH * pageW}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path ref={sketchLivePenRef} data-live-pen-stroke fill={SKETCH_COLOR} />
            </>
          )}
        </g>
      )}
      {layers.scribble && (
        <g data-layer="scribble" pointerEvents="none">
          <Scribbles scribbles={page.scribbles} width={pageW} height={pageH} />
          {scribbling && props.tool === 'scribble' && (
            <>
              <polyline
                ref={liveRef}
                data-live-stroke
                fill="none"
                stroke={SCRIBBLE_COLORS[scribbleTool === 'eraser' ? 'ink' : scribbleTool]}
                strokeWidth={SCRIBBLE_WIDTH * pageW}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                ref={livePenRef}
                data-live-pen-stroke
                fill={SCRIBBLE_COLORS[scribbleTool === 'eraser' ? 'ink' : scribbleTool]}
              />
            </>
          )}
        </g>
      )}
      {props.tool === 'fill' && (
        <g data-layer="fill-tool" pointerEvents="none">
          <polygon
            ref={fillLiveRef}
            data-live-fill
            fill={FILL_COLORS[fillTool]}
            fillOpacity={0.6}
            stroke={GUIDE}
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
          {fill.selected && (
            <polygon
              data-selected-fill-id={fill.selected.id}
              points={fillPoints(fill.selected.points, pageW, pageH)}
              fill="none"
              style={{ stroke: GUIDE }}
              strokeWidth={2}
              strokeDasharray="4 2"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </g>
      )}
      {layers.hints && (
        <HintsLayer
          page={page}
          width={pageW}
          height={pageH}
          selection={props.selection}
          draft={hintTool.draft}
          labels={diagnosis === null}
        />
      )}
      {diagnosis !== null && (
        <DiagnosisLayer page={page} diagnosis={diagnosis} width={pageW} height={pageH} />
      )}
      {props.turn && (props.turn.before || props.turn.after) && (
        <TurnLayer
          page={page}
          turn={props.turn}
          direction={settings.direction}
          width={pageW}
          height={pageH}
        />
      )}
      {props.ghostPage && (
        <GhostLayer page={page} ghost={props.ghostPage} width={pageW} height={pageH} />
      )}
      <Highlight page={page} width={pageW} height={pageH} target={hovered} />
      <PanelToolLayer
        selected={panelTool.selected}
        draft={panelTool.draft ?? move.panelDraft}
        width={pageW}
        height={pageH}
        handleSize={panelTool.handleSize}
        cutting={panelTool.cutting}
        merging={panelTool.merging}
        onSplit={panelTool.split}
        onToggleCut={panelTool.toggleCut}
        onToggleMerge={panelTool.toggleMerge}
      />
      <BubbleToolLayer
        selected={bubbleTool.selected}
        draft={bubbleTool.draft ?? move.bubbleDraft}
        handleSize={bubbleTool.handleSize}
      />
      {breakoutTool.draft && breakoutTool.draft.points.length > 0 && (
        <BreakoutToolLayer
          draft={breakoutTool.draft}
          width={pageW}
          height={pageH}
          closeSize={breakoutTool.closeSize}
        />
      )}
      <SfxToolLayer rotation={hintTool.rotation} handleSize={hintTool.handleSize} />
    </svg>
  )
}

// sketch が無いページで毎回新しい空配列を渡し、Scribbles の memo を外さない
const NO_STROKES: Stroke[] = []

/**
 * 手描きの線。描いている間は再描画しないよう scribbles が変わったときだけ描き直す。
 * color を渡すと Stroke.color の代わりにその色で描く
 */
const Scribbles = memo(function Scribbles({
  scribbles,
  width,
  height,
  color,
}: {
  scribbles: Stroke[]
  width: number
  height: number
  color?: string
}) {
  return scribbles.map((stroke) => (
    <StrokeLine key={stroke.id} stroke={stroke} width={width} height={height} color={color} />
  ))
})

// 1 本足すたびに 500 本の points 文字列を作り直すと 1 フレームに収まらないので、Patch で変わらなかった線は描き直さない
const StrokeLine = memo(function StrokeLine({
  stroke,
  width,
  height,
  color,
}: {
  stroke: Stroke
  width: number
  height: number
  color?: string
}) {
  if (stroke.pressure) {
    return (
      <path
        data-stroke-id={stroke.id}
        d={pressurePath(stroke.points, stroke.pressure, stroke.width, width, height)}
        fill={color ?? SCRIBBLE_COLORS[stroke.color]}
      />
    )
  }
  return (
    <polyline
      data-stroke-id={stroke.id}
      points={polylinePoints(stroke.points, width, height)}
      fill="none"
      stroke={color ?? SCRIBBLE_COLORS[stroke.color]}
      strokeWidth={stroke.width * width}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  )
})

// React Compiler 1.0 が Highlight の中の Math.max でコード生成に失敗するので、コンポーネントの外で計算する
function highlightRadius(weight: number): number {
  return Math.max(focusRadius(weight), 1.5)
}

/** ホバー中の要素の輪郭。選択中の要素には出さない */
function Highlight({
  page,
  width,
  height,
  target,
}: {
  page: Page
  width: number
  height: number
  target: Selection
}) {
  if (target === null) return null
  // var() は CSS の値なので、表示属性ではなく style で渡す
  const stroke = {
    fill: 'none',
    style: { stroke: HOVER },
    strokeWidth: 2,
    vectorEffect: 'non-scaling-stroke',
    pointerEvents: 'none',
  } as const
  if (target.kind === 'panel') {
    const panel = page.panels.find((p) => p.id === target.id)
    if (!panel) return null
    return (
      <g data-layer="highlight" data-hovered-id={target.id}>
        <polygon points={polygonPoints(panelPolygon(panel, width, height))} {...stroke} />
      </g>
    )
  }
  if (target.kind === 'bubble') {
    for (const panel of page.panels) {
      const bubble = panel.bubbles.find((b) => b.id === target.id)
      if (!bubble) continue
      const d = bodyPath(bubble.shape, bubbleGeometry(bubble, panelBox(panel, width, height)))
      return (
        <g data-layer="highlight" data-hovered-id={target.id}>
          <path d={d} {...stroke} />
        </g>
      )
    }
    return null
  }
  if (target.kind === 'focus') {
    const at = findFocus(page, target.id)
    const focus = at?.panel.focusPoints[at.index]
    if (!at || !focus) return null
    const c = toPagePoint(at.panel, width, height, focus.pos)
    return (
      <g data-layer="highlight" data-hovered-id={target.id}>
        <circle cx={c.x} cy={c.y} r={highlightRadius(focus.weight)} {...stroke} />
      </g>
    )
  }
  const at = findVector(page, target.id)
  const vector = at?.panel.vectors[at.index]
  if (!at || !vector) return null
  const from = toPagePoint(at.panel, width, height, vector.from)
  const to = toPagePoint(at.panel, width, height, vector.to)
  return (
    <g data-layer="highlight" data-hovered-id={target.id}>
      <line
        x1={from.x}
        y1={from.y}
        x2={to.x}
        y2={to.y}
        {...stroke}
        strokeWidth={5}
        strokeOpacity={0.6}
      />
    </g>
  )
}

if (import.meta.vitest) {
  const { afterEach, describe, expect, test, vi } = import.meta.vitest
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { BubbleSchema, fixtures, INNER_FRAME, panelOutline } = await import('@manga/schema')
  const { LONG_PRESS_MS } = await import('./use-long-press')
  const { fitView } = await import('./view')

  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

  const project = fixtures.samplePage01
  const samplePage = project.episodes[0]?.pages[0] as Page

  const fixtureArtUrl = (panelId: string) =>
    new URL(`../../../fixtures/art/${panelId}.png`, import.meta.url).href

  /** 全コマに fixtures/art/<panelId>.png を採用したページ */
  const pageWithArts: Page = {
    ...samplePage,
    panels: samplePage.panels.map((panel) => ({
      ...panel,
      arts: [
        {
          id: `art_${panel.id}`,
          ref: `file:art/${panel.id}.png`,
          provider: 'fake',
          prompt: 'p',
          createdAt: '2026-10-16T00:00:00.000Z',
        },
      ],
      artId: `art_${panel.id}`,
    })),
  }

  const resolveFixture = (ref: string) =>
    Promise.resolve(fixtureArtUrl(ref.replace(/^file:art\//, '').replace(/\.png$/, '')))

  const defaults: EditorCanvasProps = {
    page: samplePage,
    settings: project.settings,
    characters: project.characters,
    diagnosis: null,
    selection: null,
    tool: 'select',
    layers: {
      reference: true,
      art: true,
      scribble: true,
      sketch: true,
      hints: true,
      diagnosis: true,
      frames: true,
    },
    generating: new Set(),
    onChange: () => {},
    onSelect: () => {},
    resolveAsset: resolveFixture,
  }

  const roots: Root[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount())
    document.body.replaceChildren()
  })

  function must<T>(value: T | null | undefined): T {
    if (value === null || value === undefined) throw new Error('missing')
    return value
  }

  async function mount(props: EditorCanvasProps) {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => root.render(<EditorCanvas {...props} />))
    return { svg: must(container.querySelector('svg')), root }
  }

  async function render(overrides: Partial<EditorCanvasProps> = {}) {
    return (await mount({ ...defaults, ...overrides })).svg
  }

  describe('drawing the fixture', () => {
    test('six panels, three bubbles, vertical dialogue', async () => {
      const svg = await render()
      expect(svg.querySelectorAll('[data-panel-id]')).toHaveLength(6)
      expect(svg.querySelectorAll('[data-panel-number]')).toHaveLength(6)
      expect(svg.querySelectorAll('[data-bubble-id]')).toHaveLength(3)
      const lines = [...svg.querySelectorAll('text[writing-mode="vertical-rl"]')]
      expect(lines).toHaveLength(3)
      expect(lines.map((t) => t.textContent).sort()).toEqual(['……', '……？', '……芽が'].sort())
    })

    test('legible dialogue gets no alert', async () => {
      const svg = await render()
      expect(svg.querySelectorAll('[data-bubble-alert]')).toHaveLength(0)
    })

    test('a locked panel or bubble shows a lock under its number', async () => {
      expect((await render()).querySelectorAll('[data-locked]')).toHaveLength(0)
      const page: Page = {
        ...samplePage,
        panels: samplePage.panels.map((panel) => ({
          ...panel,
          locked: panel.id === 'pn_2' || undefined,
          bubbles: panel.bubbles.map((b) => (b.id === 'bb_3' ? { ...b, locked: true } : b)),
        })),
      }
      const svg = await render({ page })
      expect(svg.querySelectorAll('[data-locked]')).toHaveLength(2)
      expect(
        svg.querySelector('[data-panel-id="pn_2"] [data-panel-number] [data-locked]'),
      ).not.toBeNull()
      expect(svg.querySelector('[data-bubble-id="bb_3"] [data-locked]')).not.toBeNull()
    })

    /** pn_3 の唯一のフキダシ bb_3 を差し替えたページ */
    const withBubble3 = (patch: Partial<Panel['bubbles'][number]>): Page => ({
      ...samplePage,
      panels: samplePage.panels.map((panel) =>
        panel.id === 'pn_3'
          ? { ...panel, bubbles: panel.bubbles.map((b) => ({ ...b, ...patch })) }
          : panel,
      ),
    })

    test('dialogue too long for its bubble gets an alert with a readable label', async () => {
      const svg = await render({ page: withBubble3({ text: 'あ'.repeat(200) }) })
      const alert = must(svg.querySelector('[data-bubble-id="bb_3"] [data-bubble-alert]'))
      expect(alert.getAttribute('role')).toBe('img')
      expect(alert.getAttribute('aria-label')).toBe(m.editor_canvas_bubble_text_truncated())
    })

    test('dialogue of a bubble cut by the panel edge sits in the visible part', async () => {
      const svg = await render({ page: withBubble3({ pos: { x: 1, y: 0.5 }, tails: undefined }) })
      const panel = must(samplePage.panels.find((p) => p.id === 'pn_3'))
      const edge = (panel.rect.x + panel.rect.w) * project.settings.pageSize.w
      const columns = [...svg.querySelectorAll('[data-bubble-id="bb_3"] tspan')]
      expect(columns.length).toBeGreaterThan(0)
      for (const column of columns) expect(Number(column.getAttribute('x'))).toBeLessThan(edge)
    })

    test('dialogue of a bubble past the inner frame sits inside the inner frame', async () => {
      // bb_1 は裁ち切りのコマ pn_1 の右端寄りに置かれ、本体が内枠の右に出ている
      const svg = await render()
      const edge = (INNER_FRAME.x + INNER_FRAME.w) * project.settings.pageSize.w
      const columns = [...svg.querySelectorAll('[data-bubble-id="bb_1"] tspan')]
      expect(columns.length).toBeGreaterThan(0)
      for (const column of columns) expect(Number(column.getAttribute('x'))).toBeLessThan(edge)
    })

    test('panels without art show camera and note in grey, and no image', async () => {
      const svg = await render()
      expect(svg.querySelectorAll('image')).toHaveLength(0)
      const first = must(svg.querySelector('[data-panel-id="pn_1"] [data-placeholder]'))
      expect(first.textContent).toContain('[ロング]')
      expect(first.textContent).toContain('ガラス結晶の森')
    })

    test('a panel without art shows its camera and angle together, or the angle alone', async () => {
      const [pn1, ...rest] = samplePage.panels as [Panel, ...Panel[]]
      const shotOf = async (panel: Panel) =>
        must(
          (await render({ page: { ...samplePage, panels: [panel, ...rest] } })).querySelector(
            '[data-panel-id="pn_1"] [data-shot]',
          ),
        ).textContent
      expect(await shotOf({ ...pn1, camera: 'bust', angle: 'high' })).toBe(
        `[${m.panel_camera_bust()}・${m.panel_angle_high()}]`,
      )
      expect(await shotOf({ ...pn1, camera: undefined, note: undefined, angle: 'low' })).toBe(
        `[${m.panel_angle_low()}]`,
      )
    })

    test('a panel with a scene shows the heading at the top-left, or at the top-right left of the number in ltr', async () => {
      const [pn1, pn2, ...rest] = samplePage.panels as [Panel, Panel, ...Panel[]]
      const page = { ...samplePage, panels: [{ ...pn1, scene: '放課後・屋上' }, pn2, ...rest] }
      const labelIn = (svg: SVGSVGElement) =>
        must(svg.querySelector('[data-panel-id="pn_1"] [data-scene-label]'))
      const { w } = project.settings.pageSize

      const rtl = labelIn(await render({ page }))
      expect(rtl.textContent).toBe(m.panel_scene_heading({ scene: '放課後・屋上' }))
      expect(rtl.getAttribute('text-anchor')).toBe('start')
      expect(Number(rtl.getAttribute('x'))).toBeLessThan((pn1.rect.x + pn1.rect.w / 2) * w)

      const ltrSvg = await render({ page, settings: { ...project.settings, direction: 'ltr' } })
      const ltr = labelIn(ltrSvg)
      expect(ltr.getAttribute('text-anchor')).toBe('end')
      expect(Number(ltr.getAttribute('x'))).toBeGreaterThan((pn1.rect.x + pn1.rect.w / 2) * w)
      const number = must(ltrSvg.querySelector('[data-panel-id="pn_1"] [data-panel-number] circle'))
      expect(Number(ltr.getAttribute('x'))).toBeLessThan(
        Number(number.getAttribute('cx')) - Number(number.getAttribute('r')),
      )

      const plain = await render()
      expect(plain.querySelector('[data-scene-label]')).toBeNull()
    })

    test('a beat panel without art shows the beat mark in its placeholder', async () => {
      const [pn1, ...rest] = samplePage.panels as [Panel, ...Panel[]]
      const bare = { ...pn1, camera: undefined, note: undefined }
      expect(
        (await render({ page: { ...samplePage, panels: [bare, ...rest] } })).querySelector(
          '[data-panel-id="pn_1"] [data-placeholder]',
        ),
      ).toBeNull()
      const svg = await render({
        page: { ...samplePage, panels: [{ ...bare, beat: true as const }, ...rest] },
      })
      const placeholder = must(svg.querySelector('[data-panel-id="pn_1"] [data-placeholder]'))
      expect(placeholder.textContent).toBe(m.panel_beat_mark())
    })

    test('a black panel is filled black and the dialogue of an unpainted bubble in it is white', async () => {
      const [pn1, ...rest] = samplePage.panels as [Panel, ...Panel[]]
      const bubble = BubbleSchema.parse({
        id: 'bb_black',
        order: 9,
        text: '……',
        shape: 'none',
        pos: { x: 0.5, y: 0.5 },
        size: { w: 0.3, h: 0.5 },
      })
      const page = {
        ...samplePage,
        panels: [{ ...pn1, fill: 'black' as const, bubbles: [bubble] }, ...rest],
      }
      const svg = await render({ page })
      expect(svg.querySelector('[data-panel-id="pn_1"] [data-panel-fill="black"]')).not.toBeNull()
      expect(svg.querySelector('[data-panel-id="pn_2"] [data-panel-fill]')).toBeNull()
      const text = must(svg.querySelector('[data-bubble-id="bb_black"] text[writing-mode]'))
      expect(text.getAttribute('fill')).toBe('#fff')
    })

    test('a black bubble is filled black with white dialogue, and none ignores the black fill', async () => {
      const black = await render({ page: withBubble3({ shape: 'normal', fill: 'black' }) })
      const bubble = must(black.querySelector('[data-bubble-id="bb_3"]'))
      expect(bubble.getAttribute('data-bubble-fill')).toBe('black')
      const fills = [...bubble.querySelectorAll('path')].map((p) => p.getAttribute('fill'))
      expect(fills).toContain('#000')
      expect(fills).not.toContain('#fff')
      expect(must(bubble.querySelector('text[writing-mode]')).getAttribute('fill')).toBe('#fff')

      const none = await render({ page: withBubble3({ shape: 'none', fill: 'black' }) })
      const unpainted = must(none.querySelector('[data-bubble-id="bb_3"]'))
      expect(unpainted.getAttribute('data-bubble-fill')).toBeNull()
      expect(must(unpainted.querySelector('text[writing-mode]')).getAttribute('fill')).toBe('#000')
    })

    test('joined bubbles share one outline with a neck in the line of the holder, and each keeps its dialogue', async () => {
      const panel3 = must(samplePage.panels.find((p) => p.id === 'pn_3'))
      const bb3 = must(panel3.bubbles[0])
      const page: Page = {
        ...samplePage,
        panels: samplePage.panels.map((panel) =>
          panel.id === 'pn_3'
            ? {
                ...panel,
                bubbles: [
                  { ...bb3, shape: 'whisper', joinedTo: 'bj_1' },
                  { ...bb3, id: 'bj_1', order: 2, shape: 'urchin', pos: { x: 0.2, y: 0.6 } },
                ],
              }
            : panel,
        ),
      }
      const props = { ...defaults, page }
      const { svg, root } = await mount({ ...props, selection: { kind: 'bubble', id: 'bj_1' } })
      // 選択を移して描き直しても、組は 1 つの輪郭のまま
      await act(async () =>
        root.render(<EditorCanvas {...props} selection={{ kind: 'bubble', id: 'bb_3' }} />),
      )
      const group = must(svg.querySelector('[data-bubble-group="bb_3 bj_1"]'))
      expect(
        must(group.querySelector('[data-bubble-id="bb_3"]')).getAttribute('data-joined-to'),
      ).toBe('bj_1')
      expect(group.querySelectorAll('[data-bubble-id] text[writing-mode]')).toHaveLength(2)
      // 輪郭は組でまとめて描き、フキダシごとには描かない。線を持たないウニには太線を引かず、
      // ささやきの本体としっぽと首にだけ破線を引く
      expect(group.querySelector('[data-bubble-id] path[stroke]')).toBeNull()
      const strokes = [...group.querySelectorAll(':scope > g > path[stroke="#000"]')]
      expect(strokes).toHaveLength(1 + (bb3.tails?.length ?? 0) + 1)
      for (const stroke of strokes) expect(stroke.getAttribute('stroke-dasharray')).not.toBeNull()
      expect(group.querySelectorAll(':scope > g > path[fill="#000"]:not([stroke])')).toHaveLength(1)
    })

    test('dialogue is set in the typeface of the shape unless the bubble names one', async () => {
      const textOf = (svg: SVGSVGElement) =>
        must(svg.querySelector('[data-bubble-id="bb_3"] text[writing-mode]'))
      const narration = textOf(await render({ page: withBubble3({ shape: 'narration' }) }))
      expect(narration.getAttribute('font-family')).toContain('Noto Serif JP')
      const shout = textOf(await render({ page: withBubble3({ shape: 'shout' }) }))
      expect(shout.getAttribute('font-weight')).toBe('700')
      const named = textOf(
        await render({ page: withBubble3({ shape: 'narration', typeface: 'rounded' }) }),
      )
      expect(named.getAttribute('font-family')).toContain('M PLUS Rounded 1c')
      const hand = textOf(
        await render({ page: withBubble3({ shape: 'whisper', typeface: 'hand' }) }),
      )
      expect(hand.getAttribute('font-family')).toContain('Yomogi')
    })

    test('horizontal dialogue goes left to right in lines down the bubble, with ruby above', async () => {
      const svg = await render({
        page: withBubble3({
          writing: 'horizontal',
          text: '|魔法《まほう》\nHello',
          pos: { x: 0.5, y: 0.5 },
          size: { w: 0.6, h: 0.4 },
        }),
      })
      const bubble = must(svg.querySelector('[data-bubble-id="bb_3"]'))
      expect(bubble.getAttribute('data-writing')).toBe('horizontal')
      expect(bubble.querySelector('text[writing-mode]')).toBeNull()
      const text = must(bubble.querySelector('text[data-dialogue]'))
      expect(text.getAttribute('dominant-baseline')).toBe('central')
      const lines = [...text.querySelectorAll('tspan')]
      expect(lines.map((l) => l.textContent)).toEqual(['魔法', 'Hello'])
      const [first, second] = lines.map((l) => ({
        x: Number(l.getAttribute('x')),
        y: Number(l.getAttribute('y')),
      }))
      expect(second?.x).toBeCloseTo(first?.x ?? 0)
      expect(second?.y).toBeGreaterThan(first?.y ?? 0)
      const ruby = must(bubble.querySelector('[data-ruby]'))
      expect(ruby.textContent).toBe('まほう')
      expect(Number(ruby.getAttribute('x'))).toBeCloseTo(first?.x ?? 0)
      expect(Number(ruby.getAttribute('y'))).toBeLessThan(first?.y ?? 0)

      const vertical = await render({ page: withBubble3({ text: 'Hello' }) })
      const unset = must(vertical.querySelector('[data-bubble-id="bb_3"]'))
      expect(unset.getAttribute('data-writing')).toBeNull()
      expect(unset.querySelector('text[writing-mode]')).not.toBeNull()
    })

    test('vertical dialogue sets !? and two-digit numbers upright, one glyph wide, between the vertical runs, with full-width marks made half-width', async () => {
      const svg = await render({
        page: withBubble3({
          text: 'え!?12月！？',
          pos: { x: 0.5, y: 0.5 },
          size: { w: 0.3, h: 0.9 },
        }),
      })
      const bubble = must(svg.querySelector('[data-bubble-id="bb_3"]'))
      const runs = [...must(bubble.querySelector('text[data-dialogue]')).querySelectorAll('tspan')]
      expect(runs.map((r) => r.textContent)).toEqual(['え', '月'])
      const uprights = [...bubble.querySelectorAll('text[data-upright]')]
      expect(uprights.map((u) => u.textContent)).toEqual(['!?', '12', '!?'])
      for (const u of uprights) expect(u.getAttribute('writing-mode')).toBeNull()
      const [marks, digits, wide] = uprights
      expect(marks?.getAttribute('textLength')).toBeNull()
      expect(wide?.getAttribute('textLength')).toBeNull()
      expect(Number(digits?.getAttribute('textLength'))).toBeCloseTo(
        Number(digits?.getAttribute('font-size')),
      )
      const ys = [runs[0], marks, digits, runs[1], wide].map((e) => Number(e?.getAttribute('y')))
      expect(ys).toEqual([...ys].sort((p, q) => p - q))
      expect(new Set([runs[0], marks, digits].map((e) => e?.getAttribute('x'))).size).toBe(1)
    })

    test('a borderless panel is drawn first with a dashed guide outline, and framed panels get a white ground', async () => {
      const [pn1, ...rest] = samplePage.panels as [Panel, ...Panel[]]
      const background = { ...pn1, id: 'pn_bg', order: 99, frame: 'none' as const }
      const page = { ...samplePage, panels: [pn1, ...rest, background] }
      const svg = await render({ page })
      const ids = [...svg.querySelectorAll('[data-layer="page"] > [data-panel-id]')].map((g) =>
        g.getAttribute('data-panel-id'),
      )
      expect(ids[0]).toBe('pn_bg')
      const frame = must(svg.querySelector('[data-panel-id="pn_bg"] > [data-panel-frame="none"]'))
      expect(frame.getAttribute('stroke-dasharray')).not.toBeNull()
      expect(svg.querySelector('[data-panel-id="pn_bg"] [data-panel-fill="white"]')).toBeNull()
      expect(svg.querySelector('[data-panel-id="pn_1"] [data-panel-fill="white"]')).not.toBeNull()

      const plain = await render({ page: samplePage })
      expect(plain.querySelector('[data-panel-fill="white"]')).toBeNull()
    })

    test('a black-ground page paints the paper black and gives framed panels a white ground', async () => {
      const svg = await render({ page: { ...samplePage, ground: 'black' } })
      expect(must(svg.querySelector('[data-ground]')).getAttribute('fill')).toBe('#000')
      expect(svg.querySelectorAll('[data-panel-fill="white"]')).toHaveLength(
        samplePage.panels.length,
      )
    })

    test('frame styles shape the outline, dash or double the line, and soften the edge', async () => {
      const frames = ['round', 'wavy', 'dashed', 'double', 'soft', 'cloud'] as const
      const page = {
        ...samplePage,
        panels: samplePage.panels.map((p, i) => (frames[i] ? { ...p, frame: frames[i] } : p)),
      }
      const svg = await render({ page })
      const frameOf = (id: string) =>
        must(svg.querySelector<SVGElement>(`[data-panel-id="${id}"] > [data-panel-frame]`))
      const corners = (id: string) => frameOf(id).getAttribute('points')?.split(' ').length
      expect(corners('pn_1')).toBeGreaterThan(4)
      expect(corners('pn_2')).toBeGreaterThan(4)
      expect(frameOf('pn_3').getAttribute('stroke-dasharray')).toBe('6 3')
      expect(frameOf('pn_4').getAttribute('stroke-width')).toBe('3')
      expect(frameOf('pn_5').style.stroke).toBe('var(--guide)')
      expect(svg.querySelector('[data-panel-id="pn_5"] [data-soft-edge]')).not.toBeNull()
      expect(corners('pn_6')).toBeGreaterThan(4)
    })

    test('effect lines are clipped to the panel, drawn above the art and below the bubbles and the frame', async () => {
      expect((await render({})).querySelector('[data-panel-effect]')).toBeNull()
      const page = {
        ...samplePage,
        panels: samplePage.panels.map((p) =>
          p.id === 'pn_1'
            ? { ...p, effect: 'focus_lines' as const }
            : p.id === 'pn_2'
              ? { ...p, effect: 'speed_lines' as const, fill: 'black' as const }
              : p,
        ),
      }
      const svg = await render({ page })
      const focus = must(svg.querySelector<SVGPathElement>('[data-panel-effect="focus_lines"]'))
      expect(focus.closest('[data-panel-id]')?.getAttribute('data-panel-id')).toBe('pn_1')
      expect(focus.getAttribute('fill')).toBe('#000')
      expect(focus.getAttribute('clip-path')).toMatch(/^url\(#.+-clip-\d+\)$/)
      expect(focus.getAttribute('d')?.match(/M/g)?.length).toBeGreaterThan(20)
      const following = (a: Element, b: Element) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
      const bubble = must(svg.querySelector('[data-panel-id="pn_1"] [data-bubble-id]'))
      expect(following(focus, bubble)).toBeTruthy()
      const frame = must(svg.querySelector('[data-panel-id="pn_1"] > [data-panel-frame]'))
      expect(following(focus, frame)).toBeTruthy()

      const speed = must(svg.querySelector('[data-panel-effect="speed_lines"]'))
      expect(speed.getAttribute('fill')).toBe('#fff')
      // 同じコマからは同じ線が出る
      const again = await render({ page })
      expect(must(again.querySelector('[data-panel-effect="speed_lines"]')).getAttribute('d')).toBe(
        speed.getAttribute('d'),
      )
    })

    test('a beta flash paints the panel black, radiates white wedges and whitens unpainted dialogue', async () => {
      const [pn1, ...rest] = samplePage.panels as [Panel, ...Panel[]]
      const bubble = BubbleSchema.parse({
        id: 'bb_flash',
        order: 9,
        text: '……',
        shape: 'none',
        pos: { x: 0.5, y: 0.5 },
        size: { w: 0.3, h: 0.5 },
      })
      const page = {
        ...samplePage,
        panels: [{ ...pn1, effect: 'beta_flash' as const, bubbles: [bubble] }, ...rest],
      }
      const svg = await render({ page })
      expect(svg.querySelector('[data-panel-id="pn_1"] [data-panel-fill="black"]')).not.toBeNull()
      const flash = must(svg.querySelector('[data-panel-effect="beta_flash"]'))
      expect(flash.closest('[data-panel-id]')?.getAttribute('data-panel-id')).toBe('pn_1')
      expect(flash.getAttribute('fill')).toBe('#fff')
      expect(flash.getAttribute('d')?.match(/M/g)?.length).toBeGreaterThan(20)
      const text = must(svg.querySelector('[data-bubble-id="bb_flash"] text[writing-mode]'))
      expect(text.getAttribute('fill')).toBe('#fff')
      const again = await render({ page })
      expect(must(again.querySelector('[data-panel-effect="beta_flash"]')).getAttribute('d')).toBe(
        flash.getAttribute('d'),
      )
    })

    test('a page overlay multiplies a gray rect over the whole page above the bubbles', async () => {
      expect((await render({})).querySelector('[data-overlay]')).toBeNull()
      const svg = await render({ page: { ...samplePage, overlay: 'gray' } })
      const overlay = must(svg.querySelector<SVGElement>('[data-overlay="gray"]'))
      expect(overlay.style.mixBlendMode).toBe('multiply')
      const bubble = must(svg.querySelector('[data-bubble-id]'))
      expect(
        bubble.compareDocumentPosition(overlay) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()
    })

    test('the hashira is written vertically in the outer margin at the end of the reading order, above the overlay', async () => {
      expect((await render({})).querySelector('[data-hashira]')).toBeNull()
      expect(
        (await render({ page: { ...samplePage, hashira: ' ' } })).querySelector('[data-hashira]'),
      ).toBeNull()

      const hashira = '次号、ついに対決！'
      const page = { ...samplePage, hashira, overlay: 'gray' as const }
      const { w, h } = project.settings.pageSize
      const textIn = (svg: SVGSVGElement) => must(svg.querySelector('[data-hashira] text'))

      const rtl = await render({ page, settings: { ...project.settings, direction: 'rtl' } })
      const rtlText = textIn(rtl)
      expect(rtlText.textContent).toContain('次号、ついに対決')
      expect(rtlText.getAttribute('writing-mode')).toBe('vertical-rl')
      const column = must(rtlText.querySelector('tspan'))
      expect(Number(column.getAttribute('x'))).toBeCloseTo((INNER_FRAME.x / 2) * w)
      expect(Number(column.getAttribute('y'))).toBeGreaterThan(INNER_FRAME.y * h)
      const overlay = must(rtl.querySelector('[data-overlay]'))
      expect(
        overlay.compareDocumentPosition(rtlText) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()

      const ltr = await render({ page, settings: { ...project.settings, direction: 'ltr' } })
      const ltrColumn = must(textIn(ltr).querySelector('tspan'))
      expect(Number(ltrColumn.getAttribute('x'))).toBeCloseTo((1 - INNER_FRAME.x / 2) * w)

      const black = await render({ page: { ...page, ground: 'black' } })
      expect(textIn(black).getAttribute('fill')).toBe('#fff')
    })

    test('the label of an sfx focus point is lettered in bold with a white outline, under the bubbles and the frame', async () => {
      const panel = must(samplePage.panels.find((p) => p.id === 'pn_3'))
      const sfx = (id: string, patch: Partial<Panel['focusPoints'][number]>) => ({
        id,
        kind: 'sfx' as const,
        label: 'ドン',
        pos: { x: 0.25, y: 0.5 },
        weight: 1,
        ...patch,
      })
      const page = {
        ...samplePage,
        panels: samplePage.panels.map((p) =>
          p.id === 'pn_3'
            ? {
                ...p,
                focusPoints: [
                  ...p.focusPoints,
                  sfx('fp_sfx', {}),
                  sfx('fp_empty', { label: '' }),
                  sfx('fp_face', { kind: 'face' }),
                ],
              }
            : p,
        ),
      }
      const svg = await render({ page })
      const lettered = [...svg.querySelectorAll('[data-sfx-id]')]
      expect(lettered.map((g) => g.getAttribute('data-sfx-id'))).toEqual(['fp_sfx'])
      const text = must(svg.querySelector('[data-sfx-id="fp_sfx"] text[data-dialogue]'))
      const outline = must(svg.querySelector('[data-sfx-id="fp_sfx"] text[aria-hidden]'))
      expect(text.textContent).toBe('ドン')
      expect(text.getAttribute('font-weight')).toBe('700')
      expect(text.getAttribute('fill')).toBe('#000')
      expect(outline.getAttribute('stroke')).toBe('#fff')
      expect(outline.getAttribute('paint-order')).toBe('stroke')
      const { w, h } = project.settings.pageSize
      const size = Math.min(panel.rect.w * w, panel.rect.h * h) * 0.25
      expect(Number(text.getAttribute('font-size'))).toBeCloseTo(size)
      const column = must(text.querySelector('tspan'))
      const center = {
        x: (panel.rect.x + panel.rect.w * 0.25) * w,
        y: (panel.rect.y + panel.rect.h * 0.5) * h,
      }
      expect(Number(column.getAttribute('x'))).toBeCloseTo(center.x)
      expect(Number(column.getAttribute('y'))).toBeCloseTo(center.y)

      const lettering = must(svg.querySelector('[data-sfx-id="fp_sfx"]'))
      expect(lettering.parentElement?.getAttribute('clip-path')).toMatch(/^url\(#/)
      const later = (selector: string) =>
        lettering.compareDocumentPosition(must(svg.querySelector(selector))) &
        Node.DOCUMENT_POSITION_FOLLOWING
      expect(later('[data-bubble-id="bb_3"]')).toBeTruthy()
      expect(later('[data-panel-id="pn_3"] > [data-panel-frame]')).toBeTruthy()
      // 焦点の印はヒントのレイヤーに残る
      expect(svg.querySelector('[data-focus-id="fp_sfx"]')).not.toBeNull()
      // 傾けない描き文字は回さない
      expect(lettering.getAttribute('transform')).toBeNull()
    })

    test('an sfx focus point letters with its own rotation, typeface and scale', async () => {
      const panel = must(samplePage.panels.find((p) => p.id === 'pn_3'))
      const focus = {
        id: 'fp_sfx',
        kind: 'sfx' as const,
        label: 'ドン',
        pos: { x: 0.25, y: 0.5 },
        weight: 0,
        rotation: -30,
        typeface: 'hand' as const,
        scale: 2,
      }
      const page = {
        ...samplePage,
        panels: samplePage.panels.map((p) =>
          p.id === 'pn_3' ? { ...p, focusPoints: [...p.focusPoints, focus] } : p,
        ),
      }
      const svg = await render({ page })
      const { w, h } = project.settings.pageSize
      const center = {
        x: (panel.rect.x + panel.rect.w * 0.25) * w,
        y: (panel.rect.y + panel.rect.h * 0.5) * h,
      }
      const lettering = must(svg.querySelector('[data-sfx-id="fp_sfx"]'))
      const transform = must(lettering.getAttribute('transform'))
      expect(transform).toMatch(/^rotate\(/)
      const [angle, x, y] = transform
        .replace(/^rotate\(|\)$/g, '')
        .split(' ')
        .map(Number)
      expect(angle).toBe(-30)
      expect(x).toBeCloseTo(center.x)
      expect(y).toBeCloseTo(center.y)
      const text = must(lettering.querySelector('text[writing-mode]'))
      expect(text.getAttribute('font-family')).toContain('Yomogi')
      const size = Math.min(panel.rect.w * w, panel.rect.h * h) * 0.08 * 2
      expect(Number(text.getAttribute('font-size'))).toBeCloseTo(size)
    })

    test('the selected panel gets a guide-coloured frame', async () => {
      const svg = await render({ selection: { kind: 'panel', id: 'pn_2' } })
      const frame = must(
        svg.querySelector<SVGPolygonElement>('[data-panel-id="pn_2"] > polygon[data-selected]'),
      )
      expect(frame.style.stroke).toBe('var(--guide)')
    })
  })

  describe('art', () => {
    test('the page tone filters the arts through the tone matrix', async () => {
      const svg = await render({ page: { ...pageWithArts, tone: 'sepia' } })
      const filter = must(svg.querySelector('filter[data-tone="sepia"]'))
      const image = must(svg.querySelector('[data-panel-id="pn_1"] image'))
      expect(image.getAttribute('filter')).toBe(`url(#${filter.id})`)
    })

    test('a panel tone overrides the page tone and none leaves the art unfiltered', async () => {
      const tones: Record<string, Panel['tone']> = { pn_1: 'none', pn_2: 'faded' }
      const svg = await render({
        page: {
          ...pageWithArts,
          tone: 'sepia',
          panels: pageWithArts.panels.map((p) => {
            const tone = tones[p.id]
            return tone ? { ...p, tone } : p
          }),
        },
      })
      const imageOf = (id: string) => must(svg.querySelector(`[data-panel-id="${id}"] image`))
      const sepia = must(svg.querySelector('filter[data-tone="sepia"]'))
      const faded = must(svg.querySelector('filter[data-tone="faded"]'))
      expect(imageOf('pn_1').hasAttribute('filter')).toBe(false)
      expect(imageOf('pn_2').getAttribute('filter')).toBe(`url(#${faded.id})`)
      expect(imageOf('pn_3').getAttribute('filter')).toBe(`url(#${sepia.id})`)
    })

    test('a panel tone on a page without a tone filters only that panel', async () => {
      const svg = await render({
        page: {
          ...pageWithArts,
          panels: pageWithArts.panels.map((p) => (p.id === 'pn_1' ? { ...p, tone: 'sepia' } : p)),
        },
      })
      const filter = must(svg.querySelector('filter[data-tone="sepia"]'))
      const images = [...svg.querySelectorAll('[data-panel-id] image[filter]')]
      const panelIds = images.map((i) =>
        i.closest('[data-panel-id]')?.getAttribute('data-panel-id'),
      )
      expect(panelIds).toEqual(['pn_1'])
      expect(images[0]?.getAttribute('filter')).toBe(`url(#${filter.id})`)
    })

    test('arts are drawn as <image> clipped to the panel', async () => {
      const resolveAsset = vi.fn(resolveFixture)
      const svg = await render({ page: pageWithArts, resolveAsset })
      const images = [...svg.querySelectorAll('image')]
      expect(images).toHaveLength(6)
      expect(resolveAsset).toHaveBeenCalledTimes(6)
      for (const panel of pageWithArts.panels) {
        const image = must(svg.querySelector(`[data-panel-id="${panel.id}"] image`))
        expect(image.getAttribute('href')).toBe(fixtureArtUrl(panel.id))
        expect(image.getAttribute('preserveAspectRatio')).toBe('xMidYMid slice')
        const id = must(image.getAttribute('clip-path')?.match(/^url\(#(.+)\)$/)?.[1])
        const clip = must(svg.querySelector(`clipPath[id="${id}"] polygon`))
        expect(clip.getAttribute('points')).toBe(polygonPointsOf(panel))
      }
    })

    test('a failed resolve falls back to the placeholder with an error', async () => {
      const svg = await render({
        page: pageWithArts,
        resolveAsset: (ref) =>
          ref.includes('pn_3') ? Promise.reject(new Error('gone')) : resolveFixture(ref),
      })
      expect(svg.querySelectorAll('image')).toHaveLength(5)
      const panel = must(svg.querySelector('[data-panel-id="pn_3"]'))
      expect(panel.querySelector('[data-art-error]')).not.toBeNull()
      expect(panel.textContent).toContain(m.editor_canvas_panel_image_load_failed())
    })

    test('layers.art = false hides art without resolving it', async () => {
      const resolveAsset = vi.fn(resolveFixture)
      const svg = await render({
        page: pageWithArts,
        resolveAsset,
        layers: { ...defaults.layers, art: false },
      })
      expect(svg.querySelectorAll('image')).toHaveLength(0)
      expect(resolveAsset).not.toHaveBeenCalled()
    })
  })

  describe('reference image', () => {
    const referenceUrl = 'blob:reference'
    const withReference = (reference: Page['reference']): Partial<EditorCanvasProps> => ({
      page: { ...pageWithArts, reference },
      resolveAsset: (ref) =>
        ref === 'blob:ref' ? Promise.resolve(referenceUrl) : resolveFixture(ref),
    })

    test('is drawn below every panel, fitted to the page, with opacity and visibility', async () => {
      const svg = await render(withReference({ ref: 'blob:ref', opacity: 0.3, visible: true }))
      const images = [...svg.querySelectorAll('image')]
      expect(images).toHaveLength(7)
      const first = must(images[0])
      expect(first.getAttribute('href')).toBe(referenceUrl)
      expect(first.closest('[data-layer="reference"]')).not.toBeNull()
      expect(first.getAttribute('x')).toBe('0')
      expect(first.getAttribute('y')).toBe('0')
      expect(first.getAttribute('width')).toBe(String(project.settings.pageSize.w))
      expect(first.getAttribute('height')).toBe(String(project.settings.pageSize.h))
      expect(first.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet')
      expect(first.getAttribute('opacity')).toBe('0.3')
      expect(first.getAttribute('visibility')).toBe('visible')
      const layer = must(svg.querySelector('[data-layer="reference"]'))
      const firstPanel = must(svg.querySelector('[data-panel-id]'))
      expect(
        layer.compareDocumentPosition(firstPanel) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()
    })

    test('visible = false keeps the image hidden', async () => {
      const svg = await render(withReference({ ref: 'blob:ref', opacity: 0.5, visible: false }))
      const image = must(svg.querySelector('[data-layer="reference"] image'))
      expect(image.getAttribute('visibility')).toBe('hidden')
    })

    test('layers.reference = false hides it without resolving it', async () => {
      const resolveAsset = vi.fn(resolveFixture)
      const svg = await render({
        page: { ...samplePage, reference: { ref: 'blob:ref', opacity: 0.5, visible: true } },
        resolveAsset,
        layers: { ...defaults.layers, reference: false },
      })
      expect(svg.querySelector('[data-layer="reference"]')).toBeNull()
      expect(resolveAsset).not.toHaveBeenCalled()
    })
  })

  test('panels in generating get a spinner', async () => {
    const svg = await render({ generating: new Set(['pn_2', 'pn_5']) })
    expect(svg.querySelectorAll('[data-spinner]')).toHaveLength(2)
    expect(svg.querySelector('[data-overlay-panel-id="pn_2"] [data-spinner]')).not.toBeNull()
    expect(svg.querySelector('[data-overlay-panel-id="pn_5"] [data-spinner]')).not.toBeNull()
    expect(svg.querySelector('[data-overlay-panel-id="pn_1"] [data-spinner]')).toBeNull()
  })

  test('the generate button calls onGenerate and is hidden while generating', async () => {
    const onGenerate = vi.fn()
    const svg = await render({ onGenerate, generating: new Set(['pn_1']) })
    expect(svg.querySelector('[data-overlay-panel-id="pn_1"] .ec-generate')).toBeNull()
    const button = must(svg.querySelector('[data-overlay-panel-id="pn_4"] .ec-generate'))
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onGenerate).toHaveBeenCalledWith('pn_4')
  })

  test('a page generated in one call gets one spinner over the page and no generate buttons', async () => {
    const svg = await render({
      onGenerate: vi.fn(),
      generating: new Set(['pn_1', 'pn_2']),
      generatingPage: true,
    })
    expect(svg.querySelectorAll('[data-spinner]')).toHaveLength(1)
    expect(svg.querySelector('[data-overlay-panel-id] [data-spinner]')).toBeNull()
    expect(svg.querySelector('.ec-generate')).toBeNull()
  })

  const base = fitView(project.settings.pageSize.w, project.settings.pageSize.h)

  /** base と同じ縦横比で 2px / mm になる大きさに固定する */
  function layout(svg: SVGSVGElement) {
    const width = base.w * 2
    const height = base.h * 2
    svg.getBoundingClientRect = () =>
      ({ left: 0, top: 0, x: 0, y: 0, width, height, right: width, bottom: height }) as DOMRect
  }

  /** layout 後の、正規化ページ座標に対応する画面座標 */
  const clientAt = (nx: number, ny: number) => ({
    x: (nx * project.settings.pageSize.w - base.x) * 2,
    y: (ny * project.settings.pageSize.h - base.y) * 2,
  })

  const viewBox = (svg: SVGSVGElement) => must(svg.getAttribute('viewBox')).split(' ').map(Number)

  function pointer(
    type: string,
    init: {
      id: number
      x: number
      y: number
      button?: number
      pointerType?: string
      pressure?: number
      shiftKey?: boolean
      altKey?: boolean
    },
  ) {
    // jsdom の PointerEvent の有無に依存しないよう、MouseEvent に pointer の属性を足す
    const e = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: init.button ?? 0,
      shiftKey: init.shiftKey ?? false,
      altKey: init.altKey ?? false,
      clientX: init.x,
      clientY: init.y,
    })
    Object.defineProperties(e, {
      pointerId: { value: init.id },
      pointerType: { value: init.pointerType ?? 'mouse' },
      pressure: { value: init.pressure ?? 0 },
    })
    return e
  }

  const fire = (target: EventTarget, e: Event) =>
    act(() => {
      target.dispatchEvent(e)
    })

  /** 画面座標 at でクリックする */
  function click(svg: SVGSVGElement, at: { x: number; y: number }) {
    fire(svg, pointer('pointerdown', { id: 1, ...at }))
    fire(svg, pointer('pointerup', { id: 1, ...at }))
  }

  const key = (svg: SVGSVGElement, init: KeyboardEventInit) => {
    const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    fire(svg, e)
    return e
  }

  describe('selection', () => {
    test('clicking a panel, a bubble and the background selects each', async () => {
      const onSelect = vi.fn()
      const svg = await render({ onSelect })
      layout(svg)
      click(svg, clientAt(0.75, 0.4))
      expect(onSelect).toHaveBeenLastCalledWith({ kind: 'panel', id: 'pn_2' })
      click(svg, clientAt(0.85 * 0.48, 0.275 + 0.25 * 0.23))
      expect(onSelect).toHaveBeenLastCalledWith({ kind: 'bubble', id: 'bb_3' })
      // 何も選んでいないときに背景を押しても、選択は変わらないので知らせない
      click(svg, { x: -10, y: -10 })
      expect(onSelect).toHaveBeenCalledTimes(2)
    })

    test('clicking the background with a selection selects nothing', async () => {
      const onSelect = vi.fn()
      const svg = await render({ onSelect, selection: { kind: 'bubble', id: 'bb_3' } })
      layout(svg)
      click(svg, { x: -10, y: -10 })
      expect(onSelect).toHaveBeenCalledWith(null)
    })

    test('a drag and a Space pan do not select', async () => {
      const onSelect = vi.fn()
      const svg = await render({ onSelect })
      layout(svg)
      const from = clientAt(0.75, 0.4)
      fire(svg, pointer('pointerdown', { id: 1, ...from }))
      fire(svg, pointer('pointermove', { id: 1, x: from.x + 30, y: from.y }))
      fire(svg, pointer('pointerup', { id: 1, x: from.x + 30, y: from.y }))
      fire(svg, pointer('pointerover', { id: 1, ...from }))
      fire(window, new KeyboardEvent('keydown', { code: 'Space', key: ' ', cancelable: true }))
      click(svg, from)
      fire(window, new KeyboardEvent('keyup', { code: 'Space', key: ' ' }))
      expect(onSelect).not.toHaveBeenCalled()
    })

    test('hovering highlights the element under the cursor, but not the selected one', async () => {
      const svg = await render({ selection: { kind: 'panel', id: 'pn_2' } })
      layout(svg)
      const highlighted = () =>
        svg.querySelector('[data-layer="highlight"]')?.getAttribute('data-hovered-id') ?? null
      fire(svg, pointer('pointermove', { id: 1, ...clientAt(0.5, 0.1) }))
      expect(highlighted()).toBe('pn_1')
      fire(svg, pointer('pointermove', { id: 1, ...clientAt(0.75, 0.4) }))
      expect(highlighted()).toBeNull()
      fire(svg, pointer('pointermove', { id: 1, ...clientAt(0.92, 0.22 * 0.26) }))
      expect(highlighted()).toBe('bb_1')
      expect(svg.querySelector('[data-layer="highlight"] path')).not.toBeNull()
      // React の onPointerLeave は pointerout で判定する
      fire(svg, pointer('pointerout', { id: 1, x: -10, y: -10 }))
      expect(highlighted()).toBeNull()
    })
  })

  describe('editing the selection from the keyboard', () => {
    test('Delete emits a remove patch rooted at the page and clears the selection', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ onChange, onSelect, selection: { kind: 'panel', id: 'pn_6' } })
      const e = key(svg, { key: 'Delete' })
      expect(e.defaultPrevented).toBe(true)
      expect(onChange).toHaveBeenCalledWith([{ op: 'remove', path: '/panels/5' }])
      expect(onSelect).toHaveBeenCalledWith(null)
    })

    test('Backspace removes a bubble inside its panel', async () => {
      const onChange = vi.fn()
      const svg = await render({ onChange, selection: { kind: 'bubble', id: 'bb_6' } })
      key(svg, { key: 'Backspace' })
      expect(onChange).toHaveBeenCalledWith([
        { op: 'remove', path: '/panels/5/vectors/0/sourceFocusId' },
        { op: 'remove', path: '/panels/5/bubbles/0' },
      ])
    })

    test('arrow keys move by 0.01, Shift by 0.1, and stay inside the page', async () => {
      const onChange = vi.fn()
      const svg = await render({ onChange, selection: { kind: 'panel', id: 'pn_2' } })
      key(svg, { key: 'ArrowDown' })
      expect(onChange).toHaveBeenLastCalledWith([
        { op: 'replace', path: '/panels/1/rect/y', value: 0.285 },
      ])
      key(svg, { key: 'ArrowLeft', shiftKey: true })
      expect(onChange).toHaveBeenLastCalledWith([
        { op: 'replace', path: '/panels/1/rect/x', value: 0.4 },
      ])
      key(svg, { key: 'ArrowRight' })
      expect(onChange).toHaveBeenCalledTimes(2)
    })

    test('a bubble moves with its tail', async () => {
      const onChange = vi.fn()
      const svg = await render({ onChange, selection: { kind: 'bubble', id: 'bb_3' } })
      key(svg, { key: 'ArrowUp' })
      expect(onChange).toHaveBeenCalledWith([
        { op: 'replace', path: '/panels/2/bubbles/0/pos/y', value: 0.24 },
        { op: 'replace', path: '/panels/2/bubbles/0/tails/0/y', value: 0.37 },
      ])
    })

    test('Escape clears the selection; keys from inner controls and without a selection do nothing', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ onChange, onSelect, onGenerate: () => {} })
      key(svg, { key: 'Delete' })
      key(svg, { key: 'ArrowRight' })
      expect(onChange).not.toHaveBeenCalled()
      const button = must(svg.querySelector('.ec-generate'))
      act(() => {
        button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }))
      })
      expect(onChange).not.toHaveBeenCalled()
      key(svg, { key: 'Escape' })
      expect(onSelect).not.toHaveBeenCalled()
    })

    test('Escape with a selection selects nothing', async () => {
      const onSelect = vi.fn()
      const svg = await render({ onSelect, selection: { kind: 'bubble', id: 'bb_1' } })
      key(svg, { key: 'Escape' })
      expect(onSelect).toHaveBeenCalledWith(null)
    })
  })

  /** 画面座標 from から to へドラッグする。途中の 1 点も通る */
  function drag(
    svg: SVGSVGElement,
    from: { x: number; y: number },
    to: { x: number; y: number },
    opts: { release?: boolean } = {},
  ) {
    fire(svg, pointer('pointerdown', { id: 1, ...from }))
    fire(svg, pointer('pointermove', { id: 1, x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }))
    fire(svg, pointer('pointermove', { id: 1, ...to }))
    if (opts.release ?? true) fire(svg, pointer('pointerup', { id: 1, ...to }))
  }

  const polygonPointsOf = (panel: Panel) => {
    const { w, h } = project.settings.pageSize
    return panelOutline(panel)
      .map((p) => `${p.x * w},${p.y * h}`)
      .join(' ')
  }

  const patchOf = (onChange: ReturnType<typeof vi.fn>) => onChange.mock.calls[0]?.[0] as Patch

  describe('panel tool', () => {
    test('a drag creates one snapped panel on pointerup and selects it', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ tool: 'panel', onChange, onSelect })
      layout(svg)
      const to = clientAt(0.495, 0.497)
      drag(svg, clientAt(0.2, 0.3), to, { release: false })
      expect(svg.querySelector('[data-draft="new"]')).not.toBeNull()
      expect(onChange).not.toHaveBeenCalled()
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(onChange).toHaveBeenCalledTimes(1)
      const patch = patchOf(onChange)
      // 右端は pn_2 の左端 0.5、下端は pn_2 / pn_3 の下端 0.505 へ吸い付く
      expect(patch).toEqual([
        {
          op: 'add',
          path: '/panels/6',
          value: expect.objectContaining({ order: 7, rect: { x: 0.2, y: 0.3, w: 0.3, h: 0.205 } }),
        },
      ])
      expect(onSelect).toHaveBeenCalledWith({
        kind: 'panel',
        id: (patch[0] as { value: Panel }).value.id,
      })
      expect(svg.querySelector('[data-draft]')).toBeNull()
    })

    test('a click still selects, and the select tool does not create panels', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ tool: 'panel', onChange, onSelect })
      layout(svg)
      click(svg, clientAt(0.75, 0.4))
      expect(onSelect).toHaveBeenCalledWith({ kind: 'panel', id: 'pn_2' })
      expect(onChange).not.toHaveBeenCalled()

      const select = await render({ tool: 'select', onChange })
      layout(select)
      drag(select, clientAt(0.2, 0.3), clientAt(0.4, 0.45))
      expect(onChange).not.toHaveBeenCalled()
    })

    test('a handle drag resizes with one patch and snaps to the neighbour', async () => {
      const onChange = vi.fn()
      const svg = await render({
        tool: 'panel',
        onChange,
        selection: { kind: 'panel', id: 'pn_2' },
      })
      layout(svg)
      expect(svg.querySelectorAll('[data-handle]')).toHaveLength(8)
      // pn_2 の左辺の中点から、pn_3 の右端 0.48 の 0.005 手前まで
      drag(svg, clientAt(0.5, 0.39), clientAt(0.485, 0.39), { release: false })
      expect(svg.querySelector('[data-draft="pn_2"]')).not.toBeNull()
      expect(onChange).not.toHaveBeenCalled()
      fire(svg, pointer('pointerup', { id: 1, ...clientAt(0.485, 0.39) }))
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(patchOf(onChange)).toEqual([
        {
          op: 'replace',
          path: '/panels/1',
          value: expect.objectContaining({
            id: 'pn_2',
            rect: { x: 0.48, y: 0.275, w: 0.52, h: 0.23 },
          }),
        },
      ])
    })

    test('a handle drag near the inner frame fits it, unless Alt is held after grabbing', async () => {
      const onChange = vi.fn()
      const svg = await render({
        tool: 'panel',
        onChange,
        selection: { kind: 'panel', id: 'pn_3' },
      })
      layout(svg)
      // pn_3 の右辺の中点から、内枠の右端 0.912 の 1.3mm（2.6px）手前まで
      drag(svg, clientAt(0.48, 0.39), clientAt(0.905, 0.39))
      expect(patchOf(onChange)).toEqual([
        {
          op: 'replace',
          path: '/panels/2',
          value: expect.objectContaining({
            id: 'pn_3',
            rect: { x: 0, y: 0.275, w: 0.912, h: 0.23 },
          }),
        },
      ])

      // 押す時の Alt は線での分割になるので、引き始めてから押す
      onChange.mockClear()
      fire(svg, pointer('pointerdown', { id: 1, ...clientAt(0.48, 0.39) }))
      fire(svg, pointer('pointermove', { id: 1, ...clientAt(0.905, 0.39), altKey: true }))
      fire(svg, pointer('pointerup', { id: 1, ...clientAt(0.905, 0.39), altKey: true }))
      expect(patchOf(onChange)).toEqual([
        {
          op: 'replace',
          path: '/panels/2',
          value: expect.objectContaining({
            id: 'pn_3',
            rect: { x: 0, y: 0.275, w: 0.905, h: 0.23 },
          }),
        },
      ])
    })

    test('the split button splits with one patch and renumbers orders rtl', async () => {
      const onChange = vi.fn()
      const svg = await render({
        tool: 'panel',
        onChange,
        selection: { kind: 'panel', id: 'pn_2' },
      })
      const button = must(svg.querySelector('[data-split="vertical"]'))
      act(() => {
        button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(patchOf(onChange)).toEqual([
        {
          op: 'replace',
          path: '/panels/1',
          value: expect.objectContaining({
            id: 'pn_2',
            order: 2,
            rect: { x: 0.76, y: 0.275, w: 0.24, h: 0.23 },
          }),
        },
        {
          op: 'add',
          path: '/panels/2',
          value: expect.objectContaining({
            order: 3,
            rect: { x: 0.5, y: 0.275, w: 0.24, h: 0.23 },
          }),
        },
        { op: 'replace', path: '/panels/3/order', value: 4 },
        { op: 'replace', path: '/panels/4/order', value: 5 },
        { op: 'replace', path: '/panels/5/order', value: 6 },
        { op: 'replace', path: '/panels/6/order', value: 7 },
      ])
    })

    test('"線で分割" then a drag cuts the selected panel along the line', async () => {
      const onChange = vi.fn()
      const svg = await render({
        tool: 'panel',
        onChange,
        selection: { kind: 'panel', id: 'pn_1' },
      })
      layout(svg)
      const button = must(svg.querySelector('[data-cut]'))
      act(() => {
        button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      expect(button.getAttribute('aria-pressed')).toBe('true')
      drag(svg, clientAt(0.6, 0.05), clientAt(0.4, 0.2), { release: false })
      expect(svg.querySelector('[data-draft-cut="pn_1"]')).not.toBeNull()
      fire(svg, pointer('pointerup', { id: 1, ...clientAt(0.4, 0.2) }))
      expect(onChange).toHaveBeenCalledTimes(1)
      const [kept, added] = patchOf(onChange) as { value: Panel }[]
      expect(kept?.value.id).toBe('pn_1')
      expect(kept?.value.shape).toHaveLength(4)
      expect(added?.value.shape).toHaveLength(4)
      // 1 回割ったらモードを抜ける
      expect(must(svg.querySelector('[data-cut]')).getAttribute('aria-pressed')).toBe('false')
    })

    test('Alt + drag cuts without the button, and Escape cancels the cut mode', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({
        tool: 'panel',
        onChange,
        onSelect,
        selection: { kind: 'panel', id: 'pn_1' },
      })
      layout(svg)
      fire(svg, pointer('pointerdown', { id: 1, ...clientAt(0.6, 0.05), altKey: true }))
      fire(svg, pointer('pointermove', { id: 1, ...clientAt(0.4, 0.2) }))
      fire(svg, pointer('pointerup', { id: 1, ...clientAt(0.4, 0.2) }))
      expect(onChange).toHaveBeenCalledTimes(1)

      act(() => {
        must(svg.querySelector('[data-cut]')).dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        )
      })
      key(svg, { key: 'Escape' })
      expect(onSelect).not.toHaveBeenCalled()
      expect(must(svg.querySelector('[data-cut]')).getAttribute('aria-pressed')).toBe('false')
    })

    test('Shift while drawing the cut locks a slightly slanted line to vertical', async () => {
      const onChange = vi.fn()
      const svg = await render({
        tool: 'panel',
        onChange,
        selection: { kind: 'panel', id: 'pn_1' },
      })
      layout(svg)
      // 縦から 5 度ほど傾いた線。snapCut では縦にそろわない
      const to = clientAt(0.53, 0.24)
      fire(svg, pointer('pointerdown', { id: 1, ...clientAt(0.5, 0.02), altKey: true }))
      fire(svg, pointer('pointermove', { id: 1, ...to, shiftKey: true }))
      fire(svg, pointer('pointerup', { id: 1, ...to, shiftKey: true }))
      expect(onChange).toHaveBeenCalledTimes(1)
      const [kept, added] = patchOf(onChange) as { value: Panel }[]
      expect(kept?.value.shape).toBeUndefined()
      expect(added?.value.shape).toBeUndefined()
    })

    test('a shaped panel shows vertex handles, and a vertex drag reshapes it', async () => {
      const onChange = vi.fn()
      const shaped: Page = {
        ...samplePage,
        panels: samplePage.panels.map((p) =>
          p.id === 'pn_1'
            ? {
                ...p,
                shape: [
                  { x: 0, y: 0 },
                  { x: 1, y: 0 },
                  { x: 1, y: 1 },
                  { x: 0.2, y: 1 },
                ],
              }
            : p,
        ),
      }
      const svg = await render({
        page: shaped,
        tool: 'panel',
        onChange,
        selection: { kind: 'panel', id: 'pn_1' },
      })
      layout(svg)
      expect(svg.querySelectorAll('[data-vertex]')).toHaveLength(4)
      expect(
        must(svg.querySelector('[data-panel-id="pn_1"] > polygon')).getAttribute('points'),
      ).toBe(polygonPointsOf(shaped.panels[0] as Panel))
      drag(svg, clientAt(0.2, 0.26), clientAt(0.3, 0.26))
      expect(patchOf(onChange)).toEqual([
        {
          op: 'replace',
          path: '/panels/0',
          value: expect.objectContaining({
            id: 'pn_1',
            shape: [
              { x: 0, y: 0 },
              { x: 1, y: 0 },
              { x: 1, y: 1 },
              { x: 0.3, y: 1 },
            ],
          }),
        },
      ])
    })

    test('Alt + corner drag moves one vertex of a rectangle', async () => {
      const onChange = vi.fn()
      const svg = await render({
        tool: 'panel',
        onChange,
        selection: { kind: 'panel', id: 'pn_1' },
      })
      layout(svg)
      fire(svg, pointer('pointerdown', { id: 1, ...clientAt(0, 0.26), altKey: true }))
      fire(svg, pointer('pointermove', { id: 1, ...clientAt(0.2, 0.26) }))
      fire(svg, pointer('pointerup', { id: 1, ...clientAt(0.2, 0.26) }))
      expect(patchOf(onChange)).toEqual([
        {
          op: 'replace',
          path: '/panels/0',
          value: expect.objectContaining({ shape: expect.arrayContaining([{ x: 0.2, y: 1 }]) }),
        },
      ])
    })

    test('Shift + click on another panel merges with one patch', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({
        tool: 'panel',
        onChange,
        onSelect,
        selection: { kind: 'panel', id: 'pn_5' },
      })
      layout(svg)
      const at = clientAt(0.2, 0.95)
      fire(svg, pointer('pointerdown', { id: 1, ...at, shiftKey: true }))
      fire(svg, pointer('pointerup', { id: 1, ...at, shiftKey: true }))
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(patchOf(onChange)).toEqual([
        {
          op: 'replace',
          path: '/panels/4',
          value: expect.objectContaining({
            id: 'pn_5',
            order: 5,
            rect: { x: 0, y: 0.835, w: 1, h: 0.165 },
          }),
        },
        { op: 'remove', path: '/panels/5' },
      ])
      expect(onSelect).not.toHaveBeenCalled()
    })

    test('"結合" then a click on another panel merges, and the mode ends', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({
        tool: 'panel',
        onChange,
        onSelect,
        selection: { kind: 'panel', id: 'pn_5' },
      })
      layout(svg)
      const button = must(svg.querySelector('[data-merge]'))
      act(() => {
        button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
      expect(button.getAttribute('aria-pressed')).toBe('true')
      const at = clientAt(0.2, 0.95)
      fire(svg, pointer('pointerdown', { id: 1, ...at }))
      fire(svg, pointer('pointerup', { id: 1, ...at }))
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(patchOf(onChange)).toEqual([
        {
          op: 'replace',
          path: '/panels/4',
          value: expect.objectContaining({ id: 'pn_5', rect: { x: 0, y: 0.835, w: 1, h: 0.165 } }),
        },
        { op: 'remove', path: '/panels/5' },
      ])
      expect(onSelect).not.toHaveBeenCalled()
      expect(must(svg.querySelector('[data-merge]')).getAttribute('aria-pressed')).toBe('false')
    })

    test('"結合" stays on after a refused merge, and Escape cancels it', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({
        tool: 'panel',
        onChange,
        onSelect,
        selection: { kind: 'panel', id: 'pn_2' },
      })
      layout(svg)
      act(() => {
        must(svg.querySelector('[data-merge]')).dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        )
      })
      const at = clientAt(0.2, 0.95)
      fire(svg, pointer('pointerdown', { id: 1, ...at }))
      fire(svg, pointer('pointerup', { id: 1, ...at }))
      expect(onChange).not.toHaveBeenCalled()
      expect(must(svg.querySelector('[data-merge]')).getAttribute('aria-pressed')).toBe('true')
      key(svg, { key: 'Escape' })
      expect(onSelect).not.toHaveBeenCalled()
      expect(must(svg.querySelector('[data-merge]')).getAttribute('aria-pressed')).toBe('false')
    })

    test('a merge that would cover another panel emits nothing', async () => {
      const onChange = vi.fn()
      const svg = await render({
        tool: 'panel',
        onChange,
        selection: { kind: 'panel', id: 'pn_2' },
      })
      layout(svg)
      const at = clientAt(0.2, 0.95)
      fire(svg, pointer('pointerdown', { id: 1, ...at, shiftKey: true }))
      fire(svg, pointer('pointerup', { id: 1, ...at, shiftKey: true }))
      expect(onChange).not.toHaveBeenCalled()
    })

    test('Escape cancels a drag without a patch or a deselect', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({
        tool: 'panel',
        onChange,
        onSelect,
        selection: { kind: 'panel', id: 'pn_2' },
      })
      layout(svg)
      const to = clientAt(0.4, 0.45)
      drag(svg, clientAt(0.1, 0.1), to, { release: false })
      expect(svg.querySelector('[data-draft="new"]')).not.toBeNull()
      key(svg, { key: 'Escape' })
      expect(svg.querySelector('[data-draft]')).toBeNull()
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(onChange).not.toHaveBeenCalled()
      expect(onSelect).not.toHaveBeenCalled()
    })
  })

  describe('zoom and pan', () => {
    test('starts fitted to the page', async () => {
      const svg = await render()
      expect(viewBox(svg)).toEqual([base.x, base.y, base.w, base.h])
      expect(svg.getAttribute('data-zoom')).toBe('1.000')
    })

    test('reports the zoom and takes zoom and fit from outside', async () => {
      const onViewportChange = vi.fn<(v: CanvasViewport) => void>()
      const svg = await render({ onViewportChange })
      layout(svg)
      const latest = () => onViewportChange.mock.calls.at(-1)?.[0]
      expect(latest()?.zoom).toBe(1)
      act(() => latest()?.zoomBy(2))
      expect(svg.getAttribute('data-zoom')).toBe('2.000')
      expect(latest()?.zoom).toBeCloseTo(2)
      // 中心を軸にするので、viewBox の中心は動かない
      const [x, y, w, h] = viewBox(svg) as [number, number, number, number]
      expect(x + w / 2).toBeCloseTo(base.x + base.w / 2)
      expect(y + h / 2).toBeCloseTo(base.y + base.h / 2)
      act(() => latest()?.fit())
      expect(svg.getAttribute('data-zoom')).toBe('1.000')
      expect(latest()?.zoom).toBe(1)
    })

    test('wheel zooms around the cursor', async () => {
      const svg = await render()
      layout(svg)
      const e = new WheelEvent('wheel', {
        deltaY: -200,
        clientX: 100,
        clientY: 100,
        bubbles: true,
        cancelable: true,
      })
      fire(svg, e)
      expect(e.defaultPrevented).toBe(true)
      expect(Number(svg.getAttribute('data-zoom'))).toBeGreaterThan(1)
      const [x, y, w] = viewBox(svg) as [number, number, number]
      // カーソル下の点（ページ座標）が動かない
      expect(x + (100 / (base.w * 2)) * w).toBeCloseTo(base.x + 50)
      expect(y + (100 / (base.w * 2)) * w).toBeCloseTo(base.y + 50)
    })

    test('Space drag pans; a plain drag does not', async () => {
      const svg = await render()
      layout(svg)
      fire(svg, pointer('pointerdown', { id: 1, x: 100, y: 100 }))
      fire(svg, pointer('pointermove', { id: 1, x: 140, y: 120 }))
      fire(svg, pointer('pointerup', { id: 1, x: 140, y: 120 }))
      expect(viewBox(svg)).toEqual([base.x, base.y, base.w, base.h])

      fire(svg, pointer('pointerover', { id: 1, x: 100, y: 100 }))
      const space = new KeyboardEvent('keydown', { code: 'Space', key: ' ', cancelable: true })
      fire(window, space)
      expect(space.defaultPrevented).toBe(true)
      fire(svg, pointer('pointerdown', { id: 1, x: 100, y: 100 }))
      fire(svg, pointer('pointermove', { id: 1, x: 140, y: 120 }))
      fire(svg, pointer('pointerup', { id: 1, x: 140, y: 120 }))
      fire(window, new KeyboardEvent('keyup', { code: 'Space', key: ' ' }))
      const [x, y, w, h] = viewBox(svg) as [number, number, number, number]
      expect(x).toBeCloseTo(base.x - 20)
      expect(y).toBeCloseTo(base.y - 10)
      expect([w, h]).toEqual([base.w, base.h])
    })

    test('a drag from where nothing is pans, except with the panel tool', async () => {
      const onSelect = vi.fn()
      const svg = await render({ onSelect, selection: { kind: 'panel', id: 'pn_2' } })
      layout(svg)
      // pn_2 と pn_3 の隙間と、作業台。clientAt は全体表示での位置なので隙間を先に引く
      for (const from of [clientAt(0.49, 0.4), { x: 4, y: 4 }]) {
        const [x0, y0] = viewBox(svg) as [number, number]
        drag(svg, from, { x: from.x + 40, y: from.y + 20 })
        const [x, y] = viewBox(svg) as [number, number]
        expect(x).toBeCloseTo(x0 - 20)
        expect(y).toBeCloseTo(y0 - 10)
      }
      expect(onSelect).not.toHaveBeenCalled()

      const onChange = vi.fn()
      const panelTool = await render({ tool: 'panel', onChange })
      layout(panelTool)
      drag(panelTool, clientAt(0.49, 0.4), clientAt(0.6, 0.45))
      expect(viewBox(panelTool)).toEqual([base.x, base.y, base.w, base.h])
    })

    test('right-clicking asks for the menu of what was pressed, which can fit the page back', async () => {
      const onContextMenu = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({
        onContextMenu,
        onSelect,
        selection: { kind: 'panel', id: 'pn_2' },
      })
      layout(svg)
      const menuAt = (at: { x: number; y: number }) => {
        const e = pointer('contextmenu', { id: 1, button: 2, ...at })
        fire(svg, e)
        return e
      }
      // 作業台と、pn_2 と pn_3 の隙間
      expect(menuAt({ x: 4, y: 4 }).defaultPrevented).toBe(true)
      expect(menuAt(clientAt(0.49, 0.4)).defaultPrevented).toBe(true)
      expect(onContextMenu).toHaveBeenLastCalledWith(
        expect.objectContaining({ ...clientAt(0.49, 0.4), target: null }),
      )
      expect(onSelect).not.toHaveBeenCalled()
      // 選んでいるコマはそのまま
      expect(menuAt(clientAt(0.75, 0.4)).defaultPrevented).toBe(true)
      expect(onContextMenu).toHaveBeenLastCalledWith(
        expect.objectContaining({ target: { kind: 'panel', id: 'pn_2' } }),
      )
      expect(onSelect).not.toHaveBeenCalled()
      expect(onContextMenu).toHaveBeenCalledTimes(3)

      drag(svg, { x: 4, y: 4 }, { x: 44, y: 24 })
      expect(viewBox(svg)).not.toEqual([base.x, base.y, base.w, base.h])
      act(() => onContextMenu.mock.calls[0]?.[0].fit())
      expect(viewBox(svg)).toEqual([base.x, base.y, base.w, base.h])
    })

    test('right-clicking an element that is not selected selects it first', async () => {
      const onContextMenu = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ onContextMenu, onSelect })
      layout(svg)
      fire(svg, pointer('contextmenu', { id: 1, button: 2, ...clientAt(0.75, 0.4) }))
      expect(onSelect).toHaveBeenCalledWith({ kind: 'panel', id: 'pn_2' })
      expect(onContextMenu).toHaveBeenCalledWith(
        expect.objectContaining({ target: { kind: 'panel', id: 'pn_2' } }),
      )
    })

    test('without onContextMenu the browser menu stays', async () => {
      const svg = await render()
      layout(svg)
      const e = pointer('contextmenu', { id: 1, button: 2, ...clientAt(0.75, 0.4) })
      fire(svg, e)
      expect(e.defaultPrevented).toBe(false)
    })

    describe('long press', () => {
      const touch = { pointerType: 'touch' }
      afterEach(() => {
        vi.useRealTimers()
      })

      test('holding a finger still asks for the menu of what was pressed', async () => {
        const onContextMenu = vi.fn()
        const onSelect = vi.fn()
        const svg = await render({ onContextMenu, onSelect })
        layout(svg)
        vi.useFakeTimers()
        const at = clientAt(0.75, 0.4)
        fire(svg, pointer('pointerdown', { id: 1, ...at, ...touch }))
        act(() => vi.advanceTimersByTime(LONG_PRESS_MS - 1))
        expect(onContextMenu).not.toHaveBeenCalled()
        act(() => vi.advanceTimersByTime(1))
        expect(onSelect).toHaveBeenCalledWith({ kind: 'panel', id: 'pn_2' })
        expect(onContextMenu).toHaveBeenCalledWith(
          expect.objectContaining({ ...at, target: { kind: 'panel', id: 'pn_2' } }),
        )
      })

      test('moving the finger after the menu opened neither drags the element nor pans', async () => {
        const onChange = vi.fn()
        const svg = await render({
          onContextMenu: vi.fn(),
          onChange,
          selection: { kind: 'panel', id: 'pn_2' },
        })
        layout(svg)
        vi.useFakeTimers()
        fire(svg, pointer('pointerdown', { id: 1, ...clientAt(0.75, 0.4), ...touch }))
        act(() => vi.advanceTimersByTime(LONG_PRESS_MS))
        const to = clientAt(0.75, 0.6)
        fire(svg, pointer('pointermove', { id: 1, ...to, ...touch }))
        fire(svg, pointer('pointerup', { id: 1, ...to, ...touch }))
        expect(onChange).not.toHaveBeenCalled()
        expect(viewBox(svg)).toEqual([base.x, base.y, base.w, base.h])
      })

      test('moving, lifting or a second finger before the time cancels it', async () => {
        const onContextMenu = vi.fn()
        const svg = await render({ onContextMenu })
        layout(svg)
        vi.useFakeTimers()
        fire(svg, pointer('pointerdown', { id: 1, x: 4, y: 4, ...touch }))
        fire(svg, pointer('pointermove', { id: 1, x: 24, y: 4, ...touch }))
        act(() => vi.advanceTimersByTime(LONG_PRESS_MS))
        fire(svg, pointer('pointerup', { id: 1, x: 24, y: 4, ...touch }))
        expect(viewBox(svg)[0]).toBeCloseTo(base.x - 10)

        fire(svg, pointer('pointerdown', { id: 2, x: 4, y: 4, ...touch }))
        fire(svg, pointer('pointerup', { id: 2, x: 4, y: 4, ...touch }))
        act(() => vi.advanceTimersByTime(LONG_PRESS_MS))

        fire(svg, pointer('pointerdown', { id: 3, x: 100, y: 200, ...touch }))
        fire(svg, pointer('pointerdown', { id: 4, x: 200, y: 200, ...touch }))
        act(() => vi.advanceTimersByTime(LONG_PRESS_MS))
        expect(onContextMenu).not.toHaveBeenCalled()
      })

      test('the contextmenu Android sends on a long press opens the menu once', async () => {
        const onContextMenu = vi.fn()
        const svg = await render({ onContextMenu })
        layout(svg)
        vi.useFakeTimers()
        const at = clientAt(0.75, 0.4)
        fire(svg, pointer('pointerdown', { id: 1, ...at, ...touch }))
        const e = pointer('contextmenu', { id: 1, ...at })
        fire(svg, e)
        expect(e.defaultPrevented).toBe(true)
        act(() => vi.advanceTimersByTime(LONG_PRESS_MS))
        expect(onContextMenu).toHaveBeenCalledTimes(1)
      })

      test('a mouse held still does not open it', async () => {
        const onContextMenu = vi.fn()
        const svg = await render({ onContextMenu })
        layout(svg)
        vi.useFakeTimers()
        fire(svg, pointer('pointerdown', { id: 1, ...clientAt(0.75, 0.4) }))
        act(() => vi.advanceTimersByTime(LONG_PRESS_MS))
        expect(onContextMenu).not.toHaveBeenCalled()
      })
    })

    test('one finger from where nothing is pans, and a second finger turns it into a pinch', async () => {
      const svg = await render()
      layout(svg)
      const touch = { pointerType: 'touch' }
      fire(svg, pointer('pointerdown', { id: 1, x: 4, y: 4, ...touch }))
      fire(svg, pointer('pointermove', { id: 1, x: 24, y: 4, ...touch }))
      expect(viewBox(svg)[0]).toBeCloseTo(base.x - 10)
      fire(svg, pointer('pointerdown', { id: 2, x: 124, y: 4, ...touch }))
      fire(svg, pointer('pointermove', { id: 2, x: 224, y: 4, ...touch }))
      expect(svg.getAttribute('data-zoom')).toBe('2.000')
    })

    test('Space is left alone while typing in a text field', async () => {
      const svg = await render()
      fire(svg, pointer('pointerover', { id: 1, x: 100, y: 100 }))
      const input = document.createElement('input')
      document.body.append(input)
      const space = new KeyboardEvent('keydown', {
        code: 'Space',
        key: ' ',
        bubbles: true,
        cancelable: true,
      })
      fire(input, space)
      expect(space.defaultPrevented).toBe(false)
    })

    test('two-finger pinch zooms and pans', async () => {
      const svg = await render()
      layout(svg)
      const touch = { pointerType: 'touch' }
      fire(svg, pointer('pointerdown', { id: 1, x: 100, y: 200, ...touch }))
      fire(svg, pointer('pointerdown', { id: 2, x: 200, y: 200, ...touch }))
      fire(svg, pointer('pointermove', { id: 2, x: 300, y: 200, ...touch }))
      expect(svg.getAttribute('data-zoom')).toBe('2.000')
      fire(svg, pointer('pointerup', { id: 2, x: 300, y: 200, ...touch }))
      fire(svg, pointer('pointermove', { id: 1, x: 0, y: 0, ...touch }))
      expect(svg.getAttribute('data-zoom')).toBe('2.000')
    })
  })

  describe('turn', () => {
    test('draws nothing without a turn', async () => {
      const svg = await render({ turn: { before: false, after: false } })
      expect(svg.querySelector('[data-layer="turn"]')).toBeNull()
    })

    test('marks the last panel before a turn and the first panel after one', async () => {
      const svg = await render({ turn: { before: true, after: true } })
      const layer = must(svg.querySelector('[data-layer="turn"]'))
      expect(layer.querySelector('[data-turn="before"]')?.getAttribute('data-turn-panel-id')).toBe(
        'pn_6',
      )
      expect(layer.querySelector('[data-turn="after"]')?.getAttribute('data-turn-panel-id')).toBe(
        'pn_1',
      )
    })

    test('rtl puts the turn mark on the left corner, ltr on the right', async () => {
      const turn = { before: true, after: false }
      const { w, h } = project.settings.pageSize
      const box = panelBox(must(samplePage.panels.find((p) => p.id === 'pn_6')), w, h)
      const cornerX = async (direction: 'rtl' | 'ltr') => {
        const svg = await render({ turn, settings: { ...project.settings, direction } })
        const mark = must(svg.querySelector('[data-turn="before"] polygon'))
        return Number(must(mark.getAttribute('points')).split(/[ ,]/)[0])
      }
      expect(await cornerX('rtl')).toBeCloseTo(box.x)
      expect(await cornerX('ltr')).toBeCloseTo(box.x + box.w)
    })
  })

  describe('ghostPage', () => {
    const ghostPage: Page = {
      ...samplePage,
      panels: samplePage.panels.map((panel, i) => {
        if (i === 3) {
          return {
            ...panel,
            focusPoints: panel.focusPoints.map((f, j) =>
              j === 1 ? { ...f, pos: { x: 0.82, y: 0.72 } } : f,
            ),
          }
        }
        if (i === 4) {
          return {
            ...panel,
            vectors: [
              ...panel.vectors,
              {
                id: 'vc_ghost',
                kind: 'speed',
                from: { x: 0.9, y: 0.35 },
                to: { x: 0.68, y: 0.47 },
                strength: 'weak',
              },
            ],
          }
        }
        if (i === 5) {
          return {
            ...panel,
            bubbles: panel.bubbles.map((b) => ({ ...b, pos: { x: 0.8, y: 0.3 } })),
          }
        }
        return panel
      }),
    }

    test('draws nothing without ghostPage', async () => {
      const svg = await render()
      expect(svg.querySelector('[data-layer="ghost"]')).toBeNull()
    })

    test('draws the moved focus and bubble at both positions and the added vector', async () => {
      const svg = await render({ ghostPage })
      const layer = must(svg.querySelector('[data-layer="ghost"]'))
      const focus = must(layer.querySelector('[data-ghost-focus-id="fp_4_e"]'))
      expect(focus.querySelector('[data-ghost="before"]')).not.toBeNull()
      expect(focus.querySelector('[data-ghost="after"]')).not.toBeNull()
      const bubble = must(layer.querySelector('[data-ghost-bubble-id="bb_6"]'))
      expect(bubble.querySelectorAll('path[data-ghost]')).toHaveLength(2)
      expect(layer.querySelector('[data-ghost-vector-id="vc_ghost"]')).not.toBeNull()
      expect(layer.querySelectorAll('[data-ghost-focus-id]')).toHaveLength(1)
      expect(layer.querySelectorAll('[data-ghost-bubble-id]')).toHaveLength(1)
    })

    test('draws nothing for an unchanged page', async () => {
      const svg = await render({ ghostPage: samplePage })
      expect(svg.querySelector('[data-ghost]')).toBeNull()
    })
  })

  /** コマ panelId のコマ内座標に対応する、layout 後の画面座標 */
  const inPanel = (panelId: string, x: number, y: number) => {
    const { rect } = must(samplePage.panels.find((p) => p.id === panelId))
    return clientAt(rect.x + x * rect.w, rect.y + y * rect.h)
  }

  describe('hints layer', () => {
    test('draws every focus and vector with its kind, strength and label', async () => {
      const svg = await render()
      const layer = must(svg.querySelector('[data-layer="hints"]'))
      expect(layer.querySelectorAll('[data-focus-id]')).toHaveLength(9)
      expect(layer.querySelectorAll('[data-vector-id]')).toHaveLength(13)
      const focus = must(layer.querySelector('[data-focus-id="fp_4_mask"]'))
      expect(focus.getAttribute('data-kind')).toBe('face')
      // weight 0.7 の焦点は半径 7mm
      expect(must(focus.querySelector('circle')).getAttribute('r')).toBe('7')
      expect(focus.textContent).toBe('beast porcelain mask')
      const strong = must(layer.querySelector('[data-vector-id="vc_4_a"]'))
      const weak = must(layer.querySelector('[data-vector-id="vc_4_b"]'))
      expect(strong.getAttribute('data-strength')).toBe('strong')
      expect(must(strong.querySelector('line')).getAttribute('stroke-width')).toBe('2')
      expect(must(weak.querySelector('line')).getAttribute('stroke-width')).toBe('1')
    })

    test('marks the selected focus and vector in the guide colour', async () => {
      const focusSelected = await render({ selection: { kind: 'focus', id: 'fp_2_e' } })
      const focus = must(focusSelected.querySelector('[data-focus-id="fp_2_e"]'))
      expect(focus.hasAttribute('data-selected')).toBe(true)
      expect(must(focus.querySelector('circle')).style.stroke).toBe('var(--guide)')
      expect(focusSelected.querySelectorAll('[data-layer="hints"] [data-selected]')).toHaveLength(1)

      const vectorSelected = await render({ selection: { kind: 'vector', id: 'vc_2_a' } })
      const vector = must(vectorSelected.querySelector('[data-vector-id="vc_2_a"]'))
      expect(vector.hasAttribute('data-selected')).toBe(true)
      expect(vector.querySelectorAll('line')).toHaveLength(2)
    })

    test('layers.hints = false draws no hints', async () => {
      const svg = await render({ layers: { ...defaults.layers, hints: false } })
      expect(svg.querySelector('[data-layer="hints"]')).toBeNull()
    })

    test('layers.frames draws the bleed 3mm outside the trim and a centred inner frame', async () => {
      const svg = await render({
        settings: { ...project.settings, pageSize: { w: 182, h: 257, unit: 'mm' } },
      })
      const frame = (name: string) => {
        const r = must(svg.querySelector(`[data-layer="frames"] [data-frame="${name}"]`))
        return ['x', 'y', 'width', 'height'].map((a) => Number(r.getAttribute(a)))
      }
      expect(frame('bleed')).toEqual([-3, -3, 188, 263])
      expect(frame('trim')).toEqual([0, 0, 182, 257])
      expect(frame('inner').map((v) => Math.round(v * 10) / 10)).toEqual([16, 18.5, 150, 220])
      const strokes = ['bleed', 'trim', 'inner'].map(
        (name) =>
          must(svg.querySelector<SVGElement>(`[data-layer="frames"] [data-frame="${name}"]`)).style
            .stroke,
      )
      expect(strokes).not.toContain('var(--guide)')
      expect(new Set(strokes).size).toBe(3)

      const hidden = await render({ layers: { ...defaults.layers, frames: false } })
      expect(hidden.querySelector('[data-layer="frames"]')).toBeNull()
    })
  })

  describe('hint tool', () => {
    test('a focus click on an empty spot places a focus of focusKind and selects it', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ tool: 'focus', focusKind: 'sfx', onChange, onSelect })
      layout(svg)
      click(svg, inPanel('pn_5', 0.2, 0.3))
      expect(onChange).toHaveBeenCalledTimes(1)
      const patch = patchOf(onChange)
      expect(patch).toEqual([
        {
          op: 'add',
          path: '/panels/4/focusPoints/-',
          value: expect.objectContaining({ kind: 'sfx', label: '', pos: { x: 0.2, y: 0.3 } }),
        },
      ])
      expect(onSelect).toHaveBeenCalledTimes(1)
      expect(onSelect).toHaveBeenCalledWith({
        kind: 'focus',
        id: (patch[0] as { value: { id: string } }).value.id,
      })
    })

    test('a focus click with the mark kind places a mark, and the canvas draws it', async () => {
      const onChange = vi.fn()
      const svg = await render({ tool: 'focus', focusKind: 'mark', onChange })
      layout(svg)
      click(svg, inPanel('pn_5', 0.2, 0.3))
      const patch = patchOf(onChange)
      expect(patch).toEqual([
        {
          op: 'add',
          path: '/panels/4/focusPoints/-',
          value: expect.objectContaining({ kind: 'mark', label: '', pos: { x: 0.2, y: 0.3 } }),
        },
      ])
      const placed = (patch[0] as { value: Panel['focusPoints'][number] }).value
      const page: Page = {
        ...samplePage,
        panels: samplePage.panels.map((p) =>
          p.id === 'pn_5' ? { ...p, focusPoints: [...p.focusPoints, placed] } : p,
        ),
      }
      const drawn = await render({ tool: 'focus', page })
      expect(drawn.querySelectorAll('[data-panel-marks]')).toHaveLength(1)
    })

    test('focusKind defaults to face', async () => {
      const onChange = vi.fn()
      const svg = await render({ tool: 'focus', onChange })
      layout(svg)
      click(svg, inPanel('pn_5', 0.2, 0.3))
      expect(patchOf(onChange)).toEqual([
        expect.objectContaining({ value: expect.objectContaining({ kind: 'face' }) }),
      ])
    })

    test('a drag from an empty spot draws a draft, then places a focus as large as the drag', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ tool: 'focus', focusKind: 'sfx', onChange, onSelect })
      layout(svg)
      const from = inPanel('pn_5', 0.2, 0.3)
      // 画面は 1mm を 2px で描くので、半径 6mm
      const to = { x: from.x + 12, y: from.y }
      drag(svg, from, to, { release: false })
      expect(svg.querySelector('[data-hints-panel-id="pn_5"] [data-draft="focus"]')).not.toBeNull()
      expect(onChange).not.toHaveBeenCalled()
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(svg.querySelector('[data-draft="focus"]')).toBeNull()
      const patch = patchOf(onChange)
      expect(patch).toEqual([
        expect.objectContaining({
          value: expect.objectContaining({ kind: 'sfx', pos: { x: 0.2, y: 0.3 } }),
        }),
      ])
      const { weight } = (patch[0] as { value: { weight: number } }).value
      expect(focusRadius(weight)).toBeCloseTo(6, 0)
      expect(onSelect).toHaveBeenCalledWith({
        kind: 'focus',
        id: (patch[0] as { value: { id: string } }).value.id,
      })
    })

    test('dragging a focus selects it, draws it moved, and moves its linked vectors in one patch', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ tool: 'focus', onChange, onSelect })
      layout(svg)
      const centre = () =>
        Number(must(svg.querySelector('[data-focus-id="fp_2_e"] circle')).getAttribute('cx'))
      const before = centre()
      const to = inPanel('pn_2', 0.8, 0.3)
      drag(svg, inPanel('pn_2', 0.75, 0.3), to, { release: false })
      expect(onSelect).toHaveBeenCalledWith({ kind: 'focus', id: 'fp_2_e' })
      expect(onChange).not.toHaveBeenCalled()
      // 0.05 x 91mm
      expect(centre() - before).toBeCloseTo(4.55)
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(onChange).toHaveBeenCalledTimes(1)
      expect(patchOf(onChange)).toEqual([
        { op: 'replace', path: '/panels/1/focusPoints/0/pos', value: { x: 0.8, y: 0.3 } },
        { op: 'replace', path: '/panels/1/vectors/0/from', value: { x: 0.77, y: 0.33 } },
        { op: 'replace', path: '/panels/1/vectors/1/to', value: { x: 0.83, y: 0.28 } },
        { op: 'replace', path: '/panels/1/vectors/2/to', value: { x: 0.83, y: 0.33 } },
      ])
      expect(centre()).toBeCloseTo(before)
    })

    test('the linked vector ends follow the dragged focus while dragging', async () => {
      const svg = await render({ tool: 'focus' })
      layout(svg)
      const endX = () =>
        Number(
          must(svg.querySelector('[data-vector-id="vc_2_b"] polygon'))
            .getAttribute('points')
            ?.split(',')[0],
        )
      const unlinkedX = () =>
        Number(
          must(svg.querySelector('[data-vector-id="vc_2_d"] polygon'))
            .getAttribute('points')
            ?.split(',')[0],
        )
      const [end, unlinked] = [endX(), unlinkedX()]
      drag(svg, inPanel('pn_2', 0.75, 0.3), inPanel('pn_2', 0.8, 0.3), { release: false })
      expect(endX() - end).toBeCloseTo(4.55)
      expect(unlinkedX()).toBe(unlinked)
    })

    test('Escape cancels a focus drag without a patch or a deselect', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({
        tool: 'focus',
        onChange,
        onSelect,
        selection: { kind: 'focus', id: 'fp_2_e' },
      })
      layout(svg)
      const to = inPanel('pn_2', 0.8, 0.3)
      drag(svg, inPanel('pn_2', 0.75, 0.3), to, { release: false })
      const e = key(svg, { key: 'Escape' })
      expect(e.defaultPrevented).toBe(true)
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(onChange).not.toHaveBeenCalled()
      expect(onSelect).not.toHaveBeenCalled()
    })

    describe('rotating an sfx lettering', () => {
      const sfx = {
        id: 'fp_sfx',
        kind: 'sfx' as const,
        label: 'ドン',
        pos: { x: 0.5, y: 0.5 },
        weight: 0.5,
      }
      const withSfx = (patch: Partial<Panel['focusPoints'][number]> = {}): Page => ({
        ...samplePage,
        panels: samplePage.panels.map((p) =>
          p.id === 'pn_5' ? { ...p, focusPoints: [...p.focusPoints, { ...sfx, ...patch }] } : p,
        ),
      })
      const sfxIndex = must(samplePage.panels.find((p) => p.id === 'pn_5')).focusPoints.length
      const selection = { kind: 'focus' as const, id: 'fp_sfx' }
      const shownRotation = (svg: SVGSVGElement) =>
        must(svg.querySelector('[data-layer="sfx-tool"]')).getAttribute('data-rotation')
      /** 回転のハンドルの画面座標 */
      const handleAt = (svg: SVGSVGElement) => {
        const handle = must(svg.querySelector('[data-rotate-handle]'))
        return {
          x: (Number(handle.getAttribute('cx')) - base.x) * 2,
          y: (Number(handle.getAttribute('cy')) - base.y) * 2,
        }
      }

      test('the selected sfx lettering gets a rotation handle above it, only with the focus tool', async () => {
        const svg = await render({ tool: 'focus', page: withSfx(), selection })
        const handle = must(svg.querySelector('[data-rotate-handle]'))
        const { rect } = must(samplePage.panels.find((p) => p.id === 'pn_5'))
        const { w, h } = project.settings.pageSize
        expect(Number(handle.getAttribute('cx'))).toBeCloseTo((rect.x + rect.w * 0.5) * w)
        expect(Number(handle.getAttribute('cy'))).toBeLessThan((rect.y + rect.h * 0.5) * h)

        const handleWith = async (overrides: Partial<EditorCanvasProps>) => {
          const other = await render({ tool: 'focus', page: withSfx(), selection, ...overrides })
          return other.querySelector('[data-rotate-handle]')
        }
        expect(await handleWith({ tool: 'select' })).toBeNull()
        expect(await handleWith({ selection: { kind: 'focus', id: 'fp_5_e' } })).toBeNull()
        expect(await handleWith({ page: withSfx({ label: ' ' }) })).toBeNull()
        expect(await handleWith({ page: withSfx({ locked: true }) })).toBeNull()
        expect(await handleWith({ layers: { ...defaults.layers, hints: false } })).toBeNull()
      })

      test('a selected mark gets the rotation handle too, and dragging it tilts the mark', async () => {
        const onChange = vi.fn()
        const mark = withSfx({ kind: 'mark', label: '', mark: 'anger' })
        const svg = await render({ tool: 'focus', page: mark, selection, onChange })
        layout(svg)
        const centre = inPanel('pn_5', 0.5, 0.5)
        const to = { x: centre.x + 40, y: centre.y }
        drag(svg, handleAt(svg), to, { release: false })
        expect(shownRotation(svg)).toBe('90')
        fire(svg, pointer('pointerup', { id: 1, ...to }))
        expect(patchOf(onChange)).toEqual([
          { op: 'add', path: `/panels/4/focusPoints/${sfxIndex}/rotation`, value: 90 },
        ])
      })

      test('dragging the handle draws the turned frame, then tilts the lettering in one patch', async () => {
        const onChange = vi.fn()
        const onSelect = vi.fn()
        const svg = await render({ tool: 'focus', page: withSfx(), selection, onChange, onSelect })
        layout(svg)
        const centre = inPanel('pn_5', 0.5, 0.5)
        const to = { x: centre.x + 40, y: centre.y }
        drag(svg, handleAt(svg), to, { release: false })
        expect(shownRotation(svg)).toBe('90')
        expect(onChange).not.toHaveBeenCalled()
        fire(svg, pointer('pointerup', { id: 1, ...to }))
        expect(onChange).toHaveBeenCalledTimes(1)
        expect(patchOf(onChange)).toEqual([
          { op: 'add', path: `/panels/4/focusPoints/${sfxIndex}/rotation`, value: 90 },
        ])
        expect(onSelect).not.toHaveBeenCalled()
      })

      test('Shift snaps to 15 degrees, and turning back upright removes the rotation', async () => {
        const onChange = vi.fn()
        const svg = await render({
          tool: 'focus',
          page: withSfx({ rotation: 40 }),
          selection,
          onChange,
        })
        layout(svg)
        const centre = inPanel('pn_5', 0.5, 0.5)
        const to = { x: centre.x + 40 * Math.sin(0.3), y: centre.y - 40 * Math.cos(0.3) }
        fire(svg, pointer('pointerdown', { id: 1, ...handleAt(svg) }))
        fire(svg, pointer('pointermove', { id: 1, ...to, shiftKey: true }))
        expect(shownRotation(svg)).toBe('15')
        const upright = { x: centre.x, y: centre.y - 40 }
        fire(svg, pointer('pointermove', { id: 1, ...upright }))
        fire(svg, pointer('pointerup', { id: 1, ...upright }))
        expect(patchOf(onChange)).toEqual([
          { op: 'remove', path: `/panels/4/focusPoints/${sfxIndex}/rotation` },
        ])
      })

      test('turning the lettering and back to where it was makes no patch', async () => {
        const onChange = vi.fn()
        const svg = await render({ tool: 'focus', page: withSfx(), selection, onChange })
        layout(svg)
        const centre = inPanel('pn_5', 0.5, 0.5)
        const upright = { x: centre.x, y: centre.y - 40 }
        fire(svg, pointer('pointerdown', { id: 1, ...handleAt(svg) }))
        fire(svg, pointer('pointermove', { id: 1, x: centre.x + 40, y: centre.y }))
        fire(svg, pointer('pointermove', { id: 1, ...upright }))
        expect(shownRotation(svg)).toBe('0')
        fire(svg, pointer('pointerup', { id: 1, ...upright }))
        expect(onChange).not.toHaveBeenCalled()
      })

      test('Escape cancels a rotation without a patch', async () => {
        const onChange = vi.fn()
        const svg = await render({ tool: 'focus', page: withSfx(), selection, onChange })
        layout(svg)
        const centre = inPanel('pn_5', 0.5, 0.5)
        const to = { x: centre.x + 40, y: centre.y }
        drag(svg, handleAt(svg), to, { release: false })
        key(svg, { key: 'Escape' })
        expect(shownRotation(svg)).toBe('0')
        fire(svg, pointer('pointerup', { id: 1, ...to }))
        expect(onChange).not.toHaveBeenCalled()
      })
    })

    test('a vector drag draws a dashed draft, then creates one linked vector and selects it', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ tool: 'vector', onChange, onSelect })
      layout(svg)
      const to = inPanel('pn_2', 0.45, 0.5)
      drag(svg, inPanel('pn_2', 0.75, 0.3), to, { release: false })
      expect(svg.querySelector('[data-hints-panel-id="pn_2"] [data-draft="vector"]')).not.toBeNull()
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(svg.querySelector('[data-draft="vector"]')).toBeNull()
      expect(onChange).toHaveBeenCalledTimes(1)
      const patch = patchOf(onChange)
      expect(patch).toEqual([
        {
          op: 'add',
          path: '/panels/1/vectors/-',
          value: expect.objectContaining({
            kind: 'gaze',
            from: { x: 0.75, y: 0.3 },
            to: { x: 0.45, y: 0.5 },
            sourceFocusId: 'fp_2_e',
            targetFocusId: 'fp_2_vial',
          }),
        },
      ])
      expect(onSelect).toHaveBeenLastCalledWith({
        kind: 'vector',
        id: (patch[0] as { value: { id: string } }).value.id,
      })
    })

    test('a vector click selects what is under it instead of creating', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ tool: 'vector', onChange, onSelect })
      layout(svg)
      click(svg, inPanel('pn_2', 0.75, 0.3))
      expect(onChange).not.toHaveBeenCalled()
      expect(onSelect).toHaveBeenCalledWith({ kind: 'focus', id: 'fp_2_e' })
    })

    test('Escape cancels a vector drag', async () => {
      const onChange = vi.fn()
      const svg = await render({ tool: 'vector', onChange })
      layout(svg)
      const to = inPanel('pn_2', 0.45, 0.5)
      drag(svg, inPanel('pn_2', 0.75, 0.3), to, { release: false })
      key(svg, { key: 'Escape' })
      expect(svg.querySelector('[data-draft="vector"]')).toBeNull()
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(onChange).not.toHaveBeenCalled()
    })

    test('with layers.hints = false neither tool places or grabs anything', async () => {
      const onChange = vi.fn()
      const layers = { ...defaults.layers, hints: false }
      const focus = await render({ tool: 'focus', layers, onChange })
      layout(focus)
      click(focus, inPanel('pn_5', 0.2, 0.3))
      drag(focus, inPanel('pn_2', 0.75, 0.3), inPanel('pn_2', 0.8, 0.3))
      const vector = await render({ tool: 'vector', layers, onChange })
      layout(vector)
      drag(vector, inPanel('pn_2', 0.75, 0.3), inPanel('pn_2', 0.45, 0.5))
      expect(onChange).not.toHaveBeenCalled()
    })
  })

  describe('bubble tool', () => {
    test('a click on an empty spot of a panel creates a default bubble there and selects it', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ tool: 'bubble', onChange, onSelect })
      layout(svg)
      click(svg, inPanel('pn_5', 0.4, 0.5))
      expect(onChange).toHaveBeenCalledTimes(1)
      const patch = patchOf(onChange)
      expect(patch).toEqual([
        {
          op: 'add',
          path: '/panels/4/bubbles/0',
          value: expect.objectContaining({ order: 1, shape: 'normal', pos: { x: 0.4, y: 0.5 } }),
        },
      ])
      expect(onSelect).toHaveBeenCalledTimes(1)
      expect(onSelect).toHaveBeenCalledWith({
        kind: 'bubble',
        id: (patch[0] as { value: { id: string } }).value.id,
      })
    })

    test('a click outside the page creates nothing', async () => {
      const onChange = vi.fn()
      const svg = await render({ tool: 'bubble', onChange })
      layout(svg)
      click(svg, { x: -10, y: -10 })
      expect(onChange).not.toHaveBeenCalled()
    })

    test('a drag from an empty spot draws a draft, then creates a bubble spanning the drag', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ tool: 'bubble', onChange, onSelect })
      layout(svg)
      const to = inPanel('pn_5', 0.2, 0.4)
      drag(svg, inPanel('pn_5', 0.6, 0.6), to, { release: false })
      expect(svg.querySelector('[data-layer="bubble-tool"][data-draft]')).not.toBeNull()
      expect(onChange).not.toHaveBeenCalled()
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(svg.querySelector('[data-layer="bubble-tool"][data-draft]')).toBeNull()
      const patch = patchOf(onChange)
      expect(patch).toEqual([
        {
          op: 'add',
          path: '/panels/4/bubbles/0',
          value: expect.objectContaining({ pos: { x: 0.4, y: 0.5 }, size: { w: 0.4, h: 0.2 } }),
        },
      ])
      expect(onSelect).toHaveBeenCalledWith({
        kind: 'bubble',
        id: (patch[0] as { value: { id: string } }).value.id,
      })
    })

    test('dragging a bubble draws a draft, then moves it with its tail and selects it', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ tool: 'bubble', onChange, onSelect })
      layout(svg)
      const to = inPanel('pn_3', 0.75, 0.25)
      drag(svg, inPanel('pn_3', 0.85, 0.25), to, { release: false })
      expect(svg.querySelector('[data-layer="bubble-tool"][data-draft="bb_3"]')).not.toBeNull()
      expect(onChange).not.toHaveBeenCalled()
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(svg.querySelector('[data-layer="bubble-tool"][data-draft]')).toBeNull()
      expect(patchOf(onChange)).toEqual([
        { op: 'replace', path: '/panels/2/bubbles/0/pos', value: { x: 0.75, y: 0.25 } },
        { op: 'replace', path: '/panels/2/bubbles/0/tails', value: [{ x: 0.54, y: 0.38 }] },
      ])
      expect(onSelect).toHaveBeenCalledTimes(1)
      expect(onSelect).toHaveBeenCalledWith({ kind: 'bubble', id: 'bb_3' })
    })

    test('a click on a bubble only selects it', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ tool: 'bubble', onChange, onSelect })
      layout(svg)
      click(svg, inPanel('pn_3', 0.85, 0.25))
      expect(onChange).not.toHaveBeenCalled()
      expect(onSelect).toHaveBeenCalledWith({ kind: 'bubble', id: 'bb_3' })
    })

    test('a locked bubble is not moved, has no handles, and a click on it only selects it', async () => {
      const page = {
        ...samplePage,
        panels: samplePage.panels.map((panel) => ({
          ...panel,
          bubbles: panel.bubbles.map((b) => (b.id === 'bb_3' ? { ...b, locked: true } : b)),
        })),
      }
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({
        tool: 'bubble',
        page,
        selection: { kind: 'bubble', id: 'bb_3' },
        onChange,
        onSelect,
      })
      layout(svg)
      expect(svg.querySelector('[data-layer="bubble-tool"]')).toBeNull()
      drag(svg, inPanel('pn_3', 0.85, 0.25), inPanel('pn_3', 0.75, 0.25))
      click(svg, inPanel('pn_3', 0.85, 0.25))
      expect(onChange).not.toHaveBeenCalled()
    })

    test('the selected bubble shows four corner handles, its tail handle and one to add a tail', async () => {
      const svg = await render({ tool: 'bubble', selection: { kind: 'bubble', id: 'bb_3' } })
      const layer = must(svg.querySelector('[data-layer="bubble-tool"]'))
      expect(
        [...layer.querySelectorAll('[data-handle]')].map((h) => h.getAttribute('data-handle')),
      ).toEqual(['nw', 'ne', 'se', 'sw'])
      expect(
        [...layer.querySelectorAll('[data-tail-handle]')].map((h) =>
          h.getAttribute('data-tail-handle'),
        ),
      ).toEqual(['set', 'unset'])
      const select = await render({ tool: 'select', selection: { kind: 'bubble', id: 'bb_3' } })
      expect(select.querySelector('[data-layer="bubble-tool"]')).toBeNull()
    })

    test('a corner drag resizes the bubble around the opposite corner', async () => {
      const onChange = vi.fn()
      const svg = await render({
        tool: 'bubble',
        onChange,
        selection: { kind: 'bubble', id: 'bb_3' },
      })
      layout(svg)
      const to = inPanel('pn_3', 0.96, 0.55)
      drag(svg, inPanel('pn_3', 0.96, 0.45), to, { release: false })
      expect(svg.querySelector('[data-layer="bubble-tool"][data-draft="bb_3"]')).not.toBeNull()
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(patchOf(onChange)).toEqual([
        { op: 'replace', path: '/panels/2/bubbles/0/pos', value: { x: 0.85, y: 0.3 } },
        { op: 'replace', path: '/panels/2/bubbles/0/size', value: { w: 0.22, h: 0.5 } },
      ])
    })

    // bb_1 はナレーションでしっぽが付かないので、普通のフキダシにして試す
    const asNormal = (id: string): Page => ({
      ...samplePage,
      panels: samplePage.panels.map((p) => ({
        ...p,
        bubbles: p.bubbles.map((b) => (b.id === id ? { ...b, shape: 'normal' as const } : b)),
      })),
    })

    test('a narration bubble has no tail handle', async () => {
      const svg = await render({ tool: 'bubble', selection: { kind: 'bubble', id: 'bb_1' } })
      expect(svg.querySelector('[data-layer="bubble-tool"]')).not.toBeNull()
      expect(svg.querySelector('[data-tail-handle]')).toBeNull()
    })

    test('dragging the unset tail handle adds a tail', async () => {
      const onChange = vi.fn()
      const svg = await render({
        page: asNormal('bb_1'),
        tool: 'bubble',
        onChange,
        selection: { kind: 'bubble', id: 'bb_1' },
      })
      layout(svg)
      expect(must(svg.querySelector('[data-tail-handle]')).getAttribute('data-tail-handle')).toBe(
        'unset',
      )
      // 未設定の先端は本体の下、中心から縦の半径の 1.5 倍
      const handle = inPanel('pn_1', 0.92, 0.22 + 0.275 * 1.5)
      drag(svg, handle, inPanel('pn_1', 0.7, 0.9))
      expect(patchOf(onChange)).toEqual([
        { op: 'add', path: '/panels/0/bubbles/0/tails', value: [{ x: 0.7, y: 0.9 }] },
      ])
    })

    // bb_3 は中心 (0.85, 0.25)、半径 (0.11, 0.2) で、しっぽの先端は (0.64, 0.38)
    const withTails = (tails: { x: number; y: number }[]): Page => ({
      ...samplePage,
      panels: samplePage.panels.map((p) => ({
        ...p,
        bubbles: p.bubbles.map((b) => (b.id === 'bb_3' ? { ...b, tails } : b)),
      })),
    })

    test('dragging the add handle of a tailed bubble adds a second tail, drawn with the first', async () => {
      const onChange = vi.fn()
      const svg = await render({
        tool: 'bubble',
        onChange,
        selection: { kind: 'bubble', id: 'bb_3' },
      })
      layout(svg)
      // 既存のしっぽは左下なので、足すハンドルは真下の中心から縦の半径の 1.5 倍に出る
      drag(svg, inPanel('pn_3', 0.85, 0.25 + 0.2 * 1.5), inPanel('pn_3', 0.9, 0.9))
      expect(patchOf(onChange)).toEqual([
        {
          op: 'replace',
          path: '/panels/2/bubbles/0/tails',
          value: [
            { x: 0.64, y: 0.38 },
            { x: 0.9, y: 0.9 },
          ],
        },
      ])

      const two = await render({
        page: withTails([
          { x: 0.64, y: 0.38 },
          { x: 0.9, y: 0.9 },
        ]),
        tool: 'bubble',
        selection: { kind: 'bubble', id: 'bb_3' },
      })
      const bubble = must(two.querySelector('.ec-bubble[data-bubble-id="bb_3"]'))
      // しっぽ 2 本と本体を、線と塗りで 2 回ずつ描く
      expect(bubble.querySelectorAll('path[fill="#fff"]:not([stroke])')).toHaveLength(3)
      expect(two.querySelectorAll('[data-tail-handle="set"]')).toHaveLength(2)
    })

    test('joined bubbles draw one outline with a neck, and each keeps its own text', async () => {
      const joined: Page = {
        ...samplePage,
        panels: samplePage.panels.map((p) =>
          p.id === 'pn_3'
            ? {
                ...p,
                bubbles: [
                  ...p.bubbles,
                  {
                    id: 'bb_3b',
                    order: 2,
                    text: 'まさか',
                    shape: 'normal',
                    pos: { x: 0.6, y: 0.7 },
                    size: { w: 0.18, h: 0.4 },
                    joinedTo: 'bb_3',
                  },
                ],
              }
            : p,
        ),
      }
      const svg = await render({ page: joined })
      const group = must(svg.querySelector('[data-bubble-group="bb_3 bb_3b"]'))
      // bb_3 の本体としっぽ、bb_3b の本体と bb_3 への首を、線と塗りで 2 回ずつ描く
      expect(group.querySelectorAll('path[fill="#fff"][stroke]')).toHaveLength(4)
      expect(group.querySelectorAll('path[fill="#fff"]:not([stroke])')).toHaveLength(4)
      const second = must(group.querySelector('.ec-bubble[data-bubble-id="bb_3b"]'))
      expect(second.getAttribute('data-joined-to')).toBe('bb_3')
      expect(second.querySelectorAll('path[fill="#fff"]')).toHaveLength(0)
      expect(second.textContent).toContain('ま')

      const apart = await render({
        page: {
          ...joined,
          panels: joined.panels.map((p) => ({
            ...p,
            bubbles: p.bubbles.map(({ joinedTo: _, ...b }) => b),
          })),
        },
      })
      expect(apart.querySelector('[data-bubble-group]')).toBeNull()
      expect(
        must(apart.querySelector('.ec-bubble[data-bubble-id="bb_3b"]')).querySelectorAll(
          'path[fill="#fff"]:not([stroke])',
        ),
      ).toHaveLength(1)
    })

    test('a joined group follows the overflow of its first bubble, whatever the line style', async () => {
      const joined: Page = {
        ...samplePage,
        panels: samplePage.panels.map((p) =>
          p.id === 'pn_3'
            ? {
                ...p,
                bubbles: [
                  ...p.bubbles.map((b) => ({ ...b, overflow: true, shape: 'whisper' as const })),
                  {
                    id: 'bb_3b',
                    order: 2,
                    text: 'まさか',
                    shape: 'none' as const,
                    pos: { x: 0.6, y: 0.7 },
                    size: { w: 0.18, h: 0.4 },
                    joinedTo: 'bb_3',
                  },
                ],
              }
            : p,
        ),
      }
      const svg = await render({ page: joined, selection: { kind: 'bubble', id: 'bb_3b' } })
      const group = must(svg.querySelector('[data-bubble-group="bb_3 bb_3b"]'))
      expect(group.querySelectorAll('path[stroke-dasharray]').length).toBeGreaterThan(0)
      expect(svg.querySelectorAll('[data-bubble-group]')).toHaveLength(1)
    })

    test('dragging one of two tails moves only that tail and makes it the last', async () => {
      const onChange = vi.fn()
      const svg = await render({
        page: withTails([
          { x: 0.64, y: 0.38 },
          { x: 0.95, y: 0.6 },
        ]),
        tool: 'bubble',
        onChange,
        selection: { kind: 'bubble', id: 'bb_3' },
      })
      layout(svg)
      drag(svg, inPanel('pn_3', 0.64, 0.38), inPanel('pn_3', 0.6, 0.5))
      expect(patchOf(onChange)).toEqual([
        {
          op: 'replace',
          path: '/panels/2/bubbles/0/tails',
          value: [
            { x: 0.95, y: 0.6 },
            { x: 0.6, y: 0.5 },
          ],
        },
      ])
    })

    test('pressing a tail without moving makes it the last touched one', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({
        page: withTails([
          { x: 0.64, y: 0.38 },
          { x: 0.95, y: 0.6 },
        ]),
        tool: 'bubble',
        onChange,
        onSelect,
        selection: { kind: 'bubble', id: 'bb_3' },
      })
      layout(svg)
      click(svg, inPanel('pn_3', 0.64, 0.38))
      expect(patchOf(onChange)).toEqual([
        {
          op: 'replace',
          path: '/panels/2/bubbles/0/tails',
          value: [
            { x: 0.95, y: 0.6 },
            { x: 0.64, y: 0.38 },
          ],
        },
      ])
      onChange.mockClear()
      // 最後のしっぽを押しても並びは変わらない
      click(svg, inPanel('pn_3', 0.95, 0.6))
      expect(onChange).not.toHaveBeenCalled()
      expect(onSelect).not.toHaveBeenCalled()
    })

    test('Escape cancels a bubble drag without a patch or a deselect', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({
        tool: 'bubble',
        onChange,
        onSelect,
        selection: { kind: 'bubble', id: 'bb_3' },
      })
      layout(svg)
      const to = inPanel('pn_3', 0.95, 0.25)
      drag(svg, inPanel('pn_3', 0.85, 0.25), to, { release: false })
      key(svg, { key: 'Escape' })
      expect(svg.querySelector('[data-layer="bubble-tool"][data-draft]')).toBeNull()
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(onChange).not.toHaveBeenCalled()
      expect(onSelect).not.toHaveBeenCalled()
    })
  })

  describe('breakout tool', () => {
    const triangle = [clientAt(0.1, 0.1), clientAt(0.4, 0.1), clientAt(0.25, 0.3)]
    const expected = [
      { x: 0.1, y: 0.1 },
      { x: 0.4, y: 0.1 },
      { x: 0.25, y: 0.3 },
    ]

    test('clicks place vertices, and a click on the first vertex closes the polygon with one patch', async () => {
      const onChange = vi.fn()
      const onBreakoutEnd = vi.fn()
      const svg = await render({ breakoutPanelId: 'pn_2', onChange, onBreakoutEnd })
      layout(svg)
      for (const at of triangle) click(svg, at)
      fire(svg, pointer('pointermove', { id: 1, ...clientAt(0.3, 0.4) }))
      expect(svg.querySelectorAll('[data-breakout-vertex]')).toHaveLength(3)
      expect(svg.querySelector('[data-breakout-close]')).not.toBeNull()
      expect(onChange).not.toHaveBeenCalled()
      click(svg, triangle[0] as { x: number; y: number })
      expect(patchOf(onChange)).toEqual([
        { op: 'add', path: '/panels/1/breakout', value: expected },
      ])
      expect(onBreakoutEnd).toHaveBeenCalledTimes(1)
      expect(svg.querySelector('[data-layer="breakout-tool"]')).toBeNull()
    })

    test('Backspace removes the last vertex and Enter closes with three or more', async () => {
      const onChange = vi.fn()
      const onBreakoutEnd = vi.fn()
      const svg = await render({ breakoutPanelId: 'pn_2', onChange, onBreakoutEnd })
      layout(svg)
      for (const at of triangle) click(svg, at)
      key(svg, { key: 'Backspace' })
      expect(svg.querySelectorAll('[data-breakout-vertex]')).toHaveLength(2)
      key(svg, { key: 'Enter' })
      expect(onChange).not.toHaveBeenCalled()
      click(svg, triangle[2] as { x: number; y: number })
      key(svg, { key: 'Enter' })
      expect(patchOf(onChange)).toEqual([
        { op: 'add', path: '/panels/1/breakout', value: expected },
      ])
      expect(onBreakoutEnd).toHaveBeenCalledTimes(1)
    })

    test('Escape cancels without a patch, and other keys are left to the canvas', async () => {
      const onChange = vi.fn()
      const onBreakoutEnd = vi.fn()
      const svg = await render({ breakoutPanelId: 'pn_2', onChange, onBreakoutEnd })
      layout(svg)
      click(svg, triangle[0] as { x: number; y: number })
      expect(key(svg, { key: 'a' }).defaultPrevented).toBe(false)
      key(svg, { key: 'Escape' })
      expect(onChange).not.toHaveBeenCalled()
      expect(onBreakoutEnd).toHaveBeenCalledTimes(1)
      expect(svg.querySelector('[data-layer="breakout-tool"]')).toBeNull()
    })

    test('a click outside the page places nothing', async () => {
      const svg = await render({ breakoutPanelId: 'pn_2' })
      layout(svg)
      click(svg, { x: -10, y: -10 })
      expect(svg.querySelector('[data-breakout-vertex]')).toBeNull()
    })
  })

  describe('moving with the select tool', () => {
    test('dragging the selected panel draws a draft, then moves it inside the page', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ onChange, onSelect, selection: { kind: 'panel', id: 'pn_2' } })
      layout(svg)
      const to = clientAt(0.6, 0.4)
      drag(svg, clientAt(0.75, 0.4), to, { release: false })
      expect(svg.querySelector('[data-draft="pn_2"]')).not.toBeNull()
      expect(onChange).not.toHaveBeenCalled()
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(svg.querySelector('[data-draft]')).toBeNull()
      expect(patchOf(onChange)).toEqual([{ op: 'replace', path: '/panels/1/rect/x', value: 0.35 }])
      expect(onSelect).not.toHaveBeenCalled()

      // pn_2 は右端にあるので、右へは動かない
      onChange.mockClear()
      drag(svg, clientAt(0.75, 0.4), clientAt(0.9, 0.4))
      expect(onChange).not.toHaveBeenCalled()
    })

    test('a moved panel snaps to the inner frame within 6px, but not with Alt held', async () => {
      const onChange = vi.fn()
      const svg = await render({ onChange, selection: { kind: 'panel', id: 'pn_2' } })
      layout(svg)
      // 右端 0.9 は内枠の右端 0.912 まで 2.2mm（4.4px）
      drag(svg, clientAt(0.75, 0.4), clientAt(0.65, 0.4))
      expect(patchOf(onChange)).toEqual([{ op: 'replace', path: '/panels/1/rect/x', value: 0.412 }])

      onChange.mockClear()
      fire(svg, pointer('pointerdown', { id: 1, ...clientAt(0.75, 0.4), altKey: true }))
      fire(svg, pointer('pointermove', { id: 1, ...clientAt(0.7, 0.4), altKey: true }))
      fire(svg, pointer('pointermove', { id: 1, ...clientAt(0.65, 0.4), altKey: true }))
      fire(svg, pointer('pointerup', { id: 1, ...clientAt(0.65, 0.4), altKey: true }))
      expect(patchOf(onChange)).toEqual([{ op: 'replace', path: '/panels/1/rect/x', value: 0.4 }])
    })

    test('dragging the selected bubble moves it with its tail', async () => {
      const onChange = vi.fn()
      const svg = await render({ onChange, selection: { kind: 'bubble', id: 'bb_3' } })
      layout(svg)
      const to = inPanel('pn_3', 0.75, 0.25)
      drag(svg, inPanel('pn_3', 0.85, 0.25), to, { release: false })
      expect(svg.querySelector('[data-layer="bubble-tool"][data-draft="bb_3"]')).not.toBeNull()
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(patchOf(onChange)).toEqual([
        { op: 'replace', path: '/panels/2/bubbles/0/pos', value: { x: 0.75, y: 0.25 } },
        { op: 'replace', path: '/panels/2/bubbles/0/tails', value: [{ x: 0.54, y: 0.38 }] },
      ])
    })

    test('a locked panel or bubble does not move', async () => {
      const page = {
        ...samplePage,
        panels: samplePage.panels.map((panel) => ({
          ...panel,
          locked: panel.id === 'pn_2' || undefined,
          bubbles: panel.bubbles.map((b) => (b.id === 'bb_3' ? { ...b, locked: true } : b)),
        })),
      }
      const onChange = vi.fn()
      const panel = await render({ page, onChange, selection: { kind: 'panel', id: 'pn_2' } })
      layout(panel)
      drag(panel, clientAt(0.75, 0.4), clientAt(0.65, 0.4), { release: false })
      expect(panel.querySelector('[data-draft]')).toBeNull()
      fire(panel, pointer('pointerup', { id: 1, ...clientAt(0.65, 0.4) }))
      const bubble = await render({ page, onChange, selection: { kind: 'bubble', id: 'bb_3' } })
      layout(bubble)
      drag(bubble, inPanel('pn_3', 0.85, 0.25), inPanel('pn_3', 0.75, 0.25))
      expect(onChange).not.toHaveBeenCalled()
    })

    test('an element that is not selected does not move', async () => {
      const onChange = vi.fn()
      const svg = await render({ onChange, selection: { kind: 'panel', id: 'pn_1' } })
      layout(svg)
      drag(svg, clientAt(0.75, 0.4), clientAt(0.65, 0.4))
      drag(svg, inPanel('pn_3', 0.85, 0.25), inPanel('pn_3', 0.75, 0.25))
      expect(onChange).not.toHaveBeenCalled()
    })

    test('Escape cancels a move without a patch or a deselect', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ onChange, onSelect, selection: { kind: 'panel', id: 'pn_2' } })
      layout(svg)
      const to = clientAt(0.65, 0.4)
      drag(svg, clientAt(0.75, 0.4), to, { release: false })
      key(svg, { key: 'Escape' })
      expect(svg.querySelector('[data-draft]')).toBeNull()
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(onChange).not.toHaveBeenCalled()
      expect(onSelect).not.toHaveBeenCalled()
    })
  })

  describe('scribble', () => {
    const stroke = (id: string, points: { x: number; y: number }[]) => ({
      id,
      points,
      width: 0.002,
      color: 'ink' as const,
    })
    const withScribbles: Page = {
      ...samplePage,
      scribbles: [
        stroke('st_1', [
          { x: 0.1, y: 0.5 },
          { x: 0.9, y: 0.5 },
        ]),
        stroke('st_2', [
          { x: 0.5, y: 0.4 },
          { x: 0.5, y: 0.6 },
        ]),
        stroke('st_dot', [{ x: 0.2, y: 0.2 }]),
      ],
    }

    test('a drag draws a live line, then adds one stroke in the chosen colour', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ tool: 'scribble', scribbleTool: 'red', onChange, onSelect })
      layout(svg)
      const to = clientAt(0.3, 0.2)
      drag(svg, clientAt(0.2, 0.2), to, { release: false })
      const live = must(svg.querySelector('[data-live-stroke]'))
      expect(live.getAttribute('points')?.split(' ')).toHaveLength(3)
      expect(onChange).not.toHaveBeenCalled()
      fire(svg, pointer('pointerup', { id: 1, ...to }))
      expect(live.getAttribute('points')).toBe('')
      const patch = patchOf(onChange)
      expect(patch).toEqual([
        {
          op: 'add',
          path: '/scribbles/-',
          value: expect.objectContaining({ color: 'red', width: 0.002 }),
        },
      ])
      const { points } = (patch[0] as { value: { points: { x: number; y: number }[] } }).value
      expect(points.map((p) => [p.x, p.y])).toEqual([
        [expect.closeTo(0.2), expect.closeTo(0.2)],
        [expect.closeTo(0.25), expect.closeTo(0.2)],
        [expect.closeTo(0.3), expect.closeTo(0.2)],
      ])
      expect(onSelect).not.toHaveBeenCalled()
    })

    test('points closer than the minimum step are dropped, and points stay on the page', async () => {
      const onChange = vi.fn()
      const svg = await render({ tool: 'scribble', onChange })
      layout(svg)
      const from = clientAt(0.5, 0.5)
      fire(svg, pointer('pointerdown', { id: 1, ...from }))
      fire(svg, pointer('pointermove', { id: 1, x: from.x + 0.2, y: from.y }))
      fire(svg, pointer('pointermove', { id: 1, x: -100, y: -100 }))
      fire(svg, pointer('pointerup', { id: 1, x: -100, y: -100 }))
      const { points, color } = (
        patchOf(onChange)[0] as { value: { points: unknown; color: string } }
      ).value
      expect(color).toBe('ink')
      expect(points).toEqual([
        { x: expect.closeTo(0.5), y: expect.closeTo(0.5) },
        { x: 0, y: 0 },
      ])
    })

    test('strokes are drawn as polylines, and a one-point stroke as a dot', async () => {
      const svg = await render({ page: withScribbles })
      expect(svg.querySelectorAll('[data-layer="scribble"] [data-stroke-id]')).toHaveLength(3)
      const x = 0.2 * 182
      const y = 0.2 * 257
      expect(must(svg.querySelector('[data-stroke-id="st_dot"]')).getAttribute('points')).toBe(
        `${x},${y} ${x},${y}`,
      )
      expect(svg.querySelector('[data-live-stroke]')).toBeNull()
    })

    test('a pen keeps the pressure of each point and draws the line as a filled outline', async () => {
      const onChange = vi.fn()
      const svg = await render({ tool: 'scribble', onChange })
      layout(svg)
      const pen = { pointerType: 'pen' }
      const from = clientAt(0.2, 0.2)
      fire(svg, pointer('pointerdown', { id: 1, ...from, ...pen, pressure: 0.2 }))
      fire(svg, pointer('pointermove', { id: 1, x: from.x + 40, y: from.y, ...pen, pressure: 0.9 }))
      const live = must(svg.querySelector('[data-live-pen-stroke]'))
      expect(live.getAttribute('d')).toMatch(/^M/)
      expect(must(svg.querySelector('[data-live-stroke]')).getAttribute('points') ?? '').toBe('')
      fire(svg, pointer('pointerup', { id: 1, x: from.x + 40, y: from.y, ...pen }))
      expect(live.getAttribute('d')).toBe('')
      const { value } = patchOf(onChange)[0] as { value: Stroke }
      expect(value.pressure).toEqual([0.2, 0.9])
      expect(value.points).toHaveLength(2)
    })

    test('a mouse stroke has no pressure, and a stroke with pressure is drawn as a filled path', async () => {
      const onChange = vi.fn()
      const svg = await render({ tool: 'scribble', onChange })
      layout(svg)
      drag(svg, clientAt(0.2, 0.2), clientAt(0.3, 0.2))
      expect((patchOf(onChange)[0] as { value: Stroke }).value).not.toHaveProperty('pressure')

      const pressed = await render({
        page: {
          ...samplePage,
          scribbles: [{ ...stroke('st_pen', [{ x: 0.2, y: 0.2 }]), pressure: [1] }],
        },
      })
      const path = must(pressed.querySelector('[data-stroke-id="st_pen"]'))
      expect(path.tagName).toBe('path')
      expect(path.getAttribute('fill')).not.toBe('none')
    })

    test('the eraser removes the topmost stroke under the pointer, and nothing elsewhere', async () => {
      const onChange = vi.fn()
      const svg = await render({
        page: withScribbles,
        tool: 'scribble',
        scribbleTool: 'eraser',
        onChange,
      })
      layout(svg)
      click(svg, clientAt(0.5, 0.5))
      expect(onChange).toHaveBeenCalledWith([{ op: 'remove', path: '/scribbles/1' }])
      // 線の 6px 以内なら拾う
      click(svg, { x: clientAt(0.3, 0.5).x, y: clientAt(0.3, 0.5).y + 5 })
      expect(onChange).toHaveBeenLastCalledWith([{ op: 'remove', path: '/scribbles/0' }])
      click(svg, clientAt(0.3, 0.8))
      expect(onChange).toHaveBeenCalledTimes(2)
    })

    test('a touch eraser waits for pointerup, and a second finger cancels it', async () => {
      const onChange = vi.fn()
      const svg = await render({
        page: withScribbles,
        tool: 'scribble',
        scribbleTool: 'eraser',
        onChange,
      })
      layout(svg)
      const at = clientAt(0.5, 0.5)
      const touch = { pointerType: 'touch' }
      fire(svg, pointer('pointerdown', { id: 1, ...at, ...touch }))
      expect(onChange).not.toHaveBeenCalled()
      fire(svg, pointer('pointerup', { id: 1, ...at, ...touch }))
      expect(onChange).toHaveBeenCalledWith([{ op: 'remove', path: '/scribbles/1' }])

      fire(svg, pointer('pointerdown', { id: 2, ...at, ...touch }))
      fire(svg, pointer('pointerdown', { id: 3, x: at.x + 100, y: at.y, ...touch }))
      fire(svg, pointer('pointerup', { id: 2, ...at, ...touch }))
      fire(svg, pointer('pointerup', { id: 3, x: at.x + 100, y: at.y, ...touch }))
      expect(onChange).toHaveBeenCalledTimes(1)
    })

    test('a second finger throws away the line being drawn', async () => {
      const onChange = vi.fn()
      const svg = await render({ tool: 'scribble', onChange })
      layout(svg)
      const touch = { pointerType: 'touch' }
      const from = clientAt(0.2, 0.2)
      fire(svg, pointer('pointerdown', { id: 1, ...from, ...touch }))
      fire(svg, pointer('pointermove', { id: 1, x: from.x + 40, y: from.y, ...touch }))
      fire(svg, pointer('pointerdown', { id: 2, x: from.x + 200, y: from.y, ...touch }))
      expect(must(svg.querySelector('[data-live-stroke]')).getAttribute('points')).toBe('')
      fire(svg, pointer('pointerup', { id: 1, x: from.x + 40, y: from.y, ...touch }))
      fire(svg, pointer('pointerup', { id: 2, x: from.x + 200, y: from.y, ...touch }))
      expect(onChange).not.toHaveBeenCalled()
    })

    test('with the scribble layer hidden the tool neither draws nor selects', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({
        tool: 'scribble',
        layers: { ...defaults.layers, scribble: false },
        onChange,
        onSelect,
      })
      layout(svg)
      expect(svg.querySelector('[data-layer="scribble"]')).toBeNull()
      drag(svg, clientAt(0.2, 0.2), clientAt(0.3, 0.2))
      click(svg, clientAt(0.75, 0.4))
      expect(onChange).not.toHaveBeenCalled()
      expect(onSelect).not.toHaveBeenCalled()
    })
  })

  describe('sketch', () => {
    const line = (id: string) => ({
      id,
      points: [
        { x: 0.1, y: 0.5 },
        { x: 0.9, y: 0.5 },
      ],
      width: 0.002,
      color: 'ink' as const,
    })

    test('the first stroke creates Page.sketch, later strokes are appended to it', async () => {
      const onChange = vi.fn()
      const svg = await render({ tool: 'sketch', onChange })
      layout(svg)
      drag(svg, clientAt(0.2, 0.2), clientAt(0.3, 0.2))
      expect(patchOf(onChange)).toEqual([
        { op: 'add', path: '/sketch', value: [expect.objectContaining({ color: 'ink' })] },
      ])

      const appended = vi.fn()
      const again = await render({
        page: { ...samplePage, sketch: [line('sk_1')] },
        tool: 'sketch',
        onChange: appended,
      })
      layout(again)
      drag(again, clientAt(0.2, 0.2), clientAt(0.3, 0.2))
      expect(patchOf(appended)).toEqual([
        { op: 'add', path: '/sketch/-', value: expect.objectContaining({ color: 'ink' }) },
      ])
    })

    test('sketch strokes are drawn in their own layer and erased from Page.sketch', async () => {
      const onChange = vi.fn()
      const svg = await render({
        page: { ...samplePage, sketch: [line('sk_1')] },
        tool: 'sketch',
        sketchTool: 'eraser',
        onChange,
      })
      layout(svg)
      expect(svg.querySelectorAll('[data-layer="sketch"] [data-stroke-id]')).toHaveLength(1)
      expect(svg.querySelectorAll('[data-layer="scribble"] [data-stroke-id]')).toHaveLength(0)
      click(svg, clientAt(0.5, 0.5))
      expect(onChange).toHaveBeenCalledWith([{ op: 'remove', path: '/sketch/0' }])
    })

    test('with the sketch layer hidden the tool does nothing', async () => {
      const onChange = vi.fn()
      const svg = await render({
        tool: 'sketch',
        layers: { ...defaults.layers, sketch: false },
        onChange,
      })
      layout(svg)
      expect(svg.querySelector('[data-layer="sketch"]')).toBeNull()
      drag(svg, clientAt(0.2, 0.2), clientAt(0.3, 0.2))
      expect(onChange).not.toHaveBeenCalled()
    })
  })

  describe('fill', () => {
    // pn_2 と pn_3 の間白をまたぐ三角形
    const triangle = [
      { x: 0.4, y: 0.3 },
      { x: 0.6, y: 0.3 },
      { x: 0.5, y: 0.45 },
    ]
    const withFills = (...colors: ('black' | 'gray')[]): Page => ({
      ...samplePage,
      fills: colors.map((color, i) => ({ id: `fl_${i}`, points: triangle, color })),
    })

    /** 画面座標を順になぞる */
    function trace(svg: SVGSVGElement, points: { x: number; y: number }[]) {
      const [first, ...rest] = points.map((p) => clientAt(p.x, p.y))
      fire(svg, pointer('pointerdown', { id: 1, ...must(first) }))
      for (const p of rest) fire(svg, pointer('pointermove', { id: 1, ...p }))
      fire(svg, pointer('pointerup', { id: 1, ...must(rest.at(-1)) }))
    }

    test('tracing a closed shape adds a fill in the chosen colour without selecting anything', async () => {
      const onChange = vi.fn()
      const onSelect = vi.fn()
      const svg = await render({ tool: 'fill', fillTool: 'gray', onChange, onSelect })
      layout(svg)
      trace(svg, triangle)
      expect(patchOf(onChange)).toEqual([
        {
          op: 'add',
          path: '/fills',
          value: [expect.objectContaining({ color: 'gray', points: triangle })],
        },
      ])
      expect(onSelect).not.toHaveBeenCalled()

      const appended = vi.fn()
      const again = await render({ page: withFills('black'), tool: 'fill', onChange: appended })
      layout(again)
      trace(again, triangle)
      expect(patchOf(appended)).toEqual([
        { op: 'add', path: '/fills/-', value: expect.objectContaining({ color: 'black' }) },
      ])
    })

    test('fills are drawn over the panel art and under the bubbles and frames, unclipped', async () => {
      const svg = await render({ page: withFills('black', 'gray') })
      const black = must(svg.querySelector<SVGElement>('[data-fill-id="fl_0"]'))
      const gray = must(svg.querySelector<SVGElement>('[data-fill-id="fl_1"]'))
      expect(black.getAttribute('fill')).toBe('#000')
      expect(gray.style.mixBlendMode).toBe('multiply')
      expect(black.closest('[clip-path]')).toBeNull()
      const after = (a: Element, b: Element) =>
        (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      const art = must(svg.querySelector('[data-panel-id="pn_3"][data-panel-part="art"]'))
      expect(after(art, black)).toBe(true)
      expect(after(black, must(svg.querySelector('[data-bubble-id="bb_3"]')))).toBe(true)
      expect(after(black, must(svg.querySelector('[data-panel-frame]')))).toBe(true)
      // 塗りの無いページはコマを分けずに描く
      const plain = await render({})
      expect(plain.querySelector('[data-panel-part]')).toBeNull()
    })

    test('a click selects the fill under it and Delete removes it', async () => {
      const onChange = vi.fn()
      const svg = await render({ page: withFills('black', 'gray'), tool: 'fill', onChange })
      layout(svg)
      const selected = () =>
        svg.querySelector('[data-selected-fill-id]')?.getAttribute('data-selected-fill-id')
      click(svg, clientAt(0.5, 0.35))
      expect(selected()).toBe('fl_1')
      expect(onChange).not.toHaveBeenCalled()
      key(svg, { key: 'Delete' })
      expect(onChange).toHaveBeenCalledWith([{ op: 'remove', path: '/fills/1' }])

      click(svg, clientAt(0.5, 0.35))
      expect(selected()).toBe('fl_1')
      click(svg, clientAt(0.1, 0.9))
      expect(selected()).toBeUndefined()
    })
  })

  const ROWS = 6
  const COLUMNS = 5
  const BUBBLES = 20
  const MOVES = 120
  const SHAPES = BubbleSchema.shape.shape.options

  /** 6 行 5 列の 30 コマ。先頭の 20 コマにフキダシを 1 つずつ置き、全コマに画像を採用する */
  function bigPage(): Page {
    const panels: Panel[] = []
    for (let row = 0; row < ROWS; row++) {
      for (let col = 0; col < COLUMNS; col++) {
        const i = panels.length
        const id = `pn_${i + 1}`
        const bubbles: Bubble[] =
          i < BUBBLES
            ? [
                {
                  id: `bb_${i + 1}`,
                  order: 1,
                  text: 'セリフがここに入る。少し長めのセリフ',
                  shape: SHAPES[i % SHAPES.length] ?? 'normal',
                  pos: { x: 0.5, y: 0.5 },
                  size: { w: 0.5, h: 0.6 },
                  tails: [{ x: 0.2, y: 0.95 }],
                },
              ]
            : []
        panels.push({
          id,
          order: i + 1,
          rect: {
            x: col / COLUMNS + 0.005,
            y: row / ROWS + 0.005,
            w: 1 / COLUMNS - 0.01,
            h: 1 / ROWS - 0.01,
          },
          bubbles,
          arts: [
            {
              id: `art_${id}`,
              ref: `file:art/${id}.png`,
              provider: 'fake',
              prompt: 'p',
              createdAt: '2026-10-16T00:00:00.000Z',
            },
          ],
          artId: `art_${id}`,
          camera: 'long',
          focusPoints: [],
          vectors: [],
        })
      }
    }
    return { id: 'pg_perf', panels, scribbles: [] }
  }

  /** act 込みで 1 イベントを処理しきる */
  function send(target: EventTarget, e: Event): void {
    act(() => {
      target.dispatchEvent(e)
    })
  }

  test(`dragging a bubble on ${ROWS * COLUMNS} panels and ${BUBBLES} bubbles redraws only what changed`, async () => {
    const page = bigPage()
    const panel = page.panels[7] as Panel
    // pointerup の Patch を親が適用した結果。中身は Patch の検証ではないので、移動後のページを直接作る
    const next: Page = {
      ...page,
      panels: page.panels.map((p) =>
        p.id === panel.id
          ? { ...p, bubbles: p.bubbles.map((b) => ({ ...b, pos: { x: 0.8, y: 0.5 } })) }
          : p,
      ),
    }
    let changed = 0
    const props: EditorCanvasProps = {
      ...defaults,
      page,
      selection: { kind: 'bubble', id: 'bb_8' },
      tool: 'bubble',
      onChange: () => {
        changed++
      },
      // 親が毎回作り直す想定。memo が外れないことも測る
      onGenerate: () => {},
    }
    const { svg, root } = await mount(props)
    layout(svg)
    expect(svg.querySelectorAll('[data-panel-id]')).toHaveLength(ROWS * COLUMNS)
    expect(svg.querySelectorAll('[data-bubble-id]')).toHaveLength(BUBBLES)
    expect(svg.querySelectorAll('image')).toHaveLength(ROWS * COLUMNS)

    // bb_8 は 2 行目 3 列目のコマの中央
    const nx = (dx: number) => panel.rect.x + panel.rect.w * (0.5 + dx)
    const ny = panel.rect.y + panel.rect.h * 0.5
    const pageLayer = svg.querySelector('[data-layer="page"]') as Element
    const mutations: MutationRecord[] = []
    const observer = new MutationObserver((records) => mutations.push(...records))
    observer.observe(pageLayer, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    })

    send(svg, pointer('pointerdown', { id: 1, ...clientAt(nx(0), ny) }))
    for (let i = 1; i <= MOVES; i++) {
      send(svg, pointer('pointermove', { id: 1, ...clientAt(nx((0.3 * i) / MOVES), ny) }))
    }
    await Promise.resolve()
    observer.disconnect()
    expect(svg.querySelector('[data-layer="bubble-tool"][data-draft="bb_8"]')).not.toBeNull()
    // ドラッグ中はページの描画に触らず、破線の下書きだけを描き直す
    expect(mutations).toHaveLength(0)

    // pointerup の Patch を親が適用したあとの 1 回の描画では、動かしたフキダシだけを描き直す
    await act(async () => root.render(<EditorCanvas {...props} onGenerate={() => {}} />))
    send(svg, pointer('pointerup', { id: 1, ...clientAt(nx(0.3), ny) }))
    expect(changed).toBe(1)
    const touched = new Set<Element>()
    const after = new MutationObserver((records) => {
      for (const r of records) {
        const el = r.target instanceof Element ? r.target : r.target.parentElement
        const owner = el?.closest('[data-bubble-id], [data-panel-id], [data-overlay-panel-id]')
        if (owner) touched.add(owner)
      }
    })
    after.observe(pageLayer, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    })
    act(() => root.render(<EditorCanvas {...props} page={next} onGenerate={() => {}} />))
    await Promise.resolve()
    after.disconnect()
    expect([...touched].map((el) => el.getAttribute('data-bubble-id'))).toEqual(['bb_8'])
  })

  const STROKES = 500
  const STROKE_POINTS = 40

  /** 1 ページに 500 本。1 本は 40 点の波線で、ページ全体に散らす */
  function scribbledPage(): Page {
    const scribbles: Stroke[] = []
    for (let i = 0; i < STROKES; i++) {
      const x0 = (i % 20) / 20
      const y0 = Math.floor(i / 20) / 25
      scribbles.push({
        id: `st_${i + 1}`,
        points: Array.from({ length: STROKE_POINTS }, (_, j) => ({
          x: x0 + (0.04 * j) / STROKE_POINTS,
          y: y0 + 0.01 * Math.sin(j / 3),
        })),
        width: 0.002,
        color: (['ink', 'red', 'blue'] as const)[i % 3] ?? 'ink',
      })
    }
    return { ...bigPage(), scribbles }
  }

  test(`drawing on a page with ${STROKES} strokes redraws only what changed`, async () => {
    const page = scribbledPage()
    let added: Stroke | undefined
    const props: EditorCanvasProps = {
      ...defaults,
      page,
      tool: 'scribble',
      scribbleTool: 'red',
      onChange: (patch) => {
        const op = patch[0]
        if (op?.op === 'add') added = op.value as Stroke
      },
      onGenerate: () => {},
    }
    const { svg, root } = await mount(props)
    layout(svg)
    const layer = svg.querySelector('[data-layer="scribble"]') as Element
    expect(layer.querySelectorAll('[data-stroke-id]')).toHaveLength(STROKES)

    const mutations: MutationRecord[] = []
    const observer = new MutationObserver((records) =>
      mutations.push(
        ...records.filter(
          (r) => !(r.target instanceof Element && r.target.hasAttribute('data-live-stroke')),
        ),
      ),
    )
    observer.observe(svg, { subtree: true, childList: true, attributes: true, characterData: true })

    send(svg, pointer('pointerdown', { id: 1, ...clientAt(0.1, 0.5) }))
    for (let i = 1; i <= MOVES; i++) {
      send(svg, pointer('pointermove', { id: 1, ...clientAt(0.1 + (0.6 * i) / MOVES, 0.5) }))
    }
    await Promise.resolve()
    observer.disconnect()
    const live = layer.querySelector('[data-live-stroke]') as SVGPolylineElement
    expect(live.getAttribute('points')?.split(' ').length).toBeGreaterThan(1)
    // 描いている間は描画中の線の points だけを書き換え、React は何も描き直さない
    expect(mutations).toHaveLength(0)

    send(svg, pointer('pointerup', { id: 1, ...clientAt(0.7, 0.5) }))
    expect(added).toBeDefined()
    // pointerup の Patch を親が適用したあとの 1 回の描画では、足した線だけを描く
    const next: Page = { ...page, scribbles: [...page.scribbles, added as Stroke] }
    const after: MutationRecord[] = []
    const commitObserver = new MutationObserver((records) => after.push(...records))
    commitObserver.observe(layer, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    })
    act(() => root.render(<EditorCanvas {...props} page={next} />))
    await Promise.resolve()
    commitObserver.disconnect()
    expect(after.flatMap((r) => [...r.addedNodes, ...r.removedNodes])).toEqual([
      layer.querySelector(`[data-stroke-id="${added?.id}"]`),
    ])
    expect(after.filter((r) => r.type !== 'childList')).toHaveLength(0)
  })
}
