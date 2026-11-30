import { z } from 'zod'
import { SFX_SCALE_MAX, SFX_SCALE_MIN } from './sfx-lettering'

export const SCHEMA_VERSION = 36 as const

export const IdSchema = z.string().min(1)
export const IsoDateSchema = z.iso.datetime()

/** 0..1 の正規化座標。ページ座標もコマ内座標も同じ範囲 */
const unit = z.number().min(0).max(1)

export const PointSchema = z.object({ x: unit, y: unit })
export const SizeSchema = z.object({ w: unit, h: unit })
export const RectSchema = z.object({ x: unit, y: unit, w: unit, h: unit })

export const ReadingDirectionSchema = z.enum(['rtl', 'ltr'])

export const DiagnosisConfigSchema = z.object({
  pathBand: z.number().min(0),
  requireStrongForOk: z.boolean(),
})

export const ProjectSettingsSchema = z.object({
  direction: ReadingDirectionSchema,
  pageSize: z.object({
    w: z.number().positive(),
    h: z.number().positive(),
    unit: z.literal('mm'),
  }),
  dpi: z.number().int().positive(),
  diagnosis: DiagnosisConfigSchema.partial().optional(),
  /** 全キャラに共通する絵柄や頭身。キャラごとの外見（Character.appearance）と一緒に生成に渡す */
  characterDesign: z.string().optional(),
})

export const CharacterSchema = z.object({
  id: IdSchema,
  name: z.string(),
  shortName: z.string(),
  appearance: z.string().optional(),
  referenceRef: z.string().optional(),
  note: z.string().optional(),
})

const order = z.number().int().min(1)

/**
 * セリフの書体。gothic はゴシック、bold は太ゴシック、mincho は明朝、rounded は丸ゴシック、hand は手書き風。
 * 画面には messages/schema の `bubble_typeface_<値>` で出す
 */
export const BubbleTypefaceSchema = z.enum(['gothic', 'bold', 'mincho', 'rounded', 'hand'])

export const BubbleSchema = z.object({
  id: IdSchema,
  order,
  speakerId: IdSchema.optional(),
  text: z.string(),
  /** cold は角の尖った冷たい声、weak はしぼんだ弱々しい声。画面には messages/schema の `bubble_shape_<値>` で出す */
  shape: z.enum([
    'normal',
    'shout',
    'thought',
    'whisper',
    'tremble',
    'electronic',
    'urchin',
    'narration',
    'monologue',
    'none',
    'cold',
    'weak',
  ]),
  pos: PointSchema,
  size: SizeSchema,
  /** しっぽの先端。1 本ずつ描く。最後の要素を最後に触ったしっぽとして「しっぽを消す」が消す */
  tails: z.array(PointSchema).optional(),
  /** 省略は形に合わせる（bubbleTypeface） */
  typeface: BubbleTypefaceSchema.optional(),
  /** フキダシの地の色。黒は体としっぽを黒で塗り、セリフを白で描く。地を持たない形（none）では無視する。省略は白 */
  fill: z.enum(['black']).optional(),
  /** セリフの組み方向。横書きは左から右へ書き、上から下へ行を送る。省略は縦書き */
  writing: z.enum(['horizontal']).optional(),
  /**
   * 細い首でつなぐ、同じコマのフキダシの id。同じ話者が間を置いて続けて喋るときに使う。
   * joinedTo で辿れるフキダシを 1 つの輪郭に描く（bubbleGroups）。首はこのフキダシの地の色と線で描く
   */
  joinedTo: IdSchema.optional(),
  overflow: z.boolean().optional(),
  locked: z.boolean().optional(),
})

export const PanelArtSchema = z.object({
  id: IdSchema,
  ref: z.string(),
  provider: z.string(),
  prompt: z.string(),
  instruction: z.string().optional(),
  parentId: IdSchema.optional(),
  createdAt: IsoDateSchema,
})

