// @vitest-environment jsdom
import type { Selection } from '@manga/editor-canvas'
import { getLocale, m } from '@manga/i18n'
import {
  addCommentPatch,
  type CommentTarget,
  type CommentThread,
  commentTarget,
  type ID,
  type Page,
  type Patch,
  reopenCommentPatch,
  replyCommentPatch,
  resolveCommentPatch,
} from '@manga/schema'
import { Button, Checkbox, TextArea, Typography, XStack, YStack } from '@manga/ui'
import { useState } from 'react'
import type { AuthUser } from './auth'
import styles from './comment-panel.module.css'
import { errorMessage } from './route-error'
import type { ProjectRole } from './sharing'

interface CommentPanelProps {
  page: Page
  /**
   * 書き込みに残す、今のユーザー。表示名をまだ決めていなければ「名前未設定」で残す。
   * null（未ログイン）なら読むだけにし、ログインを促す
   */
  user: Pick<AuthUser, 'id' | 'name'> | null
  /** viewer では入力欄と操作のボタンを出さない */
  role: ProjectRole
  /** エディタで選択中の要素。新しい指摘のひも付け先になる */
  selection: Selection
  /** ページを根にした Patch を当てる。当てられなければ throw する */
  onApply(patch: Patch): void
  /** 指摘のひも付け先を選んだとき、その要素を選択させる。ページへの指摘なら null */
  onSelectTarget(selection: Selection): void
}

/**
 * 選択中の要素から、新しい指摘のひも付け先を決める。焦点と動きの線はそれを含むコマにひも付ける。
 * 選択が無いか、選択した要素がもうページに無ければページ
 */
function selectionTarget(page: Page, selection: Selection): CommentTarget {
  if (selection === null) return { kind: 'page' }
  for (const panel of page.panels) {
    if (selection.kind === 'panel' && panel.id === selection.id) {
      return { kind: 'panel', panelId: panel.id }
    }
    if (selection.kind === 'bubble' && panel.bubbles.some((b) => b.id === selection.id)) {
      return { kind: 'bubble', panelId: panel.id, bubbleId: selection.id }
    }
    if (
      (selection.kind === 'focus' && panel.focusPoints.some((f) => f.id === selection.id)) ||
      (selection.kind === 'vector' && panel.vectors.some((v) => v.id === selection.id))
    ) {
      return { kind: 'panel', panelId: panel.id }
    }
  }
  return { kind: 'page' }
}

/** ひも付け先の名前。コマは読む順の番号で出す */
function targetLabel(page: Page, target: CommentTarget): string {
  if (target.kind === 'bubble') return m.web_comments_target_bubble()
  if (target.kind === 'panel') {
    const panel = page.panels.find((p) => p.id === target.panelId)
    if (panel) return m.web_comments_target_panel({ n: panel.order })
  }
  return m.web_comments_target_page()
}

const targetSelection = (target: CommentTarget): Selection => {
  if (target.kind === 'panel') return { kind: 'panel', id: target.panelId }
  if (target.kind === 'bubble') return { kind: 'bubble', id: target.bubbleId }
  return null
}

const newestFirst = (a: CommentThread, b: CommentThread) =>
  Date.parse(b.createdAt) - Date.parse(a.createdAt)

const formatDate = (iso: string) => new Date(iso).toLocaleString(getLocale())

/**
 * ページの赤入れ。未対応の指摘を新しい順に並べ、対応済みは「対応済みを表示」で足す。
 * 書き込み（指摘・返信・対応済み・再オープン）は赤入れの Patch を onApply で当て、当てられなければ理由を出す
 */
