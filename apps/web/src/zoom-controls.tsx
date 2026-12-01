import type { CanvasViewport } from '@manga/editor-canvas'
import { m } from '@manga/i18n'
import { Button, IconButton, XStack } from '@manga/ui'
import { useEffect } from 'react'
import { Icon, MOD } from './history-buttons'
import { isEditable } from './use-undo-shortcuts'
import styles from './zoom-controls.module.css'

/** ボタンとキー 1 回分のズーム */
const ZOOM_STEP = 1.25

/**
 * キャンバスの隅に重ねる、今の倍率と拡大・縮小・全体表示のボタン。倍率のボタンを押しても全体表示に戻る。
 * キーは useZoomShortcuts が受けるので、ここではヒントに出すだけ
 */
export function ZoomControls({ viewport }: { viewport: CanvasViewport }) {
  return (
    <XStack
      gap={2}
      align="center"
      role="group"
      aria-label={m.web_zoom()}
      className={styles.controls}
    >
      <IconButton
        size="small"
        label={m.web_zoom_out({ shortcut: `${MOD}-` })}
        aria-keyshortcuts="Meta+- Control+-"
        onClick={() => viewport.zoomBy(1 / ZOOM_STEP)}
      >
        <Icon>
          <path d="M5 12h14" />
        </Icon>
      </IconButton>
      <Button
        size="small"
        variant="ghost"
        className={styles.level}
        title={m.web_zoom_fit({ shortcut: `${MOD}0` })}
        aria-label={m.web_zoom_level_fit({ percent: Math.round(viewport.zoom * 100) })}
        aria-keyshortcuts="Meta+0 Control+0"
        onClick={viewport.fit}
      >
        {Math.round(viewport.zoom * 100)}%
      </Button>
      <IconButton
        size="small"
        label={m.web_zoom_in({ shortcut: `${MOD}+` })}
        aria-keyshortcuts="Meta+= Control+="
        onClick={() => viewport.zoomBy(ZOOM_STEP)}
      >
        <Icon>
          <path d="M5 12h14" />
          <path d="M12 5v14" />
        </Icon>
      </IconButton>
    </XStack>
  )
}

/**
 * Cmd / Ctrl + `=`（`+`）で拡大、`-` で縮小、`0` で全体表示。ブラウザの画面ズームより先に取り、キャンバスだけを拡大する。
 * 入力欄とダイアログの中ではブラウザに任せる
 */
export function useZoomShortcuts(viewport: CanvasViewport | null): void {
  useEffect(() => {
    if (!viewport) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || isEditable(e.target)) return
      if (e.target instanceof Element && e.target.closest('dialog')) return
      // Shift の有無やキー配列で key が変わるので、`=` と `+` のどちらも拡大にする
      const run =
        e.key === '=' || e.key === '+'
          ? () => viewport.zoomBy(ZOOM_STEP)
          : e.key === '-'
            ? () => viewport.zoomBy(1 / ZOOM_STEP)
            : e.key === '0'
              ? viewport.fit
              : null
      if (!run) return
      e.preventDefault()
      run()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [viewport])
}
