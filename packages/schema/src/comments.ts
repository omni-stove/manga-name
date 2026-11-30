import { newId } from './id'
import type { Patch } from './patch'
import {
  type CommentReply,
  type CommentTarget,
  type CommentThread,
  type ID,
  type ISODate,
  type Page,
  PageSchema,
} from './project'

/** 赤入れを書く人。name は書いたときの表示名としてそのまま残す */
export interface CommentAuthor {
  id: ID
  name: string
}

/** 指摘か返信を書くときの入力。本文の前後の空白は落とす。id を省くと newId で振る */
export interface CommentInput {
  body: string
  author: CommentAuthor
  at: ISODate
  id?: ID
}

const threadIndex = (page: Page, threadId: ID) =>
  page.comments?.findIndex((t) => t.id === threadId) ?? -1

/** ページの未対応（resolvedAt の無い）指摘の数 */
export function openCommentCount(page: Pick<Page, 'comments'>): number {
  return page.comments?.filter((t) => t.resolvedAt === undefined).length ?? 0
}

/**
 * thread のひも付け先。指すコマやフキダシがページから消えていればページへの指摘として返す。
 * フキダシはコマの間で移されても辿れるよう、bubbleId だけでページ中を探し、見つかったコマの id を panelId にする
 */
export function commentTarget(page: Page, thread: Pick<CommentThread, 'target'>): CommentTarget {
  const { target } = thread
  if (target.kind === 'panel') {
    return page.panels.some((p) => p.id === target.panelId) ? target : { kind: 'page' }
  }
  if (target.kind === 'bubble') {
    const panel = page.panels.find((p) => p.bubbles.some((b) => b.id === target.bubbleId))
    return panel ? { ...target, panelId: panel.id } : { kind: 'page' }
  }
  return target
}

/**
 * target への指摘を足す Patch。ページ root 基準。comments が無いページには配列ごと足す。
 * 本文が空白だけなら空
 */
export function addCommentPatch(page: Page, target: CommentTarget, input: CommentInput): Patch {
  const body = input.body.trim()
  if (body === '') return []
  const thread: CommentThread = {
    id: input.id ?? newId(),
    target,
    authorId: input.author.id,
    authorName: input.author.name,
    createdAt: input.at,
    body,
    replies: [],
  }
  return page.comments
    ? [{ op: 'add', path: '/comments/-', value: thread }]
    : [{ op: 'add', path: '/comments', value: [thread] }]
}

/** 指摘 threadId に返信を足す Patch。ページ root 基準。指摘が無いか本文が空白だけなら空 */
export function replyCommentPatch(page: Page, threadId: ID, input: CommentInput): Patch {
  const index = threadIndex(page, threadId)
  const body = input.body.trim()
  if (index < 0 || body === '') return []
  const reply: CommentReply = {
    id: input.id ?? newId(),
    authorId: input.author.id,
    authorName: input.author.name,
    createdAt: input.at,
    body,
  }
  return [{ op: 'add', path: `/comments/${index}/replies/-`, value: reply }]
}

/**
 * 指摘 threadId を、ユーザー by が at に対応済みにした Patch。ページ root 基準。
 * 指摘が無いか、もう対応済みなら空
 */
export function resolveCommentPatch(page: Page, threadId: ID, by: ID, at: ISODate): Patch {
  const index = threadIndex(page, threadId)
  if (index < 0 || page.comments?.[index]?.resolvedAt !== undefined) return []
  return [
    { op: 'add', path: `/comments/${index}/resolvedAt`, value: at },
    { op: 'add', path: `/comments/${index}/resolvedBy`, value: by },
  ]
}

/** 対応済みの指摘 threadId を未対応に戻す Patch。ページ root 基準。指摘が無いか未対応なら空 */
export function reopenCommentPatch(page: Page, threadId: ID): Patch {
  const index = threadIndex(page, threadId)
  const thread = page.comments?.[index]
  if (!thread) return []
  const patch: Patch = []
  if (thread.resolvedAt !== undefined) {
    patch.push({ op: 'remove', path: `/comments/${index}/resolvedAt` })
  }
  if (thread.resolvedBy !== undefined) {
    patch.push({ op: 'remove', path: `/comments/${index}/resolvedBy` })
  }
  return patch
}