export function CommentPanel(props: CommentPanelProps) {
  const { page, user, role, selection, onApply, onSelectTarget } = props
  const canWrite = role !== 'viewer' && user !== null
  const [showResolved, setShowResolved] = useState(false)
  const [error, setError] = useState<string>()

  /** patch を当て、当てられたら true。空の Patch は当てない */
  const apply = (patch: Patch): boolean => {
    if (patch.length === 0) return false
    try {
      onApply(patch)
      setError(undefined)
      return true
    } catch (e) {
      setError(errorMessage(e))
      return false
    }
  }

  const threads = page.comments ?? []
  const open = threads.filter((t) => t.resolvedAt === undefined).sort(newestFirst)
  const resolved = threads.filter((t) => t.resolvedAt !== undefined).sort(newestFirst)
  // 未ログインでは書けないので、author と resolvedBy は書くときにしか使わない
  const author = {
    id: user?.id ?? '',
    name: user?.name.trim() || m.web_comments_unnamed_author(),
  }
  const now = () => new Date().toISOString()

  return (
    <YStack as="section" className={styles.panel} aria-label={m.web_comments_title()}>
      <XStack justify="between" wrap>
        <Typography as="h2" variant="subheading">
          {m.web_comments_title()}
        </Typography>
        <Typography as="span" variant="caption" tone="muted">
          {m.web_comments_open_count({ count: open.length })}
        </Typography>
      </XStack>
      {user === null && role !== 'viewer' && (
        <Typography tone="muted">{m.web_comments_sign_in_to_write()}</Typography>
      )}
      {canWrite && (
        <NewComment
          targetName={targetLabel(page, selectionTarget(page, selection))}
          onSubmit={(body) =>
            apply(
              addCommentPatch(page, selectionTarget(page, selection), { body, author, at: now() }),
            )
          }
        />
      )}
      {error !== undefined && (
        <Typography role="alert" tone="alert">
          {error}
        </Typography>
      )}
      <ThreadList
        threads={open}
        page={page}
        canWrite={canWrite}
        onSelectTarget={onSelectTarget}
        onReply={(id, body) => apply(replyCommentPatch(page, id, { body, author, at: now() }))}
        onToggle={(id) => apply(resolveCommentPatch(page, id, author.id, now()))}
      />
      {resolved.length > 0 && (
        <Checkbox
          label={m.web_comments_show_resolved()}
          checked={showResolved}
          onChange={(e) => setShowResolved(e.currentTarget.checked)}
        />
      )}
      {showResolved && (
        <ThreadList
          threads={resolved}
          page={page}
          canWrite={canWrite}
          onSelectTarget={onSelectTarget}
          onToggle={(id) => apply(reopenCommentPatch(page, id))}
        />
      )}
    </YStack>
  )
}

function NewComment({
  targetName,
  onSubmit,
}: {
  /** 書いた指摘がひも付く先の名前 */
  targetName: string
  onSubmit(body: string): boolean
}) {
  const [body, setBody] = useState('')
  return (
    <YStack
      as="form"
      gap={4}
      onSubmit={(e) => {
        e.preventDefault()
        if (onSubmit(body)) setBody('')
      }}
    >
      <TextArea
        label={m.web_comments_write()}
        hint={targetName}
        rows={3}
        value={body}
        onChange={(e) => setBody(e.currentTarget.value)}
      />
      <XStack justify="end">
        <Button type="submit" size="small" variant="primary" disabled={body.trim() === ''}>
          {m.web_comments_write()}
        </Button>
      </XStack>
    </YStack>
  )
}

interface ThreadListProps {
  threads: CommentThread[]
  page: Page
  canWrite: boolean
  onSelectTarget(selection: Selection): void
  /** 返信を書く。渡さなければ返信欄を出さない */
  onReply?(threadId: ID, body: string): boolean
  /** 未対応なら対応済みに、対応済みなら未対応に戻す */
  onToggle(threadId: ID): boolean
}

function ThreadList({ threads, ...rest }: ThreadListProps) {
  if (threads.length === 0) return null
  return (
    <YStack as="ul" className={styles.threads}>
      {threads.map((thread) => (
        <Thread key={thread.id} thread={thread} {...rest} />
      ))}
    </YStack>
  )
}

