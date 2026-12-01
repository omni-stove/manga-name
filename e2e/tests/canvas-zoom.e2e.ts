import { m } from '@manga/i18n'
import { expect, test } from '@playwright/test'
import { FIXTURE_PROJECT, importProject, openPage } from './app'

test('キャンバスの隅のボタンと Cmd / Ctrl のキーで拡大・縮小し、倍率を押すか 0 で全体表示に戻る', async ({
  page,
}) => {
  await importProject(page, FIXTURE_PROJECT)
  await openPage(page, 1)

  const svg = page.getByRole('application', { name: m.web_editor_canvas() }).locator('svg').first()
  const zoom = page.getByRole('group', { name: m.web_zoom() })
  const level = zoom.getByRole('button', { name: /%/ })
  await expect(level).toHaveText('100%')

  // ボタンの名前は OS でキーの表記が変わるので、受けるキーで探す
  await zoom.locator('[aria-keyshortcuts^="Meta+="]').click()
  await expect(level).toHaveText('125%')
  await expect(svg).toHaveAttribute('data-zoom', '1.250')
  await level.click()
  await expect(level).toHaveText('100%')

  await page.keyboard.press('ControlOrMeta+=')
  await page.keyboard.press('ControlOrMeta+=')
  await expect(level).toHaveText('156%')
  await page.keyboard.press('ControlOrMeta+-')
  await expect(level).toHaveText('125%')
  await page.keyboard.press('ControlOrMeta+0')
  await expect(level).toHaveText('100%')

  // ホイールで変えた倍率も隅に出る
  await svg.hover()
  await page.mouse.wheel(0, -200)
  await expect(level).not.toHaveText('100%')
})