if (import.meta.vitest) {
  const { describe, expect, test } = import.meta.vitest

  const alice = { id: 'usr_a', name: 'アリス' }
  const bob = { id: 'usr_b', name: 'ボブ' }
  const at = '2026-11-30T00:00:00.000Z'
  const later = '2026-11-30T01:00:00.000Z'

  const panel = (id: string, y: number): Page['panels'][number] => ({
    id,
    order: y === 0 ? 1 : 2,
    rect: { x: 0, y, w: 1, h: 0.5 },
    bubbles: [],
    arts: [],
    focusPoints: [],
    vectors: [],
  })

  const basePage = (): Page => {
    const first = panel('pn_1', 0)
    first.bubbles.push({
      id: 'bb_1',
      order: 1,
      text: 't',
      shape: 'normal',
      pos: { x: 0.5, y: 0.5 },
      size: { w: 0.2, h: 0.2 },
    })
    return { id: 'pg', scribbles: [], panels: [first, panel('pn_2', 0.5)] }
  }

  const thread = (id: string, extra: Partial<CommentThread> = {}): CommentThread => ({
    id,
    target: { kind: 'page' },
    authorId: alice.id,
    authorName: alice.name,
    createdAt: at,
    body: 'b',
    replies: [],
    ...extra,
  })

  /** Patch をページ root 基準で当て、PageSchema で検証して返す。add と remove だけを扱う */
  const apply = (page: Page, patch: Patch): Page => {
    const next: unknown = structuredClone(page)
    for (const op of patch) {
      const keys = op.path.split('/').slice(1)
      const last = keys.pop() ?? ''
      let parent = next
      for (const key of keys) parent = (parent as Record<string, unknown>)[key]
      if (Array.isArray(parent)) {
        const index = last === '-' ? parent.length : Number(last)
        if (op.op === 'remove') parent.splice(index, 1)
        else parent.splice(index, 0, op.value)
      } else if (op.op === 'remove') {
        Reflect.deleteProperty(parent as object, last)
      } else {
        ;(parent as Record<string, unknown>)[last] = op.value
      }
    }
    return PageSchema.parse(next)
  }

  describe('openCommentCount', () => {
    test('counts the threads that are not resolved', () => {
      expect(openCommentCount(basePage())).toBe(0)
      const comments = [
        thread('cm_1'),
        thread('cm_2', { resolvedAt: later, resolvedBy: bob.id }),
        thread('cm_3'),
      ]
      expect(openCommentCount({ ...basePage(), comments })).toBe(2)
    })
  })

  describe('commentTarget', () => {
    test('keeps a target that still exists', () => {
      const page = basePage()
      const panelTarget = { kind: 'panel', panelId: 'pn_2' } as const
      const bubbleTarget = { kind: 'bubble', panelId: 'pn_1', bubbleId: 'bb_1' } as const
      expect(commentTarget(page, { target: { kind: 'page' } })).toEqual({ kind: 'page' })
      expect(commentTarget(page, { target: panelTarget })).toEqual(panelTarget)
      expect(commentTarget(page, { target: bubbleTarget })).toEqual(bubbleTarget)
    })

    test('follows a bubble moved to another panel', () => {
      const target = { kind: 'bubble', panelId: 'pn_2', bubbleId: 'bb_1' } as const
      expect(commentTarget(basePage(), { target })).toEqual({ ...target, panelId: 'pn_1' })
    })

    test('falls back to the page when the panel or the bubble is gone', () => {
      const page = basePage()
      const panelGone = { kind: 'panel', panelId: 'pn_x' } as const
      const bubbleGone = { kind: 'bubble', panelId: 'pn_1', bubbleId: 'bb_x' } as const
      expect(commentTarget(page, { target: panelGone })).toEqual({ kind: 'page' })
      expect(commentTarget(page, { target: bubbleGone })).toEqual({ kind: 'page' })
    })
  })

  describe('addCommentPatch', () => {
    test('adds the comments array to a page without comments', () => {
      const page = basePage()
      const target = { kind: 'panel', panelId: 'pn_1' } as const
      const input = { body: ' 大きく ', author: alice, at, id: 'cm' }
      const patch = addCommentPatch(page, target, input)
      expect(patch).toEqual([
        { op: 'add', path: '/comments', value: [{ ...thread('cm'), target, body: '大きく' }] },
      ])
      expect(apply(page, patch).comments).toHaveLength(1)
    })

    test('appends to the existing comments with a fresh id when none is given', () => {
      const page = { ...basePage(), comments: [thread('cm_1')] }
      const patch = addCommentPatch(page, { kind: 'page' }, { body: 'b', author: bob, at })
      expect(patch).toMatchObject([{ op: 'add', path: '/comments/-' }])
      const comments = apply(page, patch).comments ?? []
      expect(comments).toHaveLength(2)
      expect(comments[1]).toMatchObject({ authorId: bob.id, authorName: bob.name, replies: [] })
      expect(comments[1]?.id).not.toBe('cm_1')
    })

    test('is empty for a blank body', () => {
      const input = { body: ' \n', author: alice, at }
      expect(addCommentPatch(basePage(), { kind: 'page' }, input)).toEqual([])
    })
  })

  describe('replyCommentPatch', () => {
    test('appends a reply to the thread', () => {
      const page = { ...basePage(), comments: [thread('cm_1'), thread('cm_2')] }
      const input = { body: '直した', author: bob, at: later, id: 'cr' }
      const patch = replyCommentPatch(page, 'cm_2', input)
      const reply = { id: 'cr', authorId: bob.id, authorName: bob.name, createdAt: later }
      expect(patch).toEqual([
        { op: 'add', path: '/comments/1/replies/-', value: { ...reply, body: '直した' } },
      ])
      expect(apply(page, patch).comments?.[1]?.replies).toHaveLength(1)
    })

    test('is empty for a missing thread or a blank body', () => {
      const page = { ...basePage(), comments: [thread('cm_1')] }
      expect(replyCommentPatch(page, 'cm_x', { body: 'b', author: bob, at })).toEqual([])
      expect(replyCommentPatch(page, 'cm_1', { body: '  ', author: bob, at })).toEqual([])
      expect(replyCommentPatch(basePage(), 'cm_1', { body: 'b', author: bob, at })).toEqual([])
    })
  })

  describe('resolveCommentPatch and reopenCommentPatch', () => {
    test('resolving records who and when, and reopening removes both', () => {
      const page = { ...basePage(), comments: [thread('cm_1')] }
      const resolved = apply(page, resolveCommentPatch(page, 'cm_1', bob.id, later))
      expect(resolved.comments?.[0]).toMatchObject({ resolvedAt: later, resolvedBy: bob.id })

      const patch = reopenCommentPatch(resolved, 'cm_1')
      expect(patch).toEqual([
        { op: 'remove', path: '/comments/0/resolvedAt' },
        { op: 'remove', path: '/comments/0/resolvedBy' },
      ])
      const reopened = apply(resolved, patch).comments?.[0]
      expect(reopened).not.toHaveProperty('resolvedAt')
      expect(reopened).not.toHaveProperty('resolvedBy')
    })

    test('resolving is empty for a resolved or missing thread', () => {
      const done = thread('cm_1', { resolvedAt: at, resolvedBy: alice.id })
      const page = { ...basePage(), comments: [done] }
      expect(resolveCommentPatch(page, 'cm_1', bob.id, later)).toEqual([])
      expect(resolveCommentPatch(page, 'cm_x', bob.id, later)).toEqual([])
    })

    test('reopening is empty for an open or missing thread', () => {
      const page = { ...basePage(), comments: [thread('cm_1')] }
      expect(reopenCommentPatch(page, 'cm_1')).toEqual([])
      expect(reopenCommentPatch(page, 'cm_x')).toEqual([])
      expect(reopenCommentPatch(basePage(), 'cm_1')).toEqual([])
    })
  })
}
