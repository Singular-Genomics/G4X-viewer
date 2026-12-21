import { test as base, type Page } from '@playwright/test';
import pkg from '../package.json' with { type: 'json' };
import { createSampleZarr } from '../src/testing/sampleZarr';

export { expect } from '@playwright/test';

const sample = createSampleZarr();

export const test = base.extend<{ sampleUrl: string }>({
  page: async ({ page }, provide) => {
    // Skip the "what's new" dialog
    await page.addInitScript((version) => localStorage.setItem('lastSeenAppVersion', version), pkg.version);
    await provide(page);
  },

  sampleUrl: async ({ page, baseURL }, provide) => {
    const url = new URL('/sample.zarr', baseURL);
    const files = await sample;
    await page.route(url.href + '/**', (route) => {
      const key = new URL(route.request().url()).pathname.slice(url.pathname.length + 1);
      const file = files.get(key);
      if (!file) return route.fulfill({ status: 404 });
      const isMetadata = /\.z(array|attrs|group)$/.test(key);
      return route.fulfill({
        contentType: isMetadata ? 'application/json' : 'application/octet-stream',
        body: Buffer.from(file)
      });
    });
    await provide(url.href);
  }
});

/** RGB at an offset from the canvas center, in CSS px. */
export async function samplePixel(page: Page, dx = 0, dy = 0) {
  return page.locator('canvas').evaluate(
    (canvas: HTMLCanvasElement, [x, y]) => {
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.drawImage(canvas, Math.floor(canvas.width / 2) + x, Math.floor(canvas.height / 2) + y, 1, 1, 0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    },
    [dx, dy]
  );
}

/** Serves the sample dataset as a local folder (OPFS). */
export async function stubFolderPicker(page: Page) {
  const entries = [...(await sample)].map(([path, data]) => [path, Buffer.from(data).toString('base64')]);
  await page.evaluate(async (files) => {
    const root = await navigator.storage.getDirectory();
    const dataset = await root.getDirectoryHandle('sample.zarr', { create: true });
    for (const [path, base64] of files) {
      const parts = path.split('/');
      let dir = dataset;
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
      const writable = await (await dir.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
      await writable.write(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
      await writable.close();
    }
    window.showDirectoryPicker = async () => dataset;
  }, entries);
}
