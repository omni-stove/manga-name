import { m } from '@manga/i18n'
import type { RenderContext } from '@manga/render'
import type { Episode, ID, Page, PageSlot, Project } from '@manga/schema'
import { Button, Typography } from '@manga/ui'
import { type CSSProperties, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { slotLabel } from './breadcrumb'
import styles from './episode-reader.module.css'
import { pageExporter } from './export-page'
import { collectExportJob, type ExportJob } from './export-page-job'
import {
  lacksArt,
  type ReaderView,
  readerViews,
  renderOrder,
  type Turn,
  turned,
  turnOfKey,
  turnOfSide,
  turnOfSwipe,
  viewIndexOf,
  viewPageNumbers,
} from './reader-views'
import { errorMessage } from './route-error'
import { useKeyShortcuts } from './use-key-shortcuts'

/** 1 ページ分の描画幅 px。書き出しの dpi で描くと 1 枚が画面の何倍にもなり、描くのも遅いので画面向けに決め打ちにする */
const READ_PAGE_WIDTH = 1200

const readOpts: ExportJob['opts'] = {
  width: READ_PAGE_WIDTH,
  notes: 'none',
  panelNumbers: false,
  spread: false,
}

/** 幅 767px 以下。CSS の切り替えと同じ境目で 1 ページずつにする */
const NARROW_QUERY = '(max-width: 767px)'

/** スワイプの後、これより早く来た click（ms）はスワイプの指を離した分と見なす */
const SWIPE_CLICK_GAP = 400

function useNarrow(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(NARROW_QUERY)
      query.addEventListener('change', onChange)
      return () => query.removeEventListener('change', onChange)
    },
    () => window.matchMedia(NARROW_QUERY).matches,
    () => false,
  )
}

/**
 * 話のページを見開きでめくって読む、閲覧専用の画面。画面全体を覆って出す。
 * 並びは pageSlots の左右に従い、幅 767px 以下では 1 ページずつにする。見開きのページはノドをまたいで 1 枚で出す。
 * めくりは画面の左右のクリック、矢印キー、スワイプで、向きは読む向きに従う。Esc と閉じるで `onClose` を呼ぶ。
 * 絵は書き出しと同じ renderPage で Worker に描かせ、今の見開きとその前後を先に、残りを後から描く
 */
export function EpisodeReader({
  project,
  episode,
  loadAsset,
  onClose,
}: {
  project: Project
  episode: Episode
  loadAsset: RenderContext['loadAsset']
  onClose(): void
}) {
  const direction = project.settings.direction
  const narrow = useNarrow()
  const views = readerViews(episode, direction, narrow)
  /** 今の見開きにあるページ。幅が変わって組み直しても同じページの見開きを出し続ける */
  const [pageId, setPageId] = useState<ID>()
  const index = viewIndexOf(views, pageId)
  const images = usePageImages(project, episode, renderOrder(views, index), loadAsset)
  /** 最後にスワイプでめくった時刻（Event.timeStamp） */
  const swipedAt = useRef(Number.NEGATIVE_INFINITY)
  const swipeStart = useRef<{ x: number; y: number } | null>(null)

  const go = (turn: Turn | undefined) => {
    if (!turn) return
    const next = views[turned(index, turn, views.length)]?.[0]
    if (next) setPageId(next.page.id)
  }

  useKeyShortcuts({
    arrowleft: () => go(turnOfKey('ArrowLeft', direction)),
    arrowright: () => go(turnOfKey('ArrowRight', direction)),
    escape: onClose,
  })

  const view = views[index]
  const { page, total } = viewPageNumbers(views, index)
  const canTurn = (turn: Turn) => turned(index, turn, views.length) !== index
  const sideButton = (side: 'left' | 'right') => {
    const turn = turnOfSide(side, direction)
    return (
      <button
        type="button"
        className={styles.turn}
        data-side={side}
        aria-label={turn === 1 ? m.web_reader_next() : m.web_reader_prev()}
        title={turn === 1 ? m.web_reader_next() : m.web_reader_prev()}
        disabled={!canTurn(turn)}
        onClick={(e) => {
          // スワイプの指を離したところでも click が来ることがあり、二重にめくらない
          if (e.timeStamp - swipedAt.current < SWIPE_CLICK_GAP) return
          go(turn)
        }}
      />
    )
  }

  return (
    <div className={styles.reader}>
      <header className={styles.bar}>
        <Typography as="span" className={styles.title}>
          {episode.title}
        </Typography>
        <Typography as="span" aria-live="polite" className={styles.counter}>
          {m.web_reader_page({ page, total })}
        </Typography>
        <Button size="small" onClick={onClose} className={styles.close}>
          {m.web_reader_close()}
        </Button>
      </header>
      <div
        className={styles.stage}
        onPointerDown={(e) => {
          swipeStart.current = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY }
        }}
        onPointerUp={(e) => {
          const start = swipeStart.current
          swipeStart.current = null
          if (!start) return
          const turn = turnOfSwipe(e.clientX - start.x, e.clientY - start.y, direction)
          if (!turn) return
          swipedAt.current = e.timeStamp
          go(turn)
        }}
        onPointerCancel={() => {
          swipeStart.current = null
        }}
      >
        {view ? (
          <SpreadView
            view={view}
            single={narrow}
            pageSize={project.settings.pageSize}
            images={images}
          />
        ) : (
          <Typography tone="muted">{m.web_episode_no_pages()}</Typography>
        )}
        {sideButton('left')}
        {sideButton('right')}
      </div>
    </div>
  )
}

