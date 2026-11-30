import { m } from '@manga/i18n'
import { expect, type Locator, type Page, test } from '@playwright/test'
import {
  addPage,
  createProject,
  openEpisode,
  openPage,
  panelInspector,
  selectPanel,
  waitSaved,
} from './app'
import { fakeGoogleAccount, signIn, uniqueUser, waitSynced } from './cloud'

const comments = (page: Page): Locator => page.locator('[data-section="comments"]')

const thread = (page: Page, body: string): Locator =>
  comments(page).locator('[data-comment-thread]').filter({ hasText: body })

/** 書いた変更をクラウドに送り終えるまで待つ */
async function waitUploaded(page: Page): Promise<void> {
  await waitSaved(page)
  await waitSynced(page)
}

/**
 * 他のブラウザの変更がクラウドから届くまで読み直す。
 * クラウドは開いている間に変更を流し込まないので、届いたかは読み直して確かめる
 */
async function reloadUntil(page: Page, check: () => Promise<void>): Promise<void> {
  await expect(async () => {
    await page.reload()
    await check()
  }).toPass({ timeout: 60_000 })
}

test('owner がコマに書いた赤入れが commenter に届いて返信でき、対応済みにすると両方の一覧から消える。commenter はコマを動かせない', async ({
  browser,
}) => {
  const owner = await browser.newContext()
  const commenter = await browser.newContext()
  await fakeGoogleAccount(owner, uniqueUser())
  await fakeGoogleAccount(commenter, uniqueUser())
  const a = await owner.newPage()
  const b = await commenter.newPage()
  const title = `e2e 赤入れ ${Date.now()}`
  const body = '1 コマ目をもっと引きで'
  const reply = '引きにしました'

  await signIn(a)
  await createProject(a, title)
  await addPage(a)
  await openPage(a, 1)
  await selectPanel(a, 1)
  await comments(a).getByRole('textbox', { name: m.web_comments_write() }).fill(body)
  await comments(a).getByRole('button', { name: m.web_comments_write(), exact: true }).click()
  await expect(thread(a, body)).toContainText(m.web_comments_target_panel({ n: 1 }))
  await expect(comments(a).locator('summary')).toHaveText(m.web_comments_section({ count: 1 }))
  await waitUploaded(a)

  // メールアドレスを決めない招待リンクで commenter として参加させる
  await a.goto(`${new URL(a.url()).pathname}?settings=project`)
  const settings = a.getByRole('dialog', { name: m.web_project_settings() })
  await settings.getByLabel(m.web_sharing_role()).selectOption('commenter')
  await settings.getByRole('button', { name: m.web_sharing_create_invite_link() }).click()
  const link = await settings
    .getByRole('textbox', { name: m.web_sharing_invite_link() })
    .inputValue()
  await settings.getByRole('button', { name: m.close() }).click()

  await signIn(b)
  await b.goto(new URL(link).pathname)
  await b.getByRole('button', { name: m.web_invite_join() }).click()
  await openEpisode(b, m.web_episode_default_title({ number: 1 }))
  await expect(
    b.getByText(m.web_episode_open_comments({ count: 1 }), { exact: true }),
  ).toBeVisible()
  await openPage(b, 1)

  // 指摘のひも付け先を押すと、そのコマを選ぶ
  await thread(b, body)
    .getByRole('button', { name: m.web_comments_target_panel({ n: 1 }) })
    .click()
  await expect(
    panelInspector(b).getByText(m.inspector_panel_title({ order: 1 }), { exact: true }),
  ).toBeVisible()
  await thread(b, body).getByRole('textbox', { name: m.web_comments_reply() }).fill(reply)
  await thread(b, body).getByRole('button', { name: m.web_comments_reply(), exact: true }).click()
  await expect(thread(b, body)).toContainText(reply)
  await waitUploaded(b)

  await reloadUntil(a, () => expect(thread(a, body)).toContainText(reply, { timeout: 5_000 }))
  await thread(a, body).getByRole('button', { name: m.web_comments_resolve() }).click()
  await expect(thread(a, body)).toHaveCount(0)
  await expect(comments(a).locator('summary')).toHaveText(m.web_comments_section({ count: 0 }))
  await waitUploaded(a)

  await reloadUntil(b, () =>
    expect(comments(b).locator('summary')).toHaveText(m.web_comments_section({ count: 0 }), {
      timeout: 5_000,
    }),
  )
  await expect(thread(b, body)).toHaveCount(0)
  // 対応済みは「対応済みを表示」で読める
  await comments(b).getByRole('checkbox', { name: m.web_comments_show_resolved() }).check()
  await expect(thread(b, body)).toContainText(reply)

  // commenter がコマを動かそうとしても断られ、コマは元の位置に残る
  const panel = b.locator('[data-panel-id]').first()
  const before = await panel.boundingBox()
  if (!before) throw new Error('panel is not rendered')
  const from = { x: before.x + before.width * 0.3, y: before.y + before.height * 0.3 }
  await b.mouse.click(from.x, from.y)
  await b.mouse.move(from.x, from.y)
  await b.mouse.down()
  await b.mouse.move(from.x + 40, from.y + 20, { steps: 8 })
  await b.mouse.up()
  await expect(b.getByText(m.web_restricted_commenter(), { exact: true }).first()).toBeVisible()
  await expect.poll(() => panel.boundingBox()).toEqual(before)

  await owner.close()
  await commenter.close()
})