export const SweepSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('centre'), y: unit }),
  z.object({ kind: z.literal('polyline'), points: z.array(PointSchema) }),
])

export const FocusKindSchema = z.enum(['face', 'keyObject', 'sfx', 'mark'])

/**
 * 漫符の種類。sweat は汗、anger は怒りマーク、question はハテナ、exclaim はビックリ、sigh はため息。
 * 画面には messages/schema の `focus_point_mark_<値>` で出す
 */
export const FocusMarkSchema = z.enum(['sweat', 'anger', 'question', 'exclaim', 'sigh'])

/**
 * コマの中で目を引く点。pos はコマ内座標、weight は目の引き具合。
 * sfx の label は描き文字として（sfxLetterings）、mark は漫符として（markShapes）紙面に描く。
 * face と keyObject は紙面に描かない。rotation は描き文字と漫符に、typeface と scale は描き文字にだけ、
 * mark は漫符にだけ効く
 */
export const FocusPointSchema = z.object({
  id: IdSchema,
  kind: FocusKindSchema,
  label: z.string(),
  pos: PointSchema,
  weight: unit,
  characterId: IdSchema.optional(),
  /** 描き文字と漫符の傾き。度で、正は時計回り。省略は 0 */
  rotation: z.number().min(-180).max(180).optional(),
  /** 描き文字の書体。省略は SFX_TYPEFACE */
  typeface: BubbleTypefaceSchema.optional(),
  /** weight から決めた描き文字の大きさに掛ける倍率。省略は 1 */
  scale: z.number().min(SFX_SCALE_MIN).max(SFX_SCALE_MAX).optional(),
  /** 漫符の種類。省略は DEFAULT_MARK */
  mark: FocusMarkSchema.optional(),
  locked: z.boolean().optional(),
})

/**
 * コマの枠線。none は枠線を引かず、他のコマを上に重ねる下敷きの大ゴマにもなる。
 * round（角丸）、wavy（波線）、soft（ぼかし）は回想・夢、cloud（雲形）は空想や夢想、dashed（破線）、double（二重線）は過去や画面の中に使う。
 * soft は枠線を引かず、絵の縁を紙の地の色へぼかす。画面には messages/schema の `panel_frame_<値>` で出す
 */
export const PanelFrameSchema = z.enum([
  'none',
  'round',
  'wavy',
  'dashed',
  'double',
  'soft',
  'cloud',
])
/** コマの地の色。黒は暗転や無音の間に使う。絵があれば絵が上に乗る。effect が beta_flash のコマは省略でも黒い */
export const PanelFillSchema = z.enum(['black'])
/**
 * コマに描く効果線。focus_lines（集中線）は焦点へ向かう放射状の線、speed_lines（スピード線）は動きの向きに平行な線、
 * beta_flash（ベタフラ）はコマの地を黒で塗り、焦点から放射状に白い線を描くフラッシュ。
 * vertical_lines（縦線）は落胆や気まずさ、crosshatch（カケアミ）は暗い心理、sparkle（キラキラ）と flowers（花）は
 * ときめきや華やかさに使う。画面には messages/schema の `panel_effect_<値>` で出す
 */
export const PanelEffectSchema = z.enum([
  'focus_lines',
  'speed_lines',
  'beta_flash',
  'vertical_lines',
  'crosshatch',
  'sparkle',
  'flowers',
])
/** コマの絵に掛ける色調。sepia は茶色、faded は色を抜いて薄くし、回想に使う。画面には `page_tone_<値>` で出す */
export const PageToneSchema = z.enum(['sepia', 'faded'])
/** コマの絵に掛ける色調。none はページに色調があってもそのコマには掛けない。画面には `panel_tone_<値>` で出す */
export const PanelToneSchema = z.enum([...PageToneSchema.options, 'none'])

export const VectorKindSchema = z.enum(['gaze', 'motion', 'speed'])
/**
 * コマの寄り（画面に人物をどこまで入れるか）。extreme_long は人物が点になる超ロング、extreme_close_up は顔の一部だけの大アップ、
 * insert は物のアップ。画面には messages/schema の `panel_camera_<値>` で出す
 */
