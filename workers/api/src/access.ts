import { type Project, parseProject } from '@manga/schema'
import * as Y from 'yjs'

/** owner は projects.owner_id、それ以外は project_members.role */
export type ProjectRole = 'owner' | 'editor' | 'commenter' | 'viewer'

/** 招待と参加者に付けられるロール。owner は譲らない */
export const MEMBER_ROLES = ['editor', 'commenter', 'viewer'] as const

/** プロジェクトの本文を何でも書けるロール */
export const canEdit = (role: ProjectRole) => role === 'owner' || role === 'editor'

/** commenter が書けるページのキー。手描きメモ（Page.scribbles）と赤入れ（Page.comments） */
const ANNOTATION_KEYS: ReadonlySet<string> = new Set(['scribbles', 'comments'])

/** プロジェクトでの user のロール。プロジェクトが無いか参加していなければ null */
export async function projectRole(
  db: D1Database,
  userId: string,
  projectId: string,
): Promise<ProjectRole | null> {
  const row = await db
    .prepare(
      `SELECT CASE WHEN p.owner_id = ?2 THEN 'owner' ELSE m.role END AS role
       FROM projects p
       LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = ?2
       WHERE p.id = ?1`,
    )
    .bind(projectId, userId)
    .first<{ role: ProjectRole | null }>()
  return row?.role ?? null
}

/** 比較用に、全ページの scribbles と comments、updatedAt を除いた JSON */
function withoutAnnotations(project: Project) {
  return JSON.stringify({
    ...project,
    updatedAt: undefined,
    episodes: project.episodes.map((e) => ({
      ...e,
      pages: e.pages.map((p) => ({ ...p, scribbles: undefined, comments: undefined })),
    })),
  })
}

/** saved（保存済みの JSON 文字列）から next への変更が、ページの scribbles と comments だけなら true */
export function changesOnlyAnnotations(saved: string, next: Project): boolean {
  let before: Project
  try {
    before = parseProject(JSON.parse(saved))
  } catch {
    return false
  }
  return withoutAnnotations(before) === withoutAnnotations(next)
}

/** type が、キー scribbles か comments に置かれた型（Page.scribbles、Page.comments）かその子孫なら true */
function insideAnnotations(type: Pick<Y.AbstractType<unknown>, '_item'>): boolean {
  for (
    let item = type._item;
    item !== null;
    item = (item.parent as Y.AbstractType<unknown>)._item
  ) {
    if (item.parentSub !== null && ANNOTATION_KEYS.has(item.parentSub)) return true
  }
  return false
}

/** type が、キー pages に置かれた Y.Array の要素（Page）で、キー comments に Y.Array を持つなら true */
function isPageWithComments(type: object): boolean {
  if (!(type instanceof Y.Map) || !(type.get('comments') instanceof Y.Array)) return false
  const parent = type._item?.parent
  return parent instanceof Y.Array && parent._item?.parentSub === 'pages'
}

/**
 * update を doc に当てたときに変わるのが、role が書いてよい範囲だけなら true。doc は変えない。
 * owner と editor は何でも、commenter はページの scribbles と comments の中だけ、viewer は何も変えられない。
 * 依存が欠けて当て切れない update も false にする。保留された部分が後から届く更新で効いてしまうため
 */
export function updateAllowed(doc: Y.Doc, update: Uint8Array, role: ProjectRole): boolean {
  if (canEdit(role)) return true
  // Yjs の変更は取り消せないので、写しに当てて変わった型を見る
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  let allowed = true
  copy.on('afterTransaction', (transaction: Y.Transaction) => {
    for (const [type, keys] of transaction.changed) {
      if (role !== 'commenter') allowed = false
      else if (insideAnnotations(type)) continue
      // comments は省略できるので、最初の赤入れはページに comments の配列ごと足す。キーを消すことは許さない
      else if (keys.size === 1 && keys.has('comments') && isPageWithComments(type)) continue
      // クライアントは scribbles の変更と同じトランザクションでルートの updatedAt も書く
      else if (type._item === null && keys.size === 1 && keys.has('updatedAt')) continue
      else allowed = false
    }
  })
  Y.applyUpdate(copy, update)
  return allowed && copy.store.pendingStructs === null && copy.store.pendingDs === null
}
