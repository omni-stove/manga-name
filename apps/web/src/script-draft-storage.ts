import { type ID, type ScriptDraft, ScriptDraftSchema } from '@manga/schema'
import { readStorage, removeStorage, writeStorage } from './use-stored-flag'

const draftKey = (episodeId: ID) => `manga.draft.${episodeId}`

/** 話の「脚本から下書き」で入れている途中の内容をこのブラウザに残す。プロジェクトには入れない */
export function saveScriptDraft(episodeId: ID, draft: ScriptDraft): void {
  writeStorage(draftKey(episodeId), JSON.stringify(draft))
}

/** このブラウザに残した話の「脚本から下書き」の内容。無いか読めなければ undefined */
export function loadScriptDraft(episodeId: ID): ScriptDraft | undefined {
  const stored = readStorage(draftKey(episodeId))
  if (stored === null) return undefined
  try {
    const parsed = ScriptDraftSchema.safeParse(JSON.parse(stored))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

/** このブラウザに残した話の「脚本から下書き」の内容を消す */
export function clearScriptDraft(episodeId: ID): void {
  removeStorage(draftKey(episodeId))
}

/** 残すものが無い内容か。脚本、ページ数、トーンが空で、ページ割りも無い */
export function isEmptyScriptDraft(draft: ScriptDraft): boolean {
  return (
    draft.script.trim() === '' &&
    draft.pageCountText.trim() === '' &&
    draft.tone.trim() === '' &&
    draft.plans.length === 0
  )
}

if (import.meta.vitest) {
  const { expect, onTestFinished, test, vi } = import.meta.vitest
  const { newId } = await import('@manga/schema')

  const stubStorage = () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    })
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
  }

  const draft: ScriptDraft = {
    script: 'A「おはよう」',
    pageCountText: '2',
    tone: '静か',
    plans: [
      {
        note: '朝',
        script: 'A「おはよう」',
        cast: [],
        lines: [{ text: 'おはよう', shape: 'normal' }],
      },
      // 直している途中の空の欄も残す
      { note: '', script: '', cast: [], lines: [{ text: '', shape: 'normal' }] },
    ],
    planned: { script: 'A「おはよう」', pageCount: 2 },
  }

  test('saveScriptDraft and loadScriptDraft keep a draft per episode', () => {
    stubStorage()
    const episodeId = newId()
    const other = newId()
    expect(loadScriptDraft(episodeId)).toBeUndefined()
    saveScriptDraft(episodeId, draft)
    expect(loadScriptDraft(episodeId)).toEqual(draft)
    expect(loadScriptDraft(other)).toBeUndefined()
    const otherDraft = { script: 'B', pageCountText: '', tone: '', plans: [] }
    saveScriptDraft(other, otherDraft)
    expect(loadScriptDraft(episodeId)).toEqual(draft)
    expect(loadScriptDraft(other)).toEqual(otherDraft)
  })

  test('loadScriptDraft drops broken or misshapen values', () => {
    stubStorage()
    const episodeId = newId()
    localStorage.setItem(`manga.draft.${episodeId}`, '{')
    expect(loadScriptDraft(episodeId)).toBeUndefined()
    localStorage.setItem(`manga.draft.${episodeId}`, JSON.stringify({ script: 1 }))
    expect(loadScriptDraft(episodeId)).toBeUndefined()
    localStorage.setItem(
      `manga.draft.${episodeId}`,
      JSON.stringify({ ...draft, plans: [{ note: 'a', script: 'b', cast: [], lines: [{}] }] }),
    )
    expect(loadScriptDraft(episodeId)).toBeUndefined()
  })

  test('clearScriptDraft removes only the episode draft', () => {
    stubStorage()
    const episodeId = newId()
    const other = newId()
    saveScriptDraft(episodeId, draft)
    saveScriptDraft(other, draft)
    clearScriptDraft(episodeId)
    expect(loadScriptDraft(episodeId)).toBeUndefined()
    expect(loadScriptDraft(other)).toEqual(draft)
  })

  test('isEmptyScriptDraft', () => {
    expect(isEmptyScriptDraft({ script: ' ', pageCountText: '', tone: '', plans: [] })).toBe(true)
    expect(isEmptyScriptDraft({ ...draft, plans: [] })).toBe(false)
    expect(isEmptyScriptDraft(draft)).toBe(false)
  })
}
