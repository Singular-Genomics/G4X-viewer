import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, samplePixel, test } from './fixtures';

async function drawROI(page: Page) {
  // Wait for deck.gl picking to be ready before starting the drawing interaction.
  const canvas = page.locator('canvas');
  await canvas.hover();
  await expect(page.getByText('101', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Enable Drawing (D)' }).click();
  await expect(page.getByText('101', { exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Draw ROI (D)' })).toBeVisible();

  const { width, height } = await canvas.evaluate((el) => ({ width: el.clientWidth, height: el.clientHeight }));
  // Camera at (112,128), zoom 1: the ROI spans x 82-147 and y 93-163, across all four p0 transcript tiles.
  // The right edge cuts cell 102 but includes its centroid (143,144).
  for (const [dx, dy] of [
    [-60, -70],
    [70, -70],
    [70, 70],
    [-60, 70],
    [-60, -70]
  ]) {
    await canvas.click({ position: { x: width / 2 + dx, y: height / 2 + dy } });
  }
}

async function exportROI(page: Page, layer: 'Transcripts' | 'Segmentation') {
  const exportButton = page.getByRole('button', { name: 'Export ROIs' });
  await expect(exportButton).toBeEnabled();
  await exportButton.click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'JSON - ' + layer }).click();
  const file = await download;
  return JSON.parse(await readFile(await file.path(), 'utf8'));
}

test('picks a transcript, draws an ROI and exports only the enclosed points', async ({ page, sampleUrl }) => {
  const params = new URLSearchParams({ imageUrl: sampleUrl, cam: '112,128,1', ov: '0', tr: '1', tr_ps: '5' });
  await page.goto('/?' + params);
  await expect.poll(() => samplePixel(page)).toEqual([0, 0, 255]);
  await drawROI(page);
  const data = await exportROI(page, 'Transcripts');
  // (150,150) belongs to cell 102 but lies right of the ROI edge
  expect(data.ROI_1.transcripts).toEqual([
    { geneName: 'HLA-DRB1', position: [100, 100], cellId: '0' },
    { geneName: 'CD8A', position: [112, 128], cellId: '101' },
    { geneName: 'HLA-DRB1', position: [143, 144], cellId: '102' }
  ]);
});

test('recalculates an existing ROI by centroid when segmentation is enabled', async ({ page, sampleUrl }) => {
  const params = new URLSearchParams({ imageUrl: sampleUrl, cam: '112,128,1', ov: '0', tr: '1', tr_ps: '5' });
  await page.goto('/?' + params);
  await expect.poll(() => samplePixel(page)).toEqual([0, 0, 255]);
  await drawROI(page);
  await expect(page.getByRole('button', { name: 'Export ROIs' })).toBeEnabled();
  await page.getByRole('button', { name: 'Segmentation Layer Settings' }).getByRole('checkbox').check();
  const data = await exportROI(page, 'Segmentation');
  // Whole-cell counts, including the CD8A transcript of cell 102 outside the ROI
  expect(data.ROI_1.cells).toMatchObject([
    { cellId: '101', protein: { CD3: 12, CD20: 0.5 }, transcript: { CD8A: 1 } },
    { cellId: '102', protein: { CD3: 34, CD20: 1.25 }, transcript: { CD8A: 1, 'HLA-DRB1': 1 } }
  ]);
});

test('exports the correct cells when only the segmentation overlay is active', async ({ page, sampleUrl }) => {
  const params = new URLSearchParams({ imageUrl: sampleUrl, cam: '112,128,1', ov: '0', seg: '1', seg_fo: '1' });
  await page.goto('/?' + params);
  await expect.poll(() => samplePixel(page)).toEqual([255, 255, 255]);
  await drawROI(page);
  const data = await exportROI(page, 'Segmentation');
  expect(data.ROI_1.cells).toMatchObject([{ cellId: '101' }, { cellId: '102' }]);
});
