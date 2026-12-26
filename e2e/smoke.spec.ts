import { expect, test } from '@playwright/test'

test('the app opens without errors', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await expect(page.locator('body')).toContainText(/today/i)
  expect(errors).toEqual([])
})
