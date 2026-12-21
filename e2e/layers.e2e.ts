import { expect, samplePixel, test } from './fixtures';

test('displays the shared camera position and channel colors after reopening the link', async ({ page, sampleUrl }) => {
  const params = new URLSearchParams({ imageUrl: sampleUrl, cam: '64,128,1', ov: '0', ch_c: '0,0,255_0,255,0' });
  await page.goto('/?' + params);
  await expect.poll(() => samplePixel(page)).toEqual([0, 0, 255]);

  await page.getByRole('button', { name: 'Share Settings' }).click();
  const link = await page.getByRole('textbox', { name: 'Full Link' }).inputValue();
  expect(new URL(link).searchParams.get('cam')).toBe('64,128,1');
  await page.goto(link);
  await expect.poll(() => samplePixel(page)).toEqual([0, 0, 255]);
});

test('draws every full-resolution transcript and hides genes excluded by the filter', async ({ page, sampleUrl }) => {
  const params = { imageUrl: sampleUrl, cam: '112,128,1', ov: '0', tr: '1', tr_ps: '5' };
  await page.goto('/?' + new URLSearchParams(params));
  // HLA-DRB1 at (143,144) exists only in p0
  await expect.poll(() => samplePixel(page)).toEqual([0, 0, 255]);
  await expect.poll(() => samplePixel(page, 62, 32)).toEqual([255, 255, 0]);

  await page.goto('/?' + new URLSearchParams({ ...params, tr_gf: '1', tr_fi: '0' }));
  // Wait for the tile via CD8A at (150,150)
  await expect.poll(() => samplePixel(page, 76, 44)).toEqual([0, 0, 255]);
  await expect.poll(() => samplePixel(page, 62, 32)).toEqual([0, 255, 0]);
});

test('applies the shared cluster label, filter and color to the correct cell masks', async ({ page, sampleUrl }) => {
  const params = new URLSearchParams({
    imageUrl: sampleUrl,
    cam: '112,128,1',
    ov: '0',
    seg: '1',
    seg_fo: '1',
    seg_ck: 'type',
    seg_cf: '1',
    seg_fi: '0',
    seg_fc: '0:ff00ff'
  });
  await page.goto('/?' + params);
  await expect.poll(() => samplePixel(page)).toEqual([255, 0, 255]);
  await expect.poll(() => samplePixel(page, 62, 32)).toEqual([0, 255, 0]);
  await page.locator('canvas').hover();
  await expect(page.getByText('101', { exact: true })).toBeVisible();
});

test('hides cells outside a shared cytometry gate', async ({ page, sampleUrl }) => {
  // Gate keeps cell 102, hides cell 101
  const params = new URLSearchParams({
    imageUrl: sampleUrl,
    cam: '112,128,1',
    ov: '0',
    seg: '1',
    seg_fo: '1',
    cyto_xy: '0,1',
    cyto_r: '20,40,2,1'
  });
  await page.goto('/?' + params);
  await expect.poll(() => samplePixel(page, 62, 32)).toEqual([255, 255, 255]);
  await expect.poll(() => samplePixel(page)).toEqual([255, 0, 0]);
});
