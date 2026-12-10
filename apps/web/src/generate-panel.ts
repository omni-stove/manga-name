import type { ImageProvider, PageArtRequest, PanelArtRequest } from '@manga/ai'
import { diagnosePage, panelHint } from '@manga/diagnosis'
import { m } from '@manga/i18n'
import { cropPanelArts, renderLayoutPng, renderPageLayoutPng } from '@manga/render'
import {
  blackPanel,
  type Character,
  currentArt,
  type ID,
  newId,
  type Page,
  type Panel,
  type PanelArt,
  type Patch,
  type Project,
  type ProjectSettings,
  pageCharacterIds,
  pageScenes,
  pageSizeOf,
  panelCharacterIds,
  type ReferenceImage,
  sceneOf,
  wantsArt,
} from '@manga/schema'
import { createStore, type StoreApi } from 'zustand/vanilla'
import { upscaleForInpaint } from './inpaint-upscale'
import { findPanel, panelPatch } from './inspector-ops'
import type { ProjectLibrary } from './project-library'
import { findPage } from './project-ops'
import { cropReference } from './reference-image'
import { errorMessage } from './route-error'
import { needsSignIn } from './sign-in'
import type { ProjectStore } from './store/project-store-types'
import { toasts } from './toasts'

interface GeneratingState {
  /** 生成中のコマ。import で同じ JSON を読むとコマの id が重なるので、projectId とのキーで持つ。`generatingPanels` で取り出す */
  panels: Set<string>
  /** 1 回で生成中のページ。キーは panels と同じく projectId との組で、`generatingPage` で引く。そのコマも panels に入る */
  pages: Set<string>
  /** 一括生成が走っている範囲。キーは panels と同じく projectId との組で、`batchRunning` で引く */
  batches: Set<string>
}

const generatingKey = (projectId: ID, id: string) => `${projectId}/${id}`

/** プロジェクト 1 つ分の生成中のコマの id。EditorCanvas と Inspector にそのまま渡す */
export function generatingPanels(state: GeneratingState, projectId: ID): Set<ID> {
  const prefix = `${projectId}/`
  return new Set(
    [...state.panels].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)),
  )
}

/** ページ全体を 1 回で生成している最中か。EditorCanvas の `generatingPage` に渡す */
export function generatingPage(state: GeneratingState, projectId: ID, pageId: ID): boolean {
  return state.pages.has(generatingKey(projectId, pageId))
}

/** 参考画像やヒントを使わないコマ。キーは generatingKey と同じ形 */
interface OptOutState {
  panels: Set<string>
}

/** コマの生成に参考画像を渡すか。既定は渡す */
export function usesReference(state: OptOutState, projectId: ID, panelId: ID): boolean {
  return !state.panels.has(generatingKey(projectId, panelId))
}

/** コマの生成に診断のヒントを渡すか。既定は渡す */
export function usesHint(state: OptOutState, projectId: ID, panelId: ID): boolean {
  return usesReference(state, projectId, panelId)
}

/** 一括生成の範囲が走っているか。`scope` は `generateAll` に渡したもの */
export function batchRunning(state: GeneratingState, projectId: ID, scope: string): boolean {
  return state.batches.has(generatingKey(projectId, scope))
}

interface GenerateRequest {
  store: ProjectStore
  projectId: ID
  pageId: ID
  panelId: ID
  /**
   * 採用中の絵への修正指示。あればコマ単位の再生成で `previous` と `parentId` を付ける。
   * 無ければページ全体を 1 回で生成し、このコマの分だけ切り抜いて入れる
   */
  instruction?: string
  /**
   * 採用中の絵と同じ寸法で、描き直す所が白の PNG。instruction があるときだけ使い、
   * 前の絵と一緒に描き直しの API が受ける大きさへ拡大して `previous` に載せる
   */
  mask?: Blob
  /** 中止されたら残りの手順を止め、後から届いた応答は捨てる */
  signal?: AbortSignal
}

/**
 * `busy` は同じコマが生成中で何もしなかった。`failed` は通知を出して Patch を入れなかった。
 * `canceled` は signal で中止され、通知も Patch も出さなかった
 */
type GenerateOutcome = 'done' | 'busy' | 'failed' | 'canceled'

/** 一括生成のコマごとの結果の件数 */
export type BatchCounts = Record<GenerateOutcome, number>

interface BatchRequest {
  store: ProjectStore
  projectId: ID
  /** 走っている一括生成を見分けるキー。`page/<id>` や `episode/<id>`。同じ範囲の二重起動は断る */
  scope: string
  /** 対象のページ。並びの順に 1 ページ 1 回で生成する */
  pageIds: readonly ID[]
  /** false なら絵の無いコマだけに絵を入れ、絵の無いコマが無いページは呼ばない。黒塗りのコマはどちらでも入れない */
  includeGenerated: boolean
}

interface PageRunRequest {
  store: ProjectStore
  projectId: ID
  pageId: ID
  /** 生成したページから絵を入れるコマ */
  panelIds: readonly ID[]
  signal: AbortSignal
  /** 履歴の名前。無ければページ何枚目の何コマに入れたか */
  label?: string
}

/** 範囲がすでに走っていれば `busy`。それ以外はコマごとの結果の件数 */
type BatchOutcome = 'busy' | BatchCounts

export interface PanelGeneration {
  readonly generating: StoreApi<GeneratingState>
  /** コマごとの「参考画像を使う」のオフ。データモデルに項目が無いので、開いている間だけ持つ */
  readonly referenceOptOut: StoreApi<OptOutState>
  setUseReference(projectId: ID, panelId: ID, use: boolean): void
  /** コマごとの「ヒントを使う」のオフ。referenceOptOut と同じく開いている間だけ持つ */
  readonly hintOptOut: StoreApi<OptOutState>
  setUseHint(projectId: ID, panelId: ID, use: boolean): void
  generate(req: GenerateRequest): Promise<GenerateOutcome>
  /**
   * 範囲のページを 1 ページ 1 回の呼び出しで生成し、コマごとに切り抜いて入れる。同時 `batchConcurrency` ページ。
   * 失敗はまとめて 1 回通知する
   */
  generateAll(req: BatchRequest): Promise<BatchOutcome>
  /** 走っている一括生成を止める。生成中のコマの応答は捨て、まだのコマは始めない */
  cancel(projectId: ID, scope: string): void
}