export const CameraSchema = z.enum([
  'extreme_long',
  'long',
  'middle',
  'bust',
  'close_up',
  'extreme_close_up',
  'insert',
])
/**
 * コマのカメラの角度。low はアオリ、high は俯瞰、bird は真上からの真俯瞰、worm は真下からの真アオリ、
 * dutch は画面を傾けた構図、pov は人物の目から見た主観、over_shoulder は人物の肩越し。
 * 画面には messages/schema の `panel_angle_<値>` で出す
 */
export const AngleSchema = z.enum(['low', 'high', 'bird', 'worm', 'dutch', 'pov', 'over_shoulder'])
export const StrengthSchema = z.enum(['strong', 'weak'])

export const VectorSchema = z.object({
  id: IdSchema,
  kind: VectorKindSchema,
  from: PointSchema,
  to: PointSchema,
  strength: StrengthSchema,
  sourceFocusId: IdSchema.optional(),
  targetFocusId: IdSchema.optional(),
  locked: z.boolean().optional(),
})

export const ReferenceImageSchema = z.object({
  ref: z.string(),
  opacity: unit,
  visible: z.boolean(),
})

export const StrokeSchema = z.object({
  id: IdSchema,
  points: z.array(PointSchema),
  width: z.number().positive(),
  color: z.enum(['ink', 'red', 'blue']),
  /**
   * ペンで描いた線の点ごとの筆圧（0..1）。points と同じ並びで、無い線と足りない点は一定の太さ（筆圧 0.5）で描く。
   * Point に持たせないのは、コマやフキダシの頂点にも使う Point の形を変えずに済ませるため
   */
  pressure: z.array(unit).optional(),
})

/** コマの中のキャラの芝居（表情・動き）。例「振り向いて驚く」 */
export const PanelActingSchema = z.object({
  characterId: IdSchema,
  text: z.string(),
})

/** 手描きの塗り。points はページ座標の閉じた多角形。black はベタ、gray はトーン */
export const FillSchema = z.object({
  id: IdSchema,
  points: z.array(PointSchema).min(3),
  color: z.enum(['black', 'gray']),
})

/**
 * 赤入れのひも付け先。page はページ全体、panel はコマ、bubble はコマの中のフキダシ。
 * 指す先が消えていてもスキーマでは断らず、画面ではページへの指摘として扱う（commentTarget）
 */
export const CommentTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('page') }),
  z.object({ kind: z.literal('panel'), panelId: IdSchema }),
  z.object({ kind: z.literal('bubble'), panelId: IdSchema, bubbleId: IdSchema }),
])

/** 赤入れへの返信。authorName は書いたときの表示名で、後から名前が変わっても書き換えない */
export const CommentReplySchema = z.object({
  id: IdSchema,
  authorId: IdSchema,
  authorName: z.string(),
  createdAt: IsoDateSchema,
  body: z.string(),
})

/**
 * 赤入れ（ページへの指摘とその返信）。authorId と resolvedBy はユーザーの id。
 * resolvedAt を持つものが対応済みで、再オープンすると resolvedAt と resolvedBy を外す
 */
export const CommentThreadSchema = z.object({
  id: IdSchema,
  target: CommentTargetSchema,
  authorId: IdSchema,
  authorName: z.string(),
  createdAt: IsoDateSchema,
  body: z.string(),
  replies: z.array(CommentReplySchema),
  resolvedAt: IsoDateSchema.optional(),
  resolvedBy: IdSchema.optional(),
})

type RefineCtx = z.RefinementCtx
type Path = (string | number)[]

const addIssue = (ctx: RefineCtx, path: Path, message: string) =>
  ctx.addIssue({ code: 'custom', path, message })