function Thread({
  thread,
  page,
  canWrite,
  onSelectTarget,
  onReply,
  onToggle,
}: Omit<ThreadListProps, 'threads'> & { thread: CommentThread }) {
  const [reply, setReply] = useState('')
  const target = commentTarget(page, thread)
  const gone = thread.target.kind !== 'page' && target.kind === 'page'
  const resolved = thread.resolvedAt !== undefined
  return (
    <YStack
      as="li"
      gap={6}
      className={styles.thread}
      data-comment-thread={thread.id}
      data-resolved={resolved || undefined}
    >
      <XStack wrap gap={6}>
        <Button
          size="small"
          variant="ghost"
          onClick={() => onSelectTarget(targetSelection(target))}
        >
          {targetLabel(page, target)}
        </Button>
        {gone && (
          <Typography as="span" variant="caption" tone="muted">
            {m.web_comments_target_gone()}
          </Typography>
        )}
      </XStack>
      <Entry name={thread.authorName} at={thread.createdAt} body={thread.body} />
      {thread.replies.length > 0 && (
        <YStack as="ul" gap={6} className={styles.replies}>
          {thread.replies.map((r) => (
            <li key={r.id}>
              <Entry name={r.authorName} at={r.createdAt} body={r.body} />
            </li>
          ))}
        </YStack>
      )}
      {canWrite && onReply && (
        <YStack
          as="form"
          gap={4}
          onSubmit={(e) => {
            e.preventDefault()
            if (onReply(thread.id, reply)) setReply('')
          }}
        >
          <TextArea
            label={m.web_comments_reply()}
            hideLabel
            rows={2}
            value={reply}
            onChange={(e) => setReply(e.currentTarget.value)}
          />
          <XStack justify="end">
            <Button type="submit" size="small" disabled={reply.trim() === ''}>
              {m.web_comments_reply()}
            </Button>
          </XStack>
        </YStack>
      )}
      {canWrite && (
        <XStack justify="end">
          <Button size="small" onClick={() => onToggle(thread.id)}>
            {resolved ? m.web_comments_reopen() : m.web_comments_resolve()}
          </Button>
        </XStack>
      )}
    </YStack>
  )
}

function Entry({ name, at, body }: { name: string; at: string; body: string }) {
  return (
    <YStack gap={2}>
      <XStack wrap gap={6}>
        <Typography as="span" variant="label">
          {name}
        </Typography>
        <Typography as="span" variant="caption" tone="muted">
          <time dateTime={at}>{formatDate(at)}</time>
        </Typography>
      </XStack>
      <Typography className={styles.body}>{body}</Typography>
    </YStack>
  )
}