export interface PanelGenerationDeps {
  library: Pick<ProjectLibrary, 'isOpen' | 'loadAsset' | 'putAsset'>
  imageProvider: Pick<ImageProvider, 'generatePanelArt' | 'generatePageArt'>
  /** 失敗の文言の出し先。既定はトースト。signIn は未ログインのせいで失敗したことを表す */
  notify?(message: string, opts: { signIn: boolean }): void
  /** 一括生成が終わるたびに、止めたときも含めて結果の件数で呼ぶ。`busy` で断ったときは呼ばない */
  onBatchDone?(counts: BatchCounts): void
  now?(): string
  /** ImageProvider に渡す配置図の長辺 px。コマでもページでも同じ。既定 1024 */
  layoutLongSide?: number
  /** 一括生成で同時に生成するページ数。既定 3 */
  batchConcurrency?: number
  /** 参考画像からコマの範囲を切り抜く。既定は canvas で描く `cropReference` */
  cropReference?: typeof cropReference
  /** 範囲を塗った描き直しの前の絵とマスクをそろえて拡大する。既定は canvas で描く `upscaleForInpaint` */
  upscaleForInpaint?: (image: Blob, mask: Blob) => Promise<{ image: Blob; mask: Blob }>
}

/** コマに登場するキャラ。順は panelCharacterIds */
function panelCharacters(panel: Panel, characters: readonly Character[]): Character[] {
  return panelCharacterIds(panel).flatMap((id) => characters.filter((c) => c.id === id))
}

type PageSize = ProjectSettings['pageSize']

/** コマの実寸の縦横比で、長辺を `longSide` にしたときの幅。pageSize は紙面の大きさ（pageSizeOf） */
function layoutWidth(panel: Panel, pageSize: PageSize, longSide: number): number {
  const aspect = (panel.rect.h * pageSize.h) / (panel.rect.w * pageSize.w)
  return Math.round(aspect > 1 ? longSide / aspect : longSide)
}

/** 紙面（見開きなら 2 ページ分）の縦横比で、長辺を `longSide` にしたときの幅 */
function pageLayoutWidth(pageSize: PageSize, longSide: number): number {
  const aspect = pageSize.h / pageSize.w
  return Math.round(aspect > 1 ? longSide / aspect : longSide)
}

/**
 * ページに登場するキャラ。出るコマの多い順で、同数なら pageCharacterIds の順。
 * プロバイダが参照画像の枚数で切るとき（Gemini はキャラ 4 枚まで）に、よく出るキャラを残すため
 */
function pageCharacters(page: Page, characters: readonly Character[]): Character[] {
  const panels = new Map<ID, number>()
  for (const id of page.panels.flatMap(panelCharacterIds)) panels.set(id, (panels.get(id) ?? 0) + 1)
  return pageCharacterIds(page)
    .flatMap((id) => characters.filter((c) => c.id === id))
    .toSorted((a, b) => (panels.get(b.id) ?? 0) - (panels.get(a.id) ?? 0))
}

/** 診断の panelHint。ヒントが空なら undefined */
function hintFor(page: Page, panel: Panel, settings: ProjectSettings): string | undefined {
  const diagnosis = diagnosePage(page, settings).panels.find((d) => d.panelId === panel.id)
  const hint = diagnosis ? panelHint(panel, diagnosis) : ''
  return hint === '' ? undefined : hint
}

/** findPage で見つけたページを含む話のページ。シーンは話の中で前のページに遡って引く */
function episodePages(project: Project, found: { episodeIndex: number }): readonly Page[] {
  return project.episodes[found.episodeIndex]?.pages ?? []
}