const checkUniqueOrder = (ctx: RefineCtx, items: { order: number }[], path: Path) => {
  const seen = new Set<number>()
  items.forEach((item, i) => {
    if (seen.has(item.order))
      addIssue(ctx, [...path, i, 'order'], `order ${item.order} is duplicated`)
    seen.add(item.order)
  })
}

// Panel の参照整合は Panel 単体で閉じるのでここで検証する。characters への参照だけは Project が持つ
const PanelBaseSchema = z.object({
  id: IdSchema,
  order,
  rect: RectSchema,
  shape: z.array(PointSchema).min(3).optional(),
  /**
   * 絵を枠の外へはみ出させる範囲（ページの正規化座標の多角形）。絵はコマの輪郭に加えてこの中にも、枠線より上に描く。
   * 絵を cover で置く範囲はコマの rect のままなので、多角形のうち絵の外の部分には何も描かない
   */
  breakout: z.array(PointSchema).min(3).optional(),
  fill: PanelFillSchema.optional(),
  /** 枠線。省略は実線の枠 */
  frame: PanelFrameSchema.optional(),
  /**
   * シーンの見出し（場所と時間帯）。シーンが変わる最初のコマにだけ持たせ、読み順で次に持つコマの手前までが同じシーン。
   * コマが属するシーンは sceneOf で引く。空白だけの見出しは持たないものとみなす
   */
  scene: z.string().optional(),
  /** セリフも動きも無い「間」のコマ */
  beat: z.literal(true).optional(),
  /**
   * 絵を持たない、文字だけのコマ。arts と artId は残すが描かず（currentArt）、絵を生成しない。
   * 地は fill と effect で、文字は shape が none か narration のフキダシで表す
   */
  noArt: z.literal(true).optional(),
  /** 絵の上、フキダシと枠線の下に描く効果線。省略は描かない */
  effect: PanelEffectSchema.optional(),
  /** 絵に掛ける色調。ページの tone を上書きし、ページの一部のコマだけを回想にする。省略はページの tone に従う */
  tone: PanelToneSchema.optional(),
  bubbles: z.array(BubbleSchema),
  note: z.string().optional(),
  camera: CameraSchema.optional(),
  /** 省略は目の高さ */
  angle: AngleSchema.optional(),
  arts: z.array(PanelArtSchema),
  artId: IdSchema.optional(),
  focusPoints: z.array(FocusPointSchema),
  vectors: z.array(VectorSchema),
  sweep: SweepSchema.optional(),
  cast: z.array(IdSchema).optional(),
  /** 登場キャラごとの芝居。空の芝居は要素ごと持たない */
  acting: z.array(PanelActingSchema).optional(),
  locked: z.boolean().optional(),
})

export const PanelSchema = PanelBaseSchema.superRefine((panel, ctx) => {
  const artIds = new Set(panel.arts.map((a) => a.id))
  if (panel.artId !== undefined && !artIds.has(panel.artId)) {
    addIssue(ctx, ['artId'], `artId ${panel.artId} is not in arts`)
  }
  panel.arts.forEach((art, i) => {
    if (art.parentId !== undefined && !artIds.has(art.parentId)) {
      addIssue(ctx, ['arts', i, 'parentId'], `parentId ${art.parentId} is not in arts`)
    }
  })

  const focusIds = new Set([
    ...panel.focusPoints.map((f) => f.id),
    ...panel.bubbles.map((b) => b.id),
  ])
  panel.vectors.forEach((v, i) => {
    for (const key of ['sourceFocusId', 'targetFocusId'] as const) {
      const id = v[key]
      if (id !== undefined && !focusIds.has(id)) {
        addIssue(
          ctx,
          ['vectors', i, key],
          `${key} ${id} is not a FocusPoint or Bubble of this panel`,
        )
      }
    }
  })

  const bubbleIds = new Set(panel.bubbles.map((b) => b.id))
  panel.bubbles.forEach((b, i) => {
    if (b.joinedTo === undefined) return
    if (b.joinedTo === b.id) {
      addIssue(ctx, ['bubbles', i, 'joinedTo'], `joinedTo ${b.joinedTo} is the bubble itself`)
    } else if (!bubbleIds.has(b.joinedTo)) {
      addIssue(
        ctx,
        ['bubbles', i, 'joinedTo'],
        `joinedTo ${b.joinedTo} is not a Bubble of this panel`,
      )
    }
  })

  checkUniqueOrder(ctx, panel.bubbles, ['bubbles'])
})

