import { m } from '@manga/i18n'
import { expect, test } from '@playwright/test'
import { arts, FIXTURE_PROJECT, importProject, openPage, panelInspector, selectPanel } from './app'

test('範囲を塗って修正指示で描き直すと、新しい絵が履歴に入って採用され、塗った範囲は消える', async ({
  page,
}) => {
  await importProject(page, FIXTURE_PROJECT)
  await openPage(page, 1)
  await selectPanel(page, 1)

  const inspector = panelInspector(page)
  await inspector.getByRole('button', { name: m.generate(), exact: true }).click()
  await expect(arts(page)).toHaveCount(1)

  await inspector.getByRole('button', { name: m.inspector_mask_open() }).click()
  const dialog = page.getByRole('dialog', { name: m.inspector_mask_title() })
  const canvas = dialog.locator('svg[data-mask-canvas]')
  await expect(canvas).toBeVisible()
  const box = await canvas.boundingBox()
  if (!box) throw new Error('塗る面が出ていない')
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.4, { steps: 5 })
  await page.mouse.up()
  await expect(dialog.getByRole('status')).toHaveText(m.inspector_mask_painted())
  await dialog.getByRole('button', { name: m.inspector_mask_confirm() }).click()
  await expect(dialog).toBeHidden()

  const painted = inspector.getByText(m.inspector_mask_set())
  await expect(painted).toBeVisible()

  await inspector.getByLabel(m.inspector_panel_instruction()).fill('顔だけ笑顔に')
  await inspector.getByRole('button', { name: m.inspector_panel_regenerate() }).click()
  await expect(arts(page)).toHaveCount(2)
  const latest = arts(page).nth(0)
  await expect(latest).toContainText('顔だけ笑顔に')
  await expect(latest).toHaveAttribute('data-current', 'true')
  await expect(painted).toBeHidden()
})
