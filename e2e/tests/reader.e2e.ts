import { m } from '@manga/i18n'
import { expect, type Page, test } from '@playwright/test'
import { addPage, FIXTURE_PROJECT, importProject } from './app'

const readerPage = (page: Page, number: number) =>
  page.getByRole('figure', { name: m.web_episode_page_number({ number }), exact: true })

const counter = (page: Page, from: string) =>
  page.getByText(m.web_reader_page({ page: from, total: 3 }), { exact: true })

/** 話の画面の「読む」から読む画面に入る */
async function openReader(page: Page): Promise<void> {
  await page.getByRole('link', { name: m.web_reader_open(), exact: true }).click()
  await expect(page.getByRole('button', { name: m.web_reader_close() })).toBeVisible()
}

test('話の画面の「読む」から見開きでめくって最後まで読み、Esc で戻る。右ページから始めると 1 ページ目が右に出る', async ({
  page,
}) => {
  // フィクスチャは右綴じなので、← で次の見開きへめくる
  await importProject(page, FIXTURE_PROJECT)
  await addPage(page)
  await addPage(page)

  await openReader(page)
  await expect(counter(page, '1')).toBeVisible()
  await expect(readerPage(page, 1)).toHaveAttribute('data-side', 'left')
  await expect(readerPage(page, 2)).toBeHidden()

  await page.keyboard.press('ArrowLeft')
  await expect(counter(page, '2–3')).toBeVisible()
  await expect(readerPage(page, 2)).toHaveAttribute('data-side', 'right')
  await expect(readerPage(page, 3)).toHaveAttribute('data-side', 'left')
  // 最後の見開きより先へはめくらない
  await expect(
    page.getByRole('button', { name: m.web_reader_next(), exact: true }),
  ).toBeDisabled()
  await page.keyboard.press('ArrowLeft')
  await expect(counter(page, '2–3')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(counter(page, '1')).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: m.web_reader_close() })).toBeHidden()
  await expect(page.getByRole('button', { name: m.web_episode_add_page() })).toBeVisible()

  await page.getByRole('button', { name: m.web_episode_settings() }).click()
  const settings = page.getByRole('dialog', { name: m.web_episode_settings() })
  await settings.getByRole('checkbox', { name: m.web_episode_starts_right() }).check()
  await settings.getByRole('button', { name: m.save() }).click()
  await expect(settings).toBeHidden()

  await openReader(page)
  await expect(counter(page, '1–2')).toBeVisible()
  await expect(readerPage(page, 1)).toHaveAttribute('data-side', 'right')
  await expect(readerPage(page, 2)).toHaveAttribute('data-side', 'left')
  await page.keyboard.press('ArrowLeft')
  await expect(counter(page, '3')).toBeVisible()
  await expect(readerPage(page, 3)).toHaveAttribute('data-side', 'right')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: m.web_episode_add_page() })).toBeVisible()
})