/** ImageProvider は signal を受け取らないので、中止されたら応答を待たずに捨てる */
function abortable<T>(start: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return start()
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    start()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/** `limit` 本の作業者で `items` を先頭から順に処理する */
async function runPool<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++] as T
      await task(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

/** 生成結果を `arts` に積んで採用する Patch。親の絵が生成中に消えていれば `parentId` を外す */
function addArtPatch(project: Project, pageId: ID, panelId: ID, art: PanelArt): Patch {
  const page = findPage(project, pageId)?.page
  const panel = page && findPanel(page, panelId)?.panel
  if (!panel) throw new Error(m.web_generate_panel_gone())
  const { parentId, ...orphan } = art
  const value = parentId !== undefined && panel.arts.some((a) => a.id === parentId) ? art : orphan
  return panelPatch(project, pageId, panelId, [
    { op: 'add', path: '/arts/-', value },
    { op: panel.artId === undefined ? 'add' : 'replace', path: '/artId', value: art.id },
  ])
}

/**
 * コマの生成をまとめる。`generate` は 1 コマ分で、修正指示なしのときはページ全体を 1 回で生成し（`runPage`）、
 * そのコマの分だけ切り抜いて入れる。他のコマには触らない。
 * 修正指示つきのときは前の絵を渡す必要があるのでコマ単位で生成する:
 * 配置図 → 参考画像の切り抜き → 登場キャラの参照画像 → 前回の絵（マスクがあれば一緒に拡大）→ 診断のヒント → コマが属するシーン →
 * ImageProvider → putAsset → applyPatch(ai)。
 * `generateAll` はページごとに、ページ全体を 1 回で生成してコマごとに切り抜く（`runPage`）。
 * 生成は store の外で進め、結果だけを Patch で入れるので Undo で生成前に戻せる。アセットは残る。
 * 進行中のコマは `generating` に持ち、画面を離れても生き続ける。同じコマの二重起動は `busy` で断る
 */
export function createPanelGeneration(deps: PanelGenerationDeps): PanelGeneration {
  const {
    library,
    imageProvider,
    notify = (message, opts) => toasts.push(message, 'error', opts),
    onBatchDone,
    now = () => new Date().toISOString(),
    layoutLongSide = 1024,
    batchConcurrency = 3,
    cropReference: crop = cropReference,
    upscaleForInpaint: upscale = upscaleForInpaint,
  } = deps
  const generating = createStore<GeneratingState>()(() => ({
    panels: new Set(),
    pages: new Set(),
    batches: new Set(),
  }))
  const referenceOptOut = createStore<OptOutState>()(() => ({ panels: new Set() }))
  const hintOptOut = createStore<OptOutState>()(() => ({ panels: new Set() }))
  const setOptOut = (store: StoreApi<OptOutState>, projectId: ID, panelId: ID, use: boolean) =>
    store.setState((s) => {
      const panels = new Set(s.panels)
      if (use) panels.delete(generatingKey(projectId, panelId))
      else panels.add(generatingKey(projectId, panelId))
      return { panels }
    })
  const batchControllers = new Map<string, AbortController>()
  // 同じページで attemptPage が重なっても、最後の 1 つが終わるまで pages のフラグを残すための数
  const pageRuns = new Map<string, number>()

  const toggle = (field: keyof GeneratingState, key: string | readonly string[], on: boolean) =>
    generating.setState((s) => {
      const keys = new Set(s[field])
      for (const k of typeof key === 'string' ? [key] : key) {
        if (on) keys.add(k)
        else keys.delete(k)
      }
      return { ...s, [field]: keys }
    })

  const loadCharacterRefs = async (cast: readonly Character[]) =>
    Promise.all(
      cast
        .filter((c): c is Character & { referenceRef: string } => c.referenceRef !== undefined)
        .map(async (c) => ({ characterId: c.id, image: await library.loadAsset(c.referenceRef) })),
    )

  const loadReference = async (
    reference: ReferenceImage | undefined,
    projectId: ID,
    panel: Panel,
    pageSize: PageSize,
  ) => {
    if (!reference || !usesReference(referenceOptOut.getState(), projectId, panel.id))
      return undefined
    return crop(await library.loadAsset(reference.ref), pageSize, panel.rect)
  }

  const loadPrevious = async (panel: Panel, instruction: string) => {
    const current = currentArt(panel)
    if (!current) throw new Error(m.web_generate_previous_art_required())
    return { parentId: current.id, art: await library.loadAsset(current.ref), instruction }
  }

  // 待つ間にプロジェクトが削除されると、書き込みが消したプロジェクトを復活させる
  const assertOpen = async (store: ProjectStore, projectId: ID) => {
    if (!(await library.isOpen(projectId, store))) throw new Error(m.web_generate_project_deleted())
  }

  const run = async ({
    store,
    projectId,
    pageId,
    panelId,
    instruction,
    mask,
    signal,
  }: GenerateRequest) => {
    signal?.throwIfAborted()
    const project = store.get()
    const found = findPage(project, pageId)
    const page = found?.page
    const panel = page && findPanel(page, panelId)?.panel
    if (!found || !page || !panel) throw new Error(m.web_generate_panel_gone())
    if (!wantsArt(panel)) throw new Error(m.web_generate_text_only_panel())
    // 1 コマでもページ全体で生成して、そのコマの分だけ切り抜く。ページの配置図を渡す方が、隣のコマや間白との釣り合いを描かせられる。
    // 修正指示の再生成は前の絵を渡す必要があり、generatePageArt はそれを受けないのでコマ単位のまま
    if (instruction === undefined) {
      await runPage({
        store,
        projectId,
        pageId,
        panelIds: [panelId],
        signal: signal ?? new AbortController().signal,
        label: m.web_generate_history_generate_panel({ order: panel.order }),
      })
      return
    }
    const { settings, characters } = project
    const pageSize = pageSizeOf(page, settings.pageSize)

    const layoutPng = await renderLayoutPng(page, panelId, {
      width: layoutWidth(panel, pageSize, layoutLongSide),
      pageSize,
    })
    const referencePng = await loadReference(page.reference, projectId, panel, pageSize)
    const characterRefs = await loadCharacterRefs(panelCharacters(panel, characters))
    const previous = await loadPrevious(panel, instruction)
    const inpaint = mask && (await upscale(previous.art, mask))
    signal?.throwIfAborted()
    const hint = usesHint(hintOptOut.getState(), projectId, panelId)
      ? hintFor(page, panel, settings)
      : undefined
    const scene = sceneOf(episodePages(project, found), pageId, panelId)
    const req: PanelArtRequest = {
      project: { settings, characters },
      page,
      panelId,
      layoutPng,
      ...(referencePng && { referencePng }),
      ...(characterRefs.length > 0 && { characterRefs }),
      previous: inpaint
        ? { art: inpaint.image, instruction: previous.instruction, mask: inpaint.mask }
        : { art: previous.art, instruction: previous.instruction },
      ...(hint && { hint }),
      ...(scene && { scene }),
    }
    const res = await abortable(() => imageProvider.generatePanelArt(req), signal)
    signal?.throwIfAborted()
    await assertOpen(store, projectId)
    const ref = await library.putAsset(projectId, res.image, `art-${panelId}`)
    await assertOpen(store, projectId)
    // putAsset の間に中止されても、Patch を入れなければ利用者には見えない。アセットは残る
    signal?.throwIfAborted()
    const art: PanelArt = {
      id: newId(),
      ref,
      provider: res.provider,
      prompt: res.prompt,
      createdAt: now(),
      instruction: previous.instruction,
      parentId: previous.parentId,
    }
    // 待っている間にコマが動いていることがあるので、Patch はその時点の Project で組む
    store.applyPatch(addArtPatch(store.get(), pageId, panelId, art), {
      source: 'ai',
      label: m.web_generate_history_regenerate_panel({ order: panel.order }),
    })
  }

  /** 通知はせず、失敗なら理由を返す */
  const attempt = async (
    req: GenerateRequest,
  ): Promise<{ outcome: GenerateOutcome; error?: unknown }> => {
    const key = generatingKey(req.projectId, req.panelId)
    if (generating.getState().panels.has(key)) return { outcome: 'busy' }
    toggle('panels', key, true)
    try {
      await run(req)
      return { outcome: 'done' }
    } catch (error) {
      return req.signal?.aborted ? { outcome: 'canceled' } : { outcome: 'failed', error }
    } finally {
      toggle('panels', key, false)
    }
  }

  /** 診断のヒントを使うコマの panelHint。キーは Panel.id。空のヒントは入れない */
  const pageHints = (page: Page, settings: ProjectSettings, projectId: ID) => {
    const diagnosis = diagnosePage(page, settings)
    const hints: Record<ID, string> = {}
    for (const panel of page.panels) {
      if (!usesHint(hintOptOut.getState(), projectId, panel.id)) continue
      const d = diagnosis.panels.find((p) => p.panelId === panel.id)
      const hint = d ? panelHint(panel, d) : ''
      if (hint !== '') hints[panel.id] = hint
    }
    return hints
  }

  /**
   * ページ全体の配置図 → 参考画像（どれかのコマが使うときページ丸ごと）→ 登場キャラの参照画像 → コマごとのヒントとシーン →
   * generatePageArt → コマごとに切り抜き → putAsset → 1 回の applyPatch(ai)。
   * 絵を入れる間にコマが消えていれば、残りのコマにだけ入れてそのコマの id を返す。全部消えていれば throw
   */
  const runPage = async ({ store, projectId, pageId, panelIds, signal, label }: PageRunRequest) => {
    signal.throwIfAborted()
    const project = store.get()
    const found = findPage(project, pageId)
    if (!found) throw new Error(m.web_common_page_gone())
    const { page } = found
    const { settings, characters } = project
    const pageSize = pageSizeOf(page, settings.pageSize)

    const layoutPng = await renderPageLayoutPng(page, {
      width: pageLayoutWidth(pageSize, layoutLongSide),
      pageSize,
    })
    const referencePng =
      page.reference &&
      panelIds.some((id) => usesReference(referenceOptOut.getState(), projectId, id))
        ? await library.loadAsset(page.reference.ref)
        : undefined
    const characterRefs = await loadCharacterRefs(pageCharacters(page, characters))
    const hints = pageHints(page, settings, projectId)
    const scenes = pageScenes(episodePages(project, found), pageId)
    const req: PageArtRequest = {
      project: { settings, characters },
      page,
      layoutPng,
      ...(referencePng && { referencePng }),
      ...(characterRefs.length > 0 && { characterRefs }),
      ...(Object.keys(hints).length > 0 && { hints }),
      ...(Object.keys(scenes).length > 0 && { scenes }),
    }
    const res = await abortable(() => imageProvider.generatePageArt(req), signal)
    signal.throwIfAborted()
    // 待つ間にコマが動いていても、送った配置図と同じ位置で切る
    const crops = (await cropPanelArts(page, res.image)).filter((c) => panelIds.includes(c.panelId))
    await assertOpen(store, projectId)
    const arts = await Promise.all(
      crops.map(
        async (c): Promise<{ panelId: ID; art: PanelArt }> => ({
          panelId: c.panelId,
          art: {
            id: newId(),
            ref: await library.putAsset(projectId, c.image, `art-${c.panelId}`),
            provider: res.provider,
            prompt: res.prompt,
            createdAt: now(),
          },
        }),
      ),
    )
    await assertOpen(store, projectId)
    signal.throwIfAborted()

    const current = store.get()
    const missing: ID[] = []
    const patch = arts.flatMap(({ panelId, art }) => {
      try {
        return addArtPatch(current, pageId, panelId, art)
      } catch {
        missing.push(panelId)
        return []
      }
    })
    if (patch.length === 0) throw new Error(m.web_generate_panel_gone())
    store.applyPatch(patch, {
      source: 'ai',
      label:
        label ??
        m.web_generate_history_generate_page({
          page: found.pageIndex + 1,
          count: arts.length - missing.length,
        }),
    })
    return missing
  }

  /** 通知はせず、コマごとの結果の件数と、失敗なら理由を返す。ほかで生成中のコマは `busy` にして絵を入れない */
  const attemptPage = async (
    req: PageRunRequest,
  ): Promise<{ counts: Record<GenerateOutcome, number>; error?: unknown }> => {
    const counts: Record<GenerateOutcome, number> = { done: 0, busy: 0, failed: 0, canceled: 0 }
    const running = generating.getState().panels
    const panelIds = req.panelIds.filter((id) => !running.has(generatingKey(req.projectId, id)))
    counts.busy = req.panelIds.length - panelIds.length
    if (panelIds.length === 0) return { counts }
    const keys = panelIds.map((id) => generatingKey(req.projectId, id))
    const pageKey = generatingKey(req.projectId, req.pageId)
    toggle('panels', keys, true)
    pageRuns.set(pageKey, (pageRuns.get(pageKey) ?? 0) + 1)
    toggle('pages', pageKey, true)
    try {
      const missing = await runPage({ ...req, panelIds })
      counts.done = panelIds.length - missing.length
      counts.failed = missing.length
      return missing.length > 0
        ? { counts, error: new Error(m.web_generate_panel_gone()) }
        : { counts }
    } catch (error) {
      if (req.signal.aborted) {
        counts.canceled = panelIds.length
        return { counts }
      }
      counts.failed = panelIds.length
      return { counts, error }
    } finally {
      toggle('panels', keys, false)
      const left = (pageRuns.get(pageKey) ?? 1) - 1
      if (left > 0) pageRuns.set(pageKey, left)
      else {
        pageRuns.delete(pageKey)
        toggle('pages', pageKey, false)
      }
    }
  }

  const batchTargets = (project: Project, pageIds: readonly ID[], includeGenerated: boolean) =>
    pageIds.flatMap((pageId) => {
      const panelIds = (findPage(project, pageId)?.page.panels ?? [])
        .filter(
          (panel) =>
            wantsArt(panel) &&
            !blackPanel(panel) &&
            (includeGenerated || panel.artId === undefined),
        )
        .map((panel) => panel.id)
      return panelIds.length > 0 ? [{ pageId, panelIds }] : []
    })

  return {
    generating,
    referenceOptOut,
    setUseReference(projectId, panelId, use) {
      setOptOut(referenceOptOut, projectId, panelId, use)
    },
    hintOptOut,
    setUseHint(projectId, panelId, use) {
      setOptOut(hintOptOut, projectId, panelId, use)
    },
    async generate(req) {
      const { outcome, error } = await attempt(req)
      if (outcome === 'failed')
        notify(m.web_generate_panel_failed({ reason: errorMessage(error) }), {
          signIn: needsSignIn(error),
        })
      return outcome
    },
    async generateAll({ store, projectId, scope, pageIds, includeGenerated }) {
      const key = generatingKey(projectId, scope)
      if (batchControllers.has(key)) return 'busy'
      const controller = new AbortController()
      batchControllers.set(key, controller)
      toggle('batches', key, true)
      const counts: BatchCounts = { done: 0, busy: 0, failed: 0, canceled: 0 }
      const errors: unknown[] = []
      try {
        const targets = batchTargets(store.get(), pageIds, includeGenerated)
        await runPool(targets, batchConcurrency, async ({ pageId, panelIds }) => {
          const { signal } = controller
          if (signal.aborted) {
            counts.canceled += panelIds.length
            return
          }
          if (!(await library.isOpen(projectId, store))) {
            controller.abort()
            counts.canceled += panelIds.length
            errors.push(new Error(m.web_generate_project_deleted()))
            return
          }
          const page = await attemptPage({ store, projectId, pageId, panelIds, signal })
          for (const outcome of Object.keys(counts) as GenerateOutcome[]) {
            counts[outcome] += page.counts[outcome]
          }
          if (page.error !== undefined) errors.push(page.error)
        })
      } finally {
        batchControllers.delete(key)
        toggle('batches', key, false)
      }
      if (errors.length > 0) {
        const reason = errorMessage(errors[0])
        notify(
          counts.failed > 0
            ? m.web_generate_batch_failed({ count: counts.failed, reason })
            : m.web_generate_batch_stopped({ reason }),
          { signIn: errors.some(needsSignIn) },
        )
      }
      onBatchDone?.(counts)
      return counts
    },
    cancel(projectId, scope) {
      batchControllers.get(generatingKey(projectId, scope))?.abort()
    },
  }
}

if (import.meta.vitest) {
  const { describe, expect, test, vi } = import.meta.vitest
  const { createFakeImageProvider, SignInRequiredError } = await import('@manga/ai')
  const { fixtures } = await import('@manga/schema')
  const { createMemoryStorage } = await import('@manga/storage')
  const { createProjectLibrary } = await import('./project-library')
  const { createProjectStore } = await import('./store/project-store')

  const sample = fixtures.samplePage01
  const page = sample.episodes[0]?.pages[0]
  const panel = page?.panels[0]
  if (!page || !panel) throw new Error('fixture に panel がない')
  const pageId = page.id
  const panelId = panel.id
  const NOW = '2026-10-16T00:00:00.000Z'

  /** 渡さなかった生成は Fake のもの */
  const setup = (
    overrides: Partial<Pick<ImageProvider, 'generatePanelArt' | 'generatePageArt'>> = {},
    deps: Pick<PanelGenerationDeps, 'upscaleForInpaint'> = {},
  ) => {
    const imageProvider = { ...createFakeImageProvider(), ...overrides }
    const storage = createMemoryStorage()
    const library = createProjectLibrary(storage)
    const store = createProjectStore(sample, { saveProject: async () => {} })
    const notify = vi.fn<(message: string, opts: { signIn: boolean }) => void>()
    const onBatchDone = vi.fn<(counts: BatchCounts) => void>()
    let open = true
    const generation = createPanelGeneration({
      // store は library.open を通さず作るので、開いている扱いにする
      library: { ...library, isOpen: async () => open },
      imageProvider,
      notify,
      onBatchDone,
      now: () => NOW,
      layoutLongSide: 64,
      ...deps,
    })
    const panelNow = () => {
      const found = findPanel(store.get().episodes[0]?.pages[0] ?? page, panelId)
      if (!found) throw new Error('panel が消えた')
      return found.panel
    }
    const generate = (instruction?: string, mask?: Blob) =>
      generation.generate({ store, projectId: sample.id, pageId, panelId, instruction, mask })
    const close = () => {
      open = false
    }
    return { storage, library, store, notify, onBatchDone, generation, generate, panelNow, close }
  }

  describe('generate', () => {
    test('adds one art, adopts it, and stores the image as an asset', async () => {
      const { generate, generation, panelNow, library, notify } = setup()
      const pending = generate()
      expect(generatingPanels(generation.generating.getState(), sample.id).has(panelId)).toBe(true)
      expect(await pending).toBe('done')
      expect(generatingPanels(generation.generating.getState(), sample.id).has(panelId)).toBe(false)
      const after = panelNow()
      expect(after.arts).toHaveLength(1)
      const art = after.arts[0]
      expect(after.artId).toBe(art?.id)
      expect(art).toMatchObject({ provider: 'fake', createdAt: NOW })
      expect(art?.instruction).toBeUndefined()
      expect(art?.parentId).toBeUndefined()
      expect((await library.loadAsset(art?.ref ?? '')).type).toBe('image/png')
      expect(notify).not.toHaveBeenCalled()
    })

    test("generates the whole page in one call and puts only this panel's crop in", async () => {
      const calls = { page: 0, panel: 0 }
      const fake = createFakeImageProvider()
      const { generate, generation, store } = setup({
        async generatePageArt(req) {
          calls.page++
          return fake.generatePageArt(req)
        },
        async generatePanelArt(req) {
          calls.panel++
          return fake.generatePanelArt(req)
        },
      })
      const pending = generate()
      expect(generatingPage(generation.generating.getState(), sample.id, pageId)).toBe(false)
      expect(await pending).toBe('done')
      expect(calls).toEqual({ page: 1, panel: 0 })
      const panels = store.get().episodes[0]?.pages[0]?.panels ?? []
      expect(panels.map((p) => p.arts.length)).toEqual([1, 0, 0, 0, 0, 0])
    })

    test('a regeneration with an instruction sends the previous art and links parentId', async () => {
      const seen: PanelArtRequest[] = []
      const fake = createFakeImageProvider()
      const { generate, panelNow } = setup({
        generatePanelArt(req) {
          seen.push(req)
          return fake.generatePanelArt(req)
        },
      })
      await generate()
      const first = panelNow().arts[0]
      expect(await generate('もっと明るく')).toBe('done')
      const after = panelNow()
      expect(after.arts).toHaveLength(2)
      expect(after.arts[1]).toMatchObject({ parentId: first?.id, instruction: 'もっと明るく' })
      expect(after.artId).toBe(after.arts[1]?.id)
      expect(seen).toHaveLength(1)
      expect(seen[0]?.previous?.instruction).toBe('もっと明るく')
      expect(seen[0]?.previous?.art).toBeInstanceOf(Blob)
      expect(seen[0]?.previous).not.toHaveProperty('mask')
    })

    test('a painted mask is enlarged together with the previous art and sent in previous', async () => {
      const seen: PanelArtRequest[] = []
      const fake = createFakeImageProvider()
      const scaled = {
        image: new Blob(['scaled image'], { type: 'image/png' }),
        mask: new Blob(['scaled mask'], { type: 'image/png' }),
      }
      const upscaleForInpaint = vi.fn(async (_image: Blob, _mask: Blob) => scaled)
      const { generate, panelNow, library } = setup(
        {
          generatePanelArt(req) {
            seen.push(req)
            return fake.generatePanelArt(req)
          },
        },
        { upscaleForInpaint },
      )
      await generate()
      const first = panelNow().arts[0]
      const mask = new Blob(['mask'], { type: 'image/png' })
      expect(await generate('顔だけ笑顔に', mask)).toBe('done')

      expect(upscaleForInpaint).toHaveBeenCalledTimes(1)
      const [image, sentMask] = upscaleForInpaint.mock.calls[0] ?? []
      const stored = await library.loadAsset(first?.ref ?? '')
      expect(await image?.arrayBuffer()).toEqual(await stored.arrayBuffer())
      expect(sentMask).toBe(mask)
      expect(seen[0]?.previous?.art).toBe(scaled.image)
      expect(seen[0]?.previous?.mask).toBe(scaled.mask)
      expect(seen[0]?.previous?.instruction).toBe('顔だけ笑顔に')

      const after = panelNow()
      expect(after.arts).toHaveLength(2)
      expect(after.arts[1]).toMatchObject({ parentId: first?.id, instruction: '顔だけ笑顔に' })
      expect(after.artId).toBe(after.arts[1]?.id)
    })

    test('a failure to enlarge the mask notifies and leaves the project untouched', async () => {
      const { generate, store, notify } = setup(
        {},
        {
          upscaleForInpaint: async () => {
            throw new Error('decode failed')
          },
        },
      )
      await generate()
      const before = store.get()
      expect(await generate('直して', new Blob(['mask']))).toBe('failed')
      expect(store.get()).toBe(before)
      expect(notify).toHaveBeenCalledWith(
        m.web_generate_panel_failed({ reason: 'decode failed' }),
        { signIn: false },
      )
    })

    test('an instruction without an adopted art fails without a patch', async () => {
      const { generate, panelNow, notify, store } = setup()
      expect(await generate('直して')).toBe('failed')
      expect(panelNow().arts).toHaveLength(0)
      expect(store.state.getState().canUndo).toBe(false)
      expect(notify).toHaveBeenCalledWith(
        m.web_generate_panel_failed({ reason: m.web_generate_previous_art_required() }),
        { signIn: false },
      )
    })

    test('a text-only panel fails without a patch', async () => {
      const { generate, panelNow, notify, store } = setup()
      const index = store.get().episodes[0]?.pages[0]?.panels.findIndex((p) => p.id === panelId)
      const path = `/episodes/0/pages/0/panels/${index}/noArt`
      store.applyPatch([{ op: 'add', path, value: true }])
      expect(await generate()).toBe('failed')
      expect(panelNow().arts).toHaveLength(0)
      expect(notify).toHaveBeenCalledWith(
        m.web_generate_panel_failed({ reason: m.web_generate_text_only_panel() }),
        { signIn: false },
      )
    })

    test('undo returns artId to the previous art and redo moves forward', async () => {
      const { generate, panelNow, store } = setup()
      await generate()
      const first = panelNow().artId
      await generate('修正')
      const second = panelNow().artId
      expect(first).not.toBe(second)
      store.undo()
      expect(panelNow().artId).toBe(first)
      expect(panelNow().arts).toHaveLength(1)
      store.undo()
      expect(panelNow().artId).toBeUndefined()
      store.redo()
      store.redo()
      expect(panelNow().artId).toBe(second)
    })

    test('a provider failure notifies and leaves the project untouched', async () => {
      const { generate, notify, store } = setup({
        generatePageArt: async () => {
          throw new Error('quota exceeded')
        },
      })
      const before = store.get()
      expect(await generate()).toBe('failed')
      expect(store.get()).toBe(before)
      expect(notify).toHaveBeenCalledWith(
        m.web_generate_panel_failed({ reason: 'quota exceeded' }),
        {
          signIn: false,
        },
      )
    })

    test('a failure for want of sign-in asks for sign-in', async () => {
      const { generate, notify } = setup({
        generatePageArt: async () => {
          throw new SignInRequiredError()
        },
      })
      expect(await generate()).toBe('failed')
      expect(notify).toHaveBeenCalledWith(
        m.web_generate_panel_failed({ reason: m.web_sign_in_required() }),
        {
          signIn: true,
        },
      )
    })

    test('the same panel is not generated twice at once', async () => {
      const { generate, panelNow } = setup()
      const [a, b] = await Promise.all([generate(), generate()])
      expect([a, b]).toEqual(['done', 'busy'])
      expect(panelNow().arts).toHaveLength(1)
    })

    test('sends the reference image of each character in the panel', async () => {
      const seen: PageArtRequest[] = []
      const fake = createFakeImageProvider()
      const { generate, library, store } = setup({
        generatePageArt(req) {
          seen.push(req)
          return fake.generatePageArt(req)
        },
      })
      const characterId = panel.focusPoints.find((f) => f.characterId)?.characterId
      const index = sample.characters.findIndex((c) => c.id === characterId)
      if (index < 0) throw new Error('fixture の最初のコマにキャラの焦点がない')
      const ref = await library.putAsset(sample.id, new Blob(['ref'], { type: 'image/png' }))
      store.applyPatch([{ op: 'add', path: `/characters/${index}/referenceRef`, value: ref }])
      await generate()
      expect(seen[0]?.characterRefs?.map((r) => r.characterId)).toEqual([characterId])
    })

    test('sends the reference image of a character who is only in the cast', async () => {
      const seen: PageArtRequest[] = []
      const fake = createFakeImageProvider()
      const { generate, library, store } = setup({
        generatePageArt(req) {
          seen.push(req)
          return fake.generatePageArt(req)
        },
      })
      const ref = await library.putAsset(sample.id, new Blob(['ref'], { type: 'image/png' }))
      const extra = { id: 'chr_extra', name: '通行人', shortName: '通', referenceRef: ref }
      store.applyPatch([
        { op: 'add', path: '/characters/-', value: extra },
        ...panelPatch(store.get(), pageId, panelId, [
          { op: 'add', path: '/cast', value: [extra.id] },
        ]),
      ])
      await generate()
      expect(seen[0]?.characterRefs?.map((r) => r.characterId)).toEqual([extra.id])
    })

    test('the acting written on the panel goes into the prompt of the art', async () => {
      const { generate, panelNow, store } = setup()
      const characterId = panel.focusPoints.find((f) => f.characterId)?.characterId
      const name = sample.characters.find((c) => c.id === characterId)?.name
      if (!characterId || !name) throw new Error('fixture の最初のコマにキャラの焦点がない')
      store.applyPatch(
        panelPatch(store.get(), pageId, panelId, [
          { op: 'add', path: '/acting', value: [{ characterId, text: '振り向いて驚く' }] },
        ]),
      )
      expect(await generate()).toBe('done')
      expect(panelNow().arts[0]?.prompt).toContain(`${name} acts: 振り向いて驚く`)
    })

    test('sends the panel hint unless the panel opts out of it', async () => {
      const seen: PageArtRequest[] = []
      const fake = createFakeImageProvider()
      const { generate, generation } = setup({
        generatePageArt(req) {
          seen.push(req)
          return fake.generatePageArt(req)
        },
      })
      // fixtures/sample-page-01.diagnosis.json の pn_1 の hint
      const expected =
        '視線は中央の glass-crystal forest を大きく捉え、右上の フキダシ から中央下の E tiny, walking へ流れる'

      await generate()
      expect(seen[0]?.hints?.[panelId]).toBe(expected)

      generation.setUseHint(sample.id, panelId, false)
      expect(usesHint(generation.hintOptOut.getState(), sample.id, panelId)).toBe(false)
      await generate()
      expect(seen[1]?.hints?.[panelId]).toBeUndefined()

      generation.setUseHint(sample.id, panelId, true)
      await generate()
      expect(seen[2]?.hints?.[panelId]).toBe(expected)
    })

    test('sends the scene the panel belongs to, going back to the previous pages', async () => {
      const seen: PageArtRequest[] = []
      const fake = createFakeImageProvider()
      const { generate, generation, store } = setup({
        generatePageArt(req) {
          seen.push(req)
          return fake.generatePageArt(req)
        },
      })
      await generate()
      expect(seen[0]?.scenes?.[panelId]).toBeUndefined()

      const next: Page = {
        id: 'pg_next',
        scribbles: [],
        panels: [{ ...panel, id: 'pn_next', bubbles: [], focusPoints: [], vectors: [] }],
      }
      store.applyPatch([
        { op: 'add', path: '/episodes/0/pages/0/panels/0/scene', value: '放課後・屋上' },
        { op: 'add', path: '/episodes/0/pages/-', value: next },
      ])
      await generate()
      expect(seen[1]?.scenes?.[panelId]).toBe('放課後・屋上')
      await generation.generate({
        store,
        projectId: sample.id,
        pageId: next.id,
        panelId: 'pn_next',
      })
      expect(seen[2]?.scenes?.pn_next).toBe('放課後・屋上')
    })

    test('a panel with an empty hint sends no hint', async () => {
      const seen: PageArtRequest[] = []
      const fake = createFakeImageProvider()
      const { generate, store } = setup({
        generatePageArt(req) {
          seen.push(req)
          return fake.generatePageArt(req)
        },
      })
      store.applyPatch([
        { op: 'replace', path: '/episodes/0/pages/0/panels/0/vectors', value: [] },
        { op: 'replace', path: '/episodes/0/pages/0/panels/0/focusPoints', value: [] },
        { op: 'replace', path: '/episodes/0/pages/0/panels/0/bubbles', value: [] },
      ])
      await generate()
      expect(seen[0]?.hints?.[panelId]).toBeUndefined()
    })

    test('a project removed while generating fails without a patch or an asset', async () => {
      const fake = createFakeImageProvider()
      let close = () => {}
      const { generate, notify, store, ...rest } = setup({
        async generatePageArt(req) {
          close()
          return fake.generatePageArt(req)
        },
      })
      close = rest.close
      const before = store.get()
      expect(await generate()).toBe('failed')
      expect(store.get()).toBe(before)
      expect(notify).toHaveBeenCalledWith(
        m.web_generate_panel_failed({ reason: m.web_generate_project_deleted() }),
        {
          signIn: false,
        },
      )
    })

    test('a panel removed while generating fails without a patch', async () => {
      let release = () => {}
      let started = () => {}
      const providerCalled = new Promise<void>((resolve) => {
        started = resolve
      })
      const fake = createFakeImageProvider()
      const { generate, notify, store } = setup({
        async generatePageArt(req) {
          started()
          await new Promise<void>((resolve) => {
            release = resolve
          })
          return fake.generatePageArt(req)
        },
      })
      const pending = generate()
      await providerCalled
      store.applyPatch([{ op: 'remove', path: '/episodes/0/pages/0/panels/0' }])
      const before = store.get()
      release()
      expect(await pending).toBe('failed')
      expect(store.get()).toBe(before)
      expect(notify).toHaveBeenCalledWith(
        m.web_generate_panel_failed({ reason: m.web_generate_panel_gone() }),
        {
          signIn: false,
        },
      )
    })
  })

  describe('generateAll', () => {
    const pagePanels = (store: ProjectStore) => store.get().episodes[0]?.pages[0]?.panels ?? []

    /** generatePageArt と generatePanelArt の呼び出しを数え、受けた要求を残す */
    const counting = () => {
      const fake = createFakeImageProvider()
      const seen: PageArtRequest[] = []
      const calls = { page: 0, panel: 0 }
      const provider = {
        async generatePageArt(req: PageArtRequest) {
          calls.page++
          seen.push(req)
          return fake.generatePageArt(req)
        },
        async generatePanelArt(req: PanelArtRequest) {
          calls.panel++
          return fake.generatePanelArt(req)
        },
      }
      return { provider, seen, calls }
    }

    const all = (store: ProjectStore, includeGenerated = false) => ({
      store,
      projectId: sample.id,
      scope: `page/${pageId}`,
      pageIds: [pageId],
      includeGenerated,
    })

    test('generates the page in one call and puts a crop of it in every panel in one undo step', async () => {
      const { provider, calls } = counting()
      const { generation, store, library, notify, onBatchDone } = setup(provider)
      expect(await generation.generateAll(all(store))).toEqual({
        done: 6,
        busy: 0,
        failed: 0,
        canceled: 0,
      })
      expect(onBatchDone).toHaveBeenCalledExactlyOnceWith({
        done: 6,
        busy: 0,
        failed: 0,
        canceled: 0,
      })
      expect(calls).toEqual({ page: 1, panel: 0 })
      const panels = pagePanels(store)
      expect(panels.map((p) => p.arts.length)).toEqual([1, 1, 1, 1, 1, 1])
      expect(new Set(panels.map((p) => p.arts[0]?.prompt)).size).toBe(1)
      for (const p of panels) {
        expect(p.artId).toBe(p.arts[0]?.id)
        expect((await library.loadAsset(p.arts[0]?.ref ?? '')).type).toBe('image/png')
      }
      expect(notify).not.toHaveBeenCalled()

      store.undo()
      expect(pagePanels(store).every((p) => p.artId === undefined)).toBe(true)
    })

    test('without includeGenerated it fills only the panels without art, and skips a full page', async () => {
      const { provider, calls } = counting()
      const { generation, store, generate } = setup(provider)
      await generate()
      expect(await generation.generateAll(all(store))).toMatchObject({ done: 5 })
      expect(pagePanels(store).map((p) => p.arts.length)).toEqual([1, 1, 1, 1, 1, 1])
      expect(calls).toEqual({ page: 2, panel: 0 })

      expect(await generation.generateAll(all(store))).toMatchObject({ done: 0 })
      expect(calls.page).toBe(2)

      expect(await generation.generateAll(all(store, true))).toMatchObject({ done: 6 })
      expect(pagePanels(store).map((p) => p.arts.length)).toEqual([2, 2, 2, 2, 2, 2])
    })

    test('never fills a black, beta flash or text-only panel, even with includeGenerated', async () => {
      const { provider } = counting()
      const { generation, store } = setup(provider)
      const panel = '/episodes/0/pages/0/panels'
      store.applyPatch([
        { op: 'add', path: `${panel}/0/fill`, value: 'black' },
        { op: 'add', path: `${panel}/1/effect`, value: 'beta_flash' },
        { op: 'add', path: `${panel}/2/noArt`, value: true },
      ])
      expect(await generation.generateAll(all(store, true))).toMatchObject({ done: 3 })
      expect(pagePanels(store).map((p) => p.arts.length)).toEqual([0, 0, 0, 1, 1, 1])
    })

    test('a panel being generated on its own is busy and gets no crop', async () => {
      let release = () => {}
      let held = false
      let entered = () => {}
      const reached = new Promise<void>((resolve) => {
        entered = resolve
      })
      const fake = createFakeImageProvider()
      const { generation, store, generate } = setup({
        async generatePageArt(req) {
          // 単独の生成の 1 回目だけ止め、一括生成の呼び出しは通す
          if (!held) {
            held = true
            await new Promise<void>((resolve) => {
              release = resolve
              entered()
            })
          }
          return fake.generatePageArt(req)
        },
      })
      const single = generate()
      // 一括生成の呼び出しが先に止められないよう、単独の生成が止まるのを待つ
      await reached
      expect(await generation.generateAll(all(store))).toMatchObject({ done: 5, busy: 1 })
      expect(pagePanels(store).find((p) => p.id === panelId)?.arts).toHaveLength(0)
      release()
      expect(await single).toBe('done')
      expect(pagePanels(store).find((p) => p.id === panelId)?.arts).toHaveLength(1)
    })

    test('sends the reference images of the page cast, most frequent first, and hints per panel', async () => {
      const { provider, seen } = counting()
      const { generation, store, library } = setup(provider)
      const ref = await library.putAsset(sample.id, new Blob(['ref'], { type: 'image/png' }))
      const once = { id: 'chr_once', name: '一度', shortName: '一', referenceRef: ref }
      const often = { id: 'chr_often', name: '何度も', shortName: '何', referenceRef: ref }
      const castOf = (i: number) => (i === 0 ? [once.id] : i < 4 ? [often.id] : [])
      store.applyPatch([
        { op: 'add', path: '/characters/-', value: once },
        { op: 'add', path: '/characters/-', value: often },
        { op: 'add', path: '/episodes/0/pages/0/cast', value: [once.id] },
        ...pagePanels(store).flatMap((_, i) =>
          castOf(i).length > 0
            ? [
                {
                  op: 'add' as const,
                  path: `/episodes/0/pages/0/panels/${i}/cast`,
                  value: castOf(i),
                },
              ]
            : [],
        ),
      ])
      generation.setUseHint(sample.id, panelId, false)
      await generation.generateAll(all(store))
      expect(seen[0]?.characterRefs?.map((r) => r.characterId)).toEqual([often.id, once.id])
      expect(seen[0]?.hints).toBeDefined()
      expect(seen[0]?.hints).not.toHaveProperty(panelId)
      expect(Object.keys(seen[0]?.hints ?? {}).length).toBeGreaterThan(0)
    })

    test('sends the scene of each panel from the first panel with one', async () => {
      const { provider, seen } = counting()
      const { generation, store } = setup(provider)
      await generation.generateAll(all(store, true))
      expect(seen[0]).not.toHaveProperty('scenes')

      store.applyPatch([
        { op: 'add', path: '/episodes/0/pages/0/panels/2/scene', value: '夜・帰り道' },
      ])
      await generation.generateAll(all(store, true))
      const later = pagePanels(store).filter((p) => p.order >= 3)
      expect(seen[1]?.scenes).toEqual(Object.fromEntries(later.map((p) => [p.id, '夜・帰り道'])))
    })

    test('a page failure notifies once with the number of panels and leaves the project untouched', async () => {
      const { generation, store, notify } = setup({
        generatePageArt: async () => {
          throw new Error('quota exceeded')
        },
      })
      const before = store.get()
      expect(await generation.generateAll(all(store))).toMatchObject({ failed: 6, done: 0 })
      expect(store.get()).toBe(before)
      expect(notify).toHaveBeenCalledTimes(1)
      expect(notify).toHaveBeenCalledWith(
        m.web_generate_batch_failed({ count: 6, reason: 'quota exceeded' }),
        {
          signIn: false,
        },
      )
    })

    test('a second batch of the same scope is busy and does not count as done', async () => {
      let release = () => {}
      let started = () => {}
      const called = new Promise<void>((resolve) => {
        started = resolve
      })
      const fake = createFakeImageProvider()
      const { generation, store, onBatchDone } = setup({
        async generatePageArt(req) {
          started()
          await new Promise<void>((resolve) => {
            release = resolve
          })
          return fake.generatePageArt(req)
        },
      })
      const pending = generation.generateAll(all(store))
      await called
      expect(await generation.generateAll(all(store))).toBe('busy')
      expect(onBatchDone).not.toHaveBeenCalled()
      release()
      expect(await pending).toMatchObject({ done: 6 })
      expect(onBatchDone).toHaveBeenCalledOnce()
    })

    test('a panel removed while the page is generated is counted as failed, the rest get art', async () => {
      let release = () => {}
      let started = () => {}
      const called = new Promise<void>((resolve) => {
        started = resolve
      })
      const fake = createFakeImageProvider()
      const { generation, store, notify } = setup({
        async generatePageArt(req) {
          started()
          await new Promise<void>((resolve) => {
            release = resolve
          })
          return fake.generatePageArt(req)
        },
      })
      const pending = generation.generateAll(all(store))
      await called
      store.applyPatch([{ op: 'remove', path: '/episodes/0/pages/0/panels/0' }])
      release()
      expect(await pending).toMatchObject({ done: 5, failed: 1 })
      expect(pagePanels(store).map((p) => p.arts.length)).toEqual([1, 1, 1, 1, 1])
      expect(notify).toHaveBeenCalledWith(
        m.web_generate_batch_failed({ count: 1, reason: m.web_generate_panel_gone() }),
        {
          signIn: false,
        },
      )
    })

    test('cancel drops the page reply without a patch', async () => {
      let started = () => {}
      const called = new Promise<void>((resolve) => {
        started = resolve
      })
      const { generation, store, notify } = setup({
        generatePageArt: () => {
          started()
          return new Promise(() => {})
        },
      })
      const pending = generation.generateAll(all(store))
      await called
      expect(generatingPage(generation.generating.getState(), sample.id, pageId)).toBe(true)
      generation.cancel(sample.id, `page/${pageId}`)
      expect(await pending).toMatchObject({ canceled: 6, done: 0 })
      expect(pagePanels(store).every((p) => p.arts.length === 0)).toBe(true)
      expect(notify).not.toHaveBeenCalled()
      expect(batchRunning(generation.generating.getState(), sample.id, `page/${pageId}`)).toBe(
        false,
      )
      expect(generatingPage(generation.generating.getState(), sample.id, pageId)).toBe(false)
    })
  })

  test('addArtPatch drops a parentId that is no longer in arts', () => {
    const art: PanelArt = {
      id: 'art_new',
      ref: 'blob:x',
      provider: 'fake',
      prompt: 'p',
      createdAt: NOW,
      parentId: 'art_gone',
      instruction: 'i',
    }
    const patch = addArtPatch(sample, pageId, panelId, art)
    expect(patch).toEqual([
      {
        op: 'add',
        path: '/episodes/0/pages/0/panels/0/arts/-',
        value: { ...art, parentId: undefined },
      },
      { op: 'add', path: '/episodes/0/pages/0/panels/0/artId', value: 'art_new' },
    ])
    expect(patch[0]?.value).not.toHaveProperty('parentId')
  })
}
