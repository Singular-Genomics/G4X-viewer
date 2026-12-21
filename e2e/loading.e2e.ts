import { expect, samplePixel, stubFolderPicker, test } from './fixtures';

test('reports an inaccessible dataset instead of opening a blank viewer', async ({ page, baseURL }) => {
  const sampleUrl = new URL('/missing.zarr', baseURL).href;
  await page.route(sampleUrl + '/**', (route) => route.fulfill({ status: 404 }));
  await page.goto('/?' + new URLSearchParams({ imageUrl: sampleUrl }));
  await expect(page.getByText('Zarr store not found or inaccessible.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Share Settings' })).toHaveCount(0);
});

test('opens a local folder and applies shared settings to it', async ({ page }) => {
  await page.goto('/');
  await stubFolderPicker(page);
  await page.getByRole('button', { name: 'Open Local Folder' }).click();
  // Shown only when images, transcripts and segmentation were all found
  await expect(page.getByText('Successfully loaded sample.zarr')).toBeVisible();
  // The view opens centered on the image: red channel on the left half, green on the right
  await expect.poll(() => samplePixel(page, -10)).toEqual([255, 0, 0]);
  await expect.poll(() => samplePixel(page, 10)).toEqual([0, 255, 0]);

  await page.getByRole('button', { name: 'Share Settings' }).click();
  await page.getByRole('textbox', { name: 'Settings Only' }).fill('cam=112,128,1&ov=0&tr=1&tr_ps=5&seg=1&seg_fo=1');
  await page.getByRole('button', { name: 'Apply settings' }).click();
  // Transcript HLA-DRB1 at (100,100), outside any cell
  await expect.poll(() => samplePixel(page, -24, -56)).toEqual([255, 255, 0]);
  // Cell 102 at (137,138), away from its transcripts
  await expect.poll(() => samplePixel(page, 50, 20)).toEqual([255, 255, 255]);
});

test('redraws the same image after a WebGL context loss', async ({ page, sampleUrl }) => {
  await page.goto('/?' + new URLSearchParams({ imageUrl: sampleUrl, cam: '192,128,1', ov: '0' }));
  await expect.poll(() => samplePixel(page)).toEqual([0, 255, 0]);
  const original = await page.locator('canvas').elementHandle();
  await original!.evaluate((canvas: HTMLCanvasElement) => {
    canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext();
  });
  await original!.waitForElementState('hidden');
  await expect.poll(() => samplePixel(page)).toEqual([0, 255, 0]);
});