if (import.meta.vitest) {
  const { afterEach, describe, expect, test, vi } = import.meta.vitest
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { applyPatches, enablePatches, produce } = await import('immer')
  const { PageSchema } = await import('@manga/schema')
  const { toImmerPatch } = await import('./store/json-patch')

  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  enablePatches()

  const alice = { id: 'usr_a', name: 'アリス' }
  const bob = { id: 'usr_b', name: 'ボブ' }

  const panel = (id: string, order: number): Page['panels'][number] => ({
    id,
    order,
    rect: { x: 0, y: (order - 1) * 0.5, w: 1, h: 0.5 },
    bubbles: [],
    arts: [],
    focusPoints: [],
    vectors: [],
  })

  const basePage = (comments?: CommentThread[]): Page => {
    const first = panel('pn_1', 1)
    first.bubbles.push({
      id: 'bb_1',
      order: 1,
      text: 't',
      shape: 'normal',
      pos: { x: 0.5, y: 0.5 },
      size: { w: 0.2, h: 0.2 },
    })
    const page: Page = { id: 'pg', scribbles: [], panels: [first, panel('pn_2', 2)] }
    return comments ? { ...page, comments } : page
  }

  const thread = (id: string, extra: Partial<CommentThread> = {}): CommentThread => ({
    id,
    target: { kind: 'page' },
    authorId: alice.id,
    authorName: alice.name,
    createdAt: '2026-11-30T00:00:00.000Z',
    body: `本文 ${id}`,
    replies: [],
    ...extra,
  })

  /** store と同じくページ root 基準の Patch を 1 操作ずつ当て、スキーマで確かめる */
  const applyPage = (page: Page, patch: Patch): Page =>
    PageSchema.parse(
      produce(page, (draft) => {
        for (const op of patch) applyPatches(draft, [toImmerPatch(draft, op)])
      }),
    )

  interface HarnessProps extends Partial<Omit<CommentPanelProps, 'page'>> {
    initial: Page
    /** 当てた後のページを受け取る */
    onPage?(page: Page): void
  }

  /** onApply で受けた Patch をページに当てて描き直す、エディタの代わり */
  function Harness({ initial, onPage, onApply, ...rest }: HarnessProps) {
    const [page, setPage] = useState(initial)
    const defaults = {
      user: alice,
      role: 'editor',
      selection: null,
      onSelectTarget: () => {},
    } satisfies Omit<CommentPanelProps, 'page' | 'onApply'>
    return (
      <CommentPanel
        page={page}
        {...defaults}
        {...rest}
        onApply={(patch) => {
          onApply?.(patch)
          const next = applyPage(page, patch)
          onPage?.(next)
          setPage(next)
        }}
      />
    )
  }

  const roots: ReturnType<typeof createRoot>[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount())
    document.body.replaceChildren()
  })

  const render = async (props: HarnessProps) => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    await act(async () => root.render(<Harness {...props} />))
    return container
  }

  const must = <T,>(value: T | null | undefined): T => {
    if (value === null || value === undefined) throw new Error('missing')
    return value
  }

  const buttons = (scope: ParentNode, name: string) =>
    [...scope.querySelectorAll('button')].filter((b) => b.textContent === name)
  const button = (scope: ParentNode, name: string) => must(buttons(scope, name)[0])
  const threadItems = (container: HTMLElement) => [
    ...container.querySelectorAll<HTMLElement>('[data-comment-thread]'),
  ]
  const threadWith = (container: HTMLElement, text: string) =>
    must(threadItems(container).find((li) => li.textContent?.includes(text)))
  const writeArea = (container: HTMLElement) =>
    must(
      [...container.querySelectorAll('label')]
        .find((l) => l.firstElementChild?.textContent === m.web_comments_write())
        ?.querySelector('textarea'),
    )
  const replyArea = (scope: ParentNode) =>
    must(
      scope.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${m.web_comments_reply()}"]`),
    )
  const showResolved = (container: HTMLElement) =>
    must(
      [...container.querySelectorAll('label')]
        .find((l) => l.textContent === m.web_comments_show_resolved())
        ?.querySelector('input'),
    )

  /** React が拾う形で入力欄の値を変える */
  const type = (area: HTMLTextAreaElement, value: string) =>
    act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      must(set).call(area, value)
      area.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const click = (el: HTMLElement) => act(async () => el.click())

  describe('selectionTarget', () => {
    test('ties a comment to the selected panel or bubble, else to the page', () => {
      const page = basePage()
      page.panels[1]?.focusPoints.push({ id: 'fp_1' } as never)
      expect(selectionTarget(page, null)).toEqual({ kind: 'page' })
      expect(selectionTarget(page, { kind: 'panel', id: 'pn_2' })).toEqual({
        kind: 'panel',
        panelId: 'pn_2',
      })
      expect(selectionTarget(page, { kind: 'bubble', id: 'bb_1' })).toEqual({
        kind: 'bubble',
        panelId: 'pn_1',
        bubbleId: 'bb_1',
      })
      expect(selectionTarget(page, { kind: 'focus', id: 'fp_1' })).toEqual({
        kind: 'panel',
        panelId: 'pn_2',
      })
      expect(selectionTarget(page, { kind: 'panel', id: 'pn_x' })).toEqual({ kind: 'page' })
      expect(selectionTarget(page, { kind: 'bubble', id: 'bb_x' })).toEqual({ kind: 'page' })
    })
  })

  describe('CommentPanel', () => {
    test('writes, replies, resolves and reopens a comment', async () => {
      let page = basePage()
      const container = await render({
        initial: page,
        selection: { kind: 'panel', id: 'pn_2' },
        onPage: (next) => {
          page = next
        },
      })
      expect(container.textContent).toContain(m.web_comments_open_count({ count: 0 }))

      const write = writeArea(container)
      expect(button(container, m.web_comments_write()).disabled).toBe(true)
      await type(write, '  ここを大きく  ')
      await click(button(container, m.web_comments_write()))
      expect(write.value).toBe('')
      expect(page.comments).toEqual([
        expect.objectContaining({
          target: { kind: 'panel', panelId: 'pn_2' },
          authorId: alice.id,
          authorName: alice.name,
          body: 'ここを大きく',
        }),
      ])
      let item = threadWith(container, 'ここを大きく')
      expect(item.textContent).toContain(m.web_comments_target_panel({ n: 2 }))
      expect(item.textContent).toContain(alice.name)
      expect(must(item.querySelector('time')).dateTime).toBe(page.comments?.[0]?.createdAt)
      expect(container.textContent).toContain(m.web_comments_open_count({ count: 1 }))

      await type(replyArea(item), '直しました')
      await click(button(item, m.web_comments_reply()))
      expect(page.comments?.[0]?.replies).toEqual([
        expect.objectContaining({ authorId: alice.id, authorName: alice.name, body: '直しました' }),
      ])
      item = threadWith(container, 'ここを大きく')
      expect(item.textContent).toContain('直しました')

      await click(button(item, m.web_comments_resolve()))
      expect(page.comments?.[0]).toMatchObject({ resolvedBy: alice.id })
      expect(threadItems(container)).toHaveLength(0)
      expect(container.textContent).toContain(m.web_comments_open_count({ count: 0 }))

      await click(showResolved(container))
      item = threadWith(container, 'ここを大きく')
      expect(item.dataset.resolved).toBe('true')
      expect(item.textContent).toContain('直しました')
      expect(item.querySelector('textarea')).toBeNull()

      await click(button(item, m.web_comments_reopen()))
      expect(page.comments?.[0]).not.toHaveProperty('resolvedAt')
      expect(page.comments?.[0]).not.toHaveProperty('resolvedBy')
      expect(threadItems(container)).toHaveLength(1)
      expect(buttons(container, m.web_comments_resolve())).toHaveLength(1)
    })

    test('ties a new comment to the page without a selection and to a selected bubble', async () => {
      let page = basePage()
      const onPage = (next: Page) => {
        page = next
      }
      const container = await render({ initial: page, onPage })
      await type(writeArea(container), 'ページ全体')
      await click(button(container, m.web_comments_write()))
      expect(page.comments?.[0]?.target).toEqual({ kind: 'page' })

      const bubble = await render({
        initial: page,
        selection: { kind: 'bubble', id: 'bb_1' },
        onPage,
      })
      await type(writeArea(bubble), 'セリフ')
      await click(button(bubble, m.web_comments_write()))
      expect(page.comments?.[1]?.target).toEqual({
        kind: 'bubble',
        panelId: 'pn_1',
        bubbleId: 'bb_1',
      })
      expect(threadWith(bubble, 'セリフ').textContent).toContain(m.web_comments_target_bubble())
    })

    test('lists open comments newest first and keeps resolved ones behind the toggle', async () => {
      const container = await render({
        initial: basePage([
          thread('cm_old', { createdAt: '2026-11-29T00:00:00Z' }),
          thread('cm_done', { resolvedAt: '2026-11-30T03:00:00Z', resolvedBy: bob.id }),
          thread('cm_new', { createdAt: '2026-11-30T02:00:00.000Z' }),
        ]),
      })
      expect(threadItems(container).map((li) => li.dataset.commentThread)).toEqual([
        'cm_new',
        'cm_old',
      ])
      expect(container.textContent).not.toContain('本文 cm_done')
      await click(showResolved(container))
      expect(threadItems(container).map((li) => li.dataset.commentThread)).toEqual([
        'cm_new',
        'cm_old',
        'cm_done',
      ])
    })

    test('lets a viewer read but not write', async () => {
      const onApply = vi.fn()
      const container = await render({
        initial: basePage([
          thread('cm_1', {
            replies: [
              {
                id: 'cr_1',
                authorId: bob.id,
                authorName: bob.name,
                createdAt: '2026-11-30T01:00:00.000Z',
                body: '返信の本文',
              },
            ],
          }),
          thread('cm_2', { resolvedAt: '2026-11-30T03:00:00Z', resolvedBy: bob.id }),
        ]),
        role: 'viewer',
        onApply,
      })
      expect(container.textContent).toContain('本文 cm_1')
      expect(container.textContent).toContain('返信の本文')
      expect(container.textContent).toContain(bob.name)
      expect(container.querySelector('textarea')).toBeNull()
      expect(buttons(container, m.web_comments_write())).toHaveLength(0)
      expect(buttons(container, m.web_comments_reply())).toHaveLength(0)
      expect(buttons(container, m.web_comments_resolve())).toHaveLength(0)

      await click(showResolved(container))
      expect(container.textContent).toContain('本文 cm_2')
      expect(buttons(container, m.web_comments_reopen())).toHaveLength(0)
      expect(onApply).not.toHaveBeenCalled()
    })

    test('asks a signed-out user to sign in and lets them only read', async () => {
      const onApply = vi.fn()
      const container = await render({
        initial: basePage([thread('cm_1')]),
        user: null,
        onApply,
      })
      expect(container.textContent).toContain(m.web_comments_sign_in_to_write())
      expect(container.textContent).toContain('本文 cm_1')
      expect(container.querySelector('textarea')).toBeNull()
      expect(buttons(container, m.web_comments_resolve())).toHaveLength(0)
      expect(onApply).not.toHaveBeenCalled()

      const viewer = await render({ initial: basePage(), user: null, role: 'viewer' })
      expect(viewer.textContent).not.toContain(m.web_comments_sign_in_to_write())
    })

    test('records a user without a display name as unnamed', async () => {
      let page = basePage()
      const container = await render({
        initial: page,
        user: { id: 'usr_c', name: ' ' },
        onPage: (next) => {
          page = next
        },
      })
      await type(writeArea(container), '名前なし')
      await click(button(container, m.web_comments_write()))
      expect(page.comments?.[0]).toMatchObject({
        authorId: 'usr_c',
        authorName: m.web_comments_unnamed_author(),
      })
    })

    test('shows a comment whose target is gone as a comment on the page', async () => {
      const onSelectTarget = vi.fn()
      const container = await render({
        initial: basePage([
          thread('cm_gone', { target: { kind: 'panel', panelId: 'pn_x' } }),
          thread('cm_page'),
          thread('cm_bubble', { target: { kind: 'bubble', panelId: 'pn_2', bubbleId: 'bb_1' } }),
        ]),
        onSelectTarget,
      })
      const gone = threadWith(container, '本文 cm_gone')
      expect(gone.textContent).toContain(m.web_comments_target_page())
      expect(gone.textContent).toContain(m.web_comments_target_gone())
      expect(threadWith(container, '本文 cm_page').textContent).not.toContain(
        m.web_comments_target_gone(),
      )

      await click(button(gone, m.web_comments_target_page()))
      expect(onSelectTarget).toHaveBeenLastCalledWith(null)
      const bubble = threadWith(container, '本文 cm_bubble')
      expect(bubble.textContent).not.toContain(m.web_comments_target_gone())
      await click(button(bubble, m.web_comments_target_bubble()))
      expect(onSelectTarget).toHaveBeenLastCalledWith({ kind: 'bubble', id: 'bb_1' })
    })

    test('keeps the text and says why when the patch is refused', async () => {
      const container = await render({
        initial: basePage(),
        onApply: () => {
          throw new Error('refused')
        },
      })
      const write = writeArea(container)
      await type(write, '残る')
      await click(button(container, m.web_comments_write()))
      expect(write.value).toBe('残る')
      expect(must(container.querySelector('[role="alert"]')).textContent).toContain('refused')
      expect(threadItems(container)).toHaveLength(0)
    })
  })
}