const PageBaseSchema = z.object({
  id: IdSchema,
  /**
   * 見開きのページ。正規化座標は 2 ページ分（幅 2 倍）の紙面に対してとり、ノンブルは 2 つ使う。
   * 左右のページに分けないのは、ノドをまたぐコマを 1 つのコマのまま持つため
   */
  spread: z.literal(true).optional(),
  /** 紙の地の色。黒は間白とタチキリの外を黒ベタにし、回想のページに使う。省略は白 */
  ground: z.enum(['black']).optional(),
  /** コマの絵に掛ける色調。フキダシと枠には掛けない。省略は生成したままの色 */
  tone: PageToneSchema.optional(),
  /** 紙面全体に重ねるトーン。gray はフキダシと間白も含めて灰色を乗算で重ね、回想のページに使う。省略は重ねない */
  overlay: z.enum(['gray']).optional(),
  panels: z.array(PanelSchema),
  reference: ReferenceImageSchema.optional(),
  scribbles: z.array(StrokeSchema),
  /** 原作者の下描き。コメント用の scribbles と分け、コマとフキダシへの変換元にする */
  sketch: z.array(StrokeSchema).optional(),
  /** ベタとトーンの塗り。コマの絵の上、フキダシと枠線の下に描き、コマの輪郭では切らない */
  fills: z.array(FillSchema).optional(),
  /** 赤入れ。scribbles と同じく commenter も書ける */
  comments: z.array(CommentThreadSchema).optional(),
  note: z.string().optional(),
  /** このページに当たる脚本の原文（ト書きとセリフ）。`note` は作業のメモで、脚本とは分けて持つ */
  script: z.string().optional(),
  /** 柱。ページの欄外に置く、あおりや作者の言葉の短い文。省略は置かない */
  hashira: z.string().optional(),
  cast: z.array(IdSchema).optional(),
})

export const PageSchema = PageBaseSchema.superRefine((page, ctx) => {
  checkUniqueOrder(ctx, page.panels, ['panels'])
})

/** 登録したコマ割り。コマの枠だけを持ち、絵やフキダシは持たない */
const LayoutTemplateBaseSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  panels: z.array(PanelBaseSchema.pick({ order: true, rect: true, shape: true })),
})

export const LayoutTemplateSchema = LayoutTemplateBaseSchema.superRefine((template, ctx) => {
  checkUniqueOrder(ctx, template.panels, ['panels'])
})

export const EpisodeSchema = z.object({
  id: IdSchema,
  title: z.string(),
  /** 1 ページ目を右ページにする。既定は左ページ。掲載誌の台割で決まるので話ごとに持つ */
  startsRight: z.literal(true).optional(),
  pages: z.array(PageSchema),
})

export const ProjectBaseSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: IdSchema,
  title: z.string(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
  settings: ProjectSettingsSchema,
  characters: z.array(CharacterSchema),
  episodes: z.array(EpisodeSchema),
  layoutTemplates: z.array(LayoutTemplateSchema).optional(),
})

