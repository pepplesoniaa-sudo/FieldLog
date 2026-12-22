/**
 * Offline Capture Flow Test (offline-flow-test skill, NFR-03, FR-10, FR-14, FR-21)
 * Run by Rox against a production build (`next build` + `next start`) with PostgreSQL & seeded supervisor:
 *   TEST_SUPERVISOR_EMAIL="..." TEST_SUPERVISOR_PASSWORD="..." npx playwright test tests/e2e/capture-offline.spec.ts
 */
import { test, expect } from '@playwright/test';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('Offline site entry capture saves to IndexedDB ("Saved on this phone") and appears on /today', async ({
  page,
  context,
}) => {
  const email = process.env.TEST_SUPERVISOR_EMAIL;
  const password = process.env.TEST_SUPERVISOR_PASSWORD;
  test.skip(!email || !password, 'Set TEST_SUPERVISOR_EMAIL and TEST_SUPERVISOR_PASSWORD to run E2E.');

  // 1. Sign in online and navigate to /today -> /capture
  await page.goto('/sign-in?mode=sign-in');
  await page.getByLabel(/Work Email Address/i).fill(email!);
  await page.getByLabel(/^Password/i).fill(password!);
  await page.getByRole('button', { name: /Sign In to FieldLog/i }).click();
  await page.waitForURL('**/today');

  // 2. Navigate via "+ New Site Entry" button to /capture
  await page.getByRole('link', { name: /\+ New Site Entry/i }).click();
  await page.waitForURL('**/capture**');

  // 3. Switch browser context offline (note: full offline reload requires Serwist SW from FR-20)
  await context.setOffline(true);

  // 4. Attach a gallery PNG photo via file chooser
  const fileBuffer = Buffer.from(TINY_PNG_BASE64, 'base64');
  const galleryInput = page.locator('input[type="file"][multiple]');
  await galleryInput.setInputFiles({
    name: 'site-trench.png',
    mimeType: 'image/png',
    buffer: fileBuffer,
  });

  await expect(page.getByText('site-trench.png')).toBeVisible();

  // 5. Fill field note and save in IndexedDB
  await page.getByLabel(/Field Note/i).fill('Offline trench check saved locally.');
  await page.getByRole('button', { name: /Save Site Entry/i }).click();

  // US-14 exact confirmation text
  await expect(page.getByText(/Saved on this phone/i)).toBeVisible();

  // 6. Navigate back to /today and verify saved local entry appears
  await context.setOffline(false);
  await page.getByRole('link', { name: /View on Today Dashboard/i }).click();
  await page.waitForURL('**/today');
  await expect(page.getByText('Offline trench check saved locally.')).toBeVisible();
});