/** 見開き 1 つ。並べる枠の縦横比を先に決め、絵が描き上がる前から大きさが変わらないようにする */
function SpreadView({
  view,
  single,
  pageSize,
  images,
}: {
  view: ReaderView
  single: boolean
  pageSize: Project['settings']['pageSize']
  images: ReadonlyMap<ID, PageImage>
}) {
  const hasSpread = view.some((s) => s.side === 'spread')
  const columns = single ? 1 : 2
  const widthInPages = single && !hasSpread ? 1 : 2
  return (
    <div
      className={styles.view}
      data-columns={columns}
      style={{ '--ratio': `${widthInPages * pageSize.w} / ${pageSize.h}` } as CSSProperties}
    >
      {view.map((slot) => (
        <PageView
          key={slot.page.id}
          slot={slot}
          side={single ? undefined : slot.side}
          image={images.get(slot.page.id)}
        />
      ))}
    </div>
  )
}

function PageView({
  slot,
  side,
  image,
}: {
  slot: PageSlot
  /** 2 枚並べるときの置き場所。1 枚ずつのときは undefined */
  side: PageSlot['side'] | undefined
  image: PageImage | undefined
}) {
  const label = slotLabel(slot)
  return (
    <figure className={styles.page} data-side={side} aria-label={label}>
      {image?.url && <img src={image.url} alt={label} className={styles.image} />}
      {image?.error && (
        <Typography tone="alert" role="alert" className={styles.message}>
          {image.error}
        </Typography>
      )}
      {lacksArt(slot.page) && (
        <Typography as="figcaption" variant="caption" className={styles.noArt}>
          {m.web_reader_no_art()}
        </Typography>
      )}
    </figure>
  )
}

/** 描いたページの絵。描けなければ error に理由を入れる */
interface PageImage {
  url?: string
  error?: string
}

interface Drawn extends PageImage {
  /** 描いたときの入力。どれかが変わったら描き直す */
  page: Page
  settings: Project['settings']
  characters: Project['characters']
}

/**
 * episode のページを order の順に 1 枚ずつ描き、object URL にして返す。order が変われば次に描くページも変わる。
 * ページかプロジェクトの設定・キャラクターが変われば描き直し、描き上がるまでは前の絵を出しておく。
 * URL は差し替えとアンマウントで解放する
 */
function usePageImages(
  project: Project,
  episode: Episode,
  order: readonly ID[],
  loadAsset: RenderContext['loadAsset'],
): ReadonlyMap<ID, PageImage> {
  const [drawn, setDrawn] = useState<ReadonlyMap<ID, Drawn>>(() => new Map())
  const busy = useRef(false)
  const mounted = useRef(true)
  const urls = useRef(new Set<string>())
  const released = useRef(false)

  useEffect(() => {
    mounted.current = true
    // StrictMode は cleanup の後に effect をもう一度走らせる。解放した URL を出さないよう描き直す
    if (released.current) {
      released.current = false
      setDrawn(new Map())
    }
    return () => {
      mounted.current = false
      for (const url of urls.current) URL.revokeObjectURL(url)
      urls.current.clear()
      released.current = true
    }
  }, [])

  useEffect(() => {
    if (busy.current) return
    const { settings, characters } = project
    const pages = new Map(episode.pages.map((p) => [p.id, p]))
    const target = order
      .map((id) => pages.get(id))
      .find((page) => {
        if (!page) return false
        const d = drawn.get(page.id)
        return !d || d.page !== page || d.settings !== settings || d.characters !== characters
      })
    if (!target) return
    const old = drawn.get(target.id)
    busy.current = true
    const finish = (image: PageImage) => {
      busy.current = false
      if (!mounted.current) {
        if (image.url) URL.revokeObjectURL(image.url)
        return
      }
      if (image.url) urls.current.add(image.url)
      if (old?.url && image.url) {
        URL.revokeObjectURL(old.url)
        urls.current.delete(old.url)
      }
      // 描き直しに失敗したときは前の絵を残し、理由だけ出す
      const url = image.url ?? old?.url
      setDrawn((prev) =>
        new Map(prev).set(target.id, {
          page: target,
          settings,
          characters,
          ...(url !== undefined && { url }),
          ...(image.error !== undefined && { error: image.error }),
        }),
      )
    }
    void collectExportJob(project, episode.id, [target.id], 'png', readOpts, loadAsset)
      .then((job) => pageExporter.run(job))
      .then(
        (blob) => finish({ url: URL.createObjectURL(blob) }),
        (e: unknown) => finish({ error: errorMessage(e) }),
      )
  }, [project, episode, order, drawn, loadAsset])

  return drawn
}