export const ProjectSchema = ProjectBaseSchema.superRefine((project, ctx) => {
  const characterIds = new Set(project.characters.map((c) => c.id))
  project.episodes.forEach((episode, ei) => {
    episode.pages.forEach((page, pi) => {
      page.cast?.forEach((id, ci) => {
        if (!characterIds.has(id)) {
          addIssue(
            ctx,
            ['episodes', ei, 'pages', pi, 'cast', ci],
            `cast ${id} is not in characters`,
          )
        }
      })
      page.panels.forEach((panel, ni) => {
        const base: Path = ['episodes', ei, 'pages', pi, 'panels', ni]
        panel.bubbles.forEach((b, bi) => {
          if (b.speakerId !== undefined && !characterIds.has(b.speakerId)) {
            addIssue(
              ctx,
              [...base, 'bubbles', bi, 'speakerId'],
              `speakerId ${b.speakerId} is not in characters`,
            )
          }
        })
        panel.focusPoints.forEach((f, fi) => {
          if (f.characterId !== undefined && !characterIds.has(f.characterId)) {
            addIssue(
              ctx,
              [...base, 'focusPoints', fi, 'characterId'],
              `characterId ${f.characterId} is not in characters`,
            )
          }
        })
        panel.cast?.forEach((id, ci) => {
          if (!characterIds.has(id)) {
            addIssue(ctx, [...base, 'cast', ci], `cast ${id} is not in characters`)
          }
        })
        panel.acting?.forEach((a, ai) => {
          if (!characterIds.has(a.characterId)) {
            addIssue(
              ctx,
              [...base, 'acting', ai, 'characterId'],
              `characterId ${a.characterId} is not in characters`,
            )
          }
        })
      })
    })
  })
})

export type ID = z.infer<typeof IdSchema>
export type ISODate = z.infer<typeof IsoDateSchema>
export type Point = z.infer<typeof PointSchema>
export type Size = z.infer<typeof SizeSchema>
export type Rect = z.infer<typeof RectSchema>
export type ReadingDirection = z.infer<typeof ReadingDirectionSchema>
export type DiagnosisConfig = z.infer<typeof DiagnosisConfigSchema>
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>
export type Character = z.infer<typeof CharacterSchema>
export type Bubble = z.infer<typeof BubbleSchema>
export type PanelArt = z.infer<typeof PanelArtSchema>
export type Sweep = z.infer<typeof SweepSchema>
export type FocusKind = z.infer<typeof FocusKindSchema>
export type FocusMark = z.infer<typeof FocusMarkSchema>
export type FocusPoint = z.infer<typeof FocusPointSchema>
export type VectorKind = z.infer<typeof VectorKindSchema>
export type Camera = z.infer<typeof CameraSchema>
export type Angle = z.infer<typeof AngleSchema>
export type Strength = z.infer<typeof StrengthSchema>
export type Vector = z.infer<typeof VectorSchema>
export type ReferenceImage = z.infer<typeof ReferenceImageSchema>
export type Stroke = z.infer<typeof StrokeSchema>
export type Fill = z.infer<typeof FillSchema>
export type PanelActing = z.infer<typeof PanelActingSchema>
export type CommentTarget = z.infer<typeof CommentTargetSchema>
export type CommentReply = z.infer<typeof CommentReplySchema>
export type CommentThread = z.infer<typeof CommentThreadSchema>
export type Panel = z.infer<typeof PanelSchema>
export type Page = z.infer<typeof PageSchema>
export type LayoutTemplate = z.infer<typeof LayoutTemplateSchema>
export type Episode = z.infer<typeof EpisodeSchema>
export type Project = z.infer<typeof ProjectSchema>

