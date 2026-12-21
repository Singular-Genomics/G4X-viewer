import { expect, samplePixel, test } from './fixtures';

// Pixel offsets are relative to the camera target. At zoom 1, one image pixel is 2 px.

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
  // CD8A at (112,128) is in every level. HLA-DRB1 at (143,144) is only in p0,
  // so it is drawn only if the layer reads full-resolution tiles at full zoom.
  await expect.poll(() => samplePixel(page)).toEqual([0, 0, 255]);
  await expect.poll(() => samplePixel(page, 62, 32)).toEqual([255, 255, 0]);

  // Keep only CD8A (gene index 0)
  await page.goto('/?' + new URLSearchParams({ ...params, tr_gf: '1', tr_fi: '0' }));
  // CD8A at (150,150) shares a tile with HLA-DRB1, so once it is drawn the tile is rendered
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
  // Cell 101 is recolored magenta. Cell 102 (62 px right, 32 px down) is filtered out, showing the image.
  await expect.poll(() => samplePixel(page)).toEqual([255, 0, 255]);
  await expect.poll(() => samplePixel(page, 62, 32)).toEqual([0, 255, 0]);
  await page.locator('canvas').hover();
  await expect(page.getByText('101', { exact: true })).toBeVisible();
});

test('hides cells outside a shared cytometry gate', async ({ page, sampleUrl }) => {
  // Gate CD3 (x axis, first protein) 20-40 and CD20 (y axis) 1-2: keeps cell 102 (34, 1.25), hides cell 101 (12, 0.5)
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