if (import.meta.vitest) {
  const { describe, expect, test } = import.meta.vitest

  const loadFixture = async (): Promise<Project> => {
    const { default: fixture } = await import('../../../fixtures/sample-page-01.json')
    return ProjectSchema.parse(fixture.project)
  }

  const panel = (project: Project, index: number): Panel => {
    const p = project.episodes[0]?.pages[0]?.panels[index]
    if (!p) throw new Error(`fixture has no panel ${index}`)
    return p
  }

  const issuePaths = (project: Project): string[] => {
    const result = ProjectSchema.safeParse(project)
    expect(result.success).toBe(false)
    return result.success ? [] : result.error.issues.map((i) => i.path.join('.'))
  }

  const panelPath = (index: number, rest: string) => `episodes.0.pages.0.panels.${index}.${rest}`

  test('fixtures/sample-page-01.json passes ProjectSchema.parse', async () => {
    const project = await loadFixture()
    expect(project.episodes[0]?.pages[0]?.panels).toHaveLength(6)
  })

  describe('reference integrity', () => {
    test('artId must be in arts', async () => {
      const project = await loadFixture()
      panel(project, 0).artId = 'art_missing'
      expect(issuePaths(project)).toContain(panelPath(0, 'artId'))
    })

    test('PanelArt.parentId must be in the same panel arts', async () => {
      const project = await loadFixture()
      panel(project, 0).arts.push({
        id: 'art_1',
        ref: 'blob:1',
        provider: 'fake',
        prompt: 'p',
        parentId: 'art_missing',
        createdAt: '2026-10-15T00:00:00.000Z',
      })
      expect(issuePaths(project)).toContain(panelPath(0, 'arts.0.parentId'))
    })

    test('Vector focus references must be a FocusPoint or Bubble of the panel', async () => {
      const project = await loadFixture()
      const vector = panel(project, 0).vectors[0]
      if (!vector) throw new Error('fixture panel 1 has no vector')
      vector.targetFocusId = 'fp_missing'
      expect(issuePaths(project)).toContain(panelPath(0, 'vectors.0.targetFocusId'))
    })

    test('Bubble.speakerId, FocusPoint.characterId, Panel.cast, Panel.acting and Page.cast must be in characters', async () => {
      const project = await loadFixture()
      const bubble = panel(project, 5).bubbles[0]
      const focus = panel(project, 0).focusPoints[1]
      if (!bubble || !focus) throw new Error('fixture is missing the expected bubble or focus')
      bubble.speakerId = 'chr_missing'
      focus.characterId = 'chr_missing'
      panel(project, 2).cast = ['chr_missing']
      panel(project, 3).acting = [
        { characterId: 'chr_e', text: '振り向く' },
        { characterId: 'chr_missing', text: '驚く' },
      ]
      const page = project.episodes[0]?.pages[0]
      if (!page) throw new Error('fixture has no page')
      page.cast = ['chr_e', 'chr_missing']
      const paths = issuePaths(project)
      expect(paths).toContain(panelPath(5, 'bubbles.0.speakerId'))
      expect(paths).toContain(panelPath(0, 'focusPoints.1.characterId'))
      expect(paths).toContain(panelPath(2, 'cast.0'))
      expect(paths).toContain(panelPath(3, 'acting.1.characterId'))
      expect(paths).not.toContain(panelPath(3, 'acting.0.characterId'))
      expect(paths).toContain('episodes.0.pages.0.cast.1')
      expect(paths).not.toContain('episodes.0.pages.0.cast.0')
    })

    test('Bubble.joinedTo must be another Bubble of the same panel', async () => {
      const project = await loadFixture()
      const first = panel(project, 0).bubbles[0]
      const other = panel(project, 2).bubbles[0]
      if (!first || !other) throw new Error('fixture is missing the expected bubbles')
      panel(project, 0).bubbles.push({ ...first, id: 'bb_next', order: 2, joinedTo: first.id })
      expect(ProjectSchema.safeParse(project).success).toBe(true)

      first.joinedTo = first.id
      panel(project, 0).bubbles.push({ ...first, id: 'bb_far', order: 3, joinedTo: other.id })
      const paths = issuePaths(project)
      expect(paths).toContain(panelPath(0, 'bubbles.0.joinedTo'))
      expect(paths).toContain(panelPath(0, 'bubbles.2.joinedTo'))
      expect(paths).not.toContain(panelPath(0, 'bubbles.1.joinedTo'))
    })

    test('Panel.order and Bubble.order must be unique', async () => {
      const project = await loadFixture()
      panel(project, 1).order = 1
      expect(issuePaths(project)).toContain('episodes.0.pages.0.panels.1.order')

      const other = await loadFixture()
      const target = panel(other, 0)
      const first = target.bubbles[0]
      if (!first) throw new Error('fixture panel 1 has no bubble')
      target.bubbles.push({ ...first, id: 'bb_dup' })
      expect(issuePaths(other)).toContain(panelPath(0, 'bubbles.1.order'))
    })

    test('LayoutTemplate needs a name and unique panel orders', async () => {
      const project = await loadFixture()
      const rect = { x: 0, y: 0, w: 1, h: 0.5 }
      project.layoutTemplates = [
        {
          id: 'lt_1',
          name: '',
          panels: [
            { order: 1, rect },
            { order: 1, rect },
          ],
        },
      ]
      const paths = issuePaths(project)
      expect(paths).toContain('layoutTemplates.0.name')
      expect(paths).toContain('layoutTemplates.0.panels.1.order')
    })

    test('Point, Size and Rect are 0..1', async () => {
      const project = await loadFixture()
      const bubble = panel(project, 0).bubbles[0]
      if (!bubble) throw new Error('fixture panel 1 has no bubble')
      bubble.pos.x = 1.2
      panel(project, 1).rect.w = -0.1
      panel(project, 1).bubbles.push({
        ...bubble,
        id: 'bb_big',
        pos: { x: 0.5, y: 0.5 },
        size: { w: 1.5, h: 0.2 },
      })
      const paths = issuePaths(project)
      expect(paths).toContain(panelPath(0, 'bubbles.0.pos.x'))
      expect(paths).toContain(panelPath(1, 'rect.w'))
      expect(paths).toContain(panelPath(1, 'bubbles.0.size.w'))
    })

    test('Page.comments may point at panels and bubbles that no longer exist', async () => {
      const project = await loadFixture()
      const page = project.episodes[0]?.pages[0]
      if (!page) throw new Error('fixture has no page')
      const thread = {
        id: 'cm_1',
        authorId: 'usr_1',
        authorName: '担当',
        createdAt: '2026-11-30T00:00:00.000Z',
        body: 'ここを大きく',
        replies: [
          {
            id: 'cr_1',
            authorId: 'usr_2',
            authorName: '作者',
            createdAt: '2026-11-30T01:00:00.000Z',
            body: '直しました',
          },
        ],
      }
      page.comments = [
        { ...thread, target: { kind: 'page' } },
        { ...thread, id: 'cm_2', target: { kind: 'panel', panelId: 'pn_missing' } },
        {
          ...thread,
          id: 'cm_3',
          target: { kind: 'bubble', panelId: 'pn_missing', bubbleId: 'bb_missing' },
          resolvedAt: '2026-11-30T02:00:00.000Z',
          resolvedBy: 'usr_1',
        },
      ]
      expect(ProjectSchema.safeParse(project).success).toBe(true)

      page.comments = [{ ...thread, target: { kind: 'bubble', panelId: 'pn_1' } } as never]
      expect(issuePaths(project)).toContain('episodes.0.pages.0.comments.0.target.bubbleId')
    })

    test('FocusPoint.rotation is -180..180 and FocusPoint.scale is 0.25..4', async () => {
      const project = await loadFixture()
      const [first, second] = panel(project, 0).focusPoints
      if (!first || !second) throw new Error('fixture panel 1 has fewer than 2 focus points')
      Object.assign(first, { kind: 'sfx', rotation: 180, typeface: 'hand', scale: 4 })
      expect(ProjectSchema.safeParse(project).success).toBe(true)
      Object.assign(first, { rotation: 181, scale: 0.2 })
      Object.assign(second, { rotation: -181, scale: 4.5 })
      const paths = issuePaths(project)
      expect(paths).toContain(panelPath(0, 'focusPoints.0.rotation'))
      expect(paths).toContain(panelPath(0, 'focusPoints.0.scale'))
      expect(paths).toContain(panelPath(0, 'focusPoints.1.rotation'))
      expect(paths).toContain(panelPath(0, 'focusPoints.1.scale'))
    })
  })
}
