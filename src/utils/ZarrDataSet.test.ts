import { beforeAll, describe, expect, it, vi } from 'vitest';
import { LocalFileHandleZarritaStore } from '../loaders/LocalFileStore';
import { createDirectoryHandle } from '../testing/directoryHandle';
import { createSampleZarr } from '../testing/sampleZarr';
import { ZarrDataSet } from './ZarrDataSet';

const BASE_URL = 'https://data.test/sample.zarr';

let files: Map<string, Uint8Array>;

beforeAll(async () => {
  files = await createSampleZarr();
});

function serveOverHttp() {
  vi.stubGlobal('fetch', async (url: string) => {
    const file = files.get(url.slice(BASE_URL.length + 1));
    return file ? new Response(file as BufferSource) : new Response(null, { status: 404 });
  });
}

// The viewer reads URLs and local folders through different stores and cell loaders
const sources: Array<[string, () => ZarrDataSet]> = [
  [
    'a URL',
    () => {
      serveOverHttp();
      return new ZarrDataSet(BASE_URL);
    }
  ],
  [
    'a local folder',
    () => {
      // Same wiring as useDirectoryPicker
      const root = createDirectoryHandle(files);
      return new ZarrDataSet('', (subpath) => new LocalFileHandleZarritaStore(root, subpath));
    }
  ]
];

describe.each(sources)('reading %s', (_, open) => {
  it('reads the tiling config and gene colors', async () => {
    const dataset = open();
    expect(await dataset.fetchTranscriptLayerConfig()).toEqual({
      layer_width: 256,
      layer_height: 256,
      tile_size: 256,
      layers: 1
    });
    expect(await dataset.fetchTranscriptGeneOrder()).toEqual(['CD8A', 'HLA-DRB1']);
    expect(await dataset.fetchTranscriptColors()).toEqual({ CD8A: [0, 0, 255], 'HLA-DRB1': [255, 255, 0] });
  });

  it('reads full-resolution p0 tiles at the highest deck.gl zoom and the p1 subsample below it', async () => {
    const dataset = open();
    expect(await dataset.getTranscriptTileData({ z: 1, x: 1, y: 1 })).toEqual({
      numberOfPoints: 3,
      pointsData: [
        { geneName: 'HLA-DRB1', position: [143, 144], cellId: '102' },
        { geneName: 'CD8A', position: [150, 150], cellId: '102' },
        { geneName: 'CD8A', position: [218, 200], cellId: '0' }
      ]
    });
    expect(await dataset.getTranscriptTileData({ z: 0, x: 0, y: 0 })).toEqual({
      numberOfPoints: 2,
      pointsData: [
        { geneName: 'CD8A', position: [112, 128], cellId: '101' },
        { geneName: 'CD8A', position: [218, 200], cellId: '0' }
      ]
    });
  });

  it('returns an empty tile instead of an error when a sparse tile is missing', async () => {
    expect(await open().getTranscriptTileData({ z: 1, x: 1, y: 0 })).toEqual({ pointsData: [], numberOfPoints: 0 });
  });

  it('decodes masks, protein values and per-cell gene counts', async () => {
    const data = await open().fetchCellsData('masks');
    expect(data.cellMasks).toEqual([
      {
        cellId: '101',
        area: 400,
        clusterId: '0',
        vertices: [102, 118, 122, 118, 122, 138, 102, 138],
        centroid: [112, 128],
        proteinValues: [12, 0.5],
        totalCounts: 1,
        totalGenes: 1,
        nonzeroGeneIndices: [0],
        nonzeroGeneValues: [1],
        umapValues: { umapX: 1.5, umapY: -2 }
      },
      {
        cellId: '102',
        area: 400,
        clusterId: '0',
        vertices: [133, 134, 153, 134, 153, 154, 133, 154],
        centroid: [143, 144],
        proteinValues: [34, 1.25],
        totalCounts: 2,
        totalGenes: 2,
        nonzeroGeneIndices: [0, 1],
        nonzeroGeneValues: [1, 1],
        umapValues: { umapX: 3, umapY: 4.25 }
      }
    ]);
    expect(data.metadata).toEqual({ proteinNames: ['CD3', 'CD20'], geneNames: ['CD8A', 'HLA-DRB1'] });
    expect(data.selectedClusterLabelKey).toBe('default');
  });

  it('uses the column of the requested cluster label and its color order', async () => {
    const data = await open().fetchCellsData('masks', 'type');
    expect(data.selectedClusterLabelKey).toBe('type');
    expect(data.cellMasks.map((cell) => cell.clusterId)).toEqual(['2', '1']);
    expect(data.colormap).toEqual([
      { clusterId: '2', color: [0, 0, 255] },
      { clusterId: '1', color: [255, 255, 0] },
      { clusterId: '3', color: [128, 128, 128] }
    ]);
  });

  it('falls back to the first cluster label when a shared link names a missing one', async () => {
    const data = await open().fetchCellsData('masks', 'removed');
    expect(data.selectedClusterLabelKey).toBe('default');
    expect(data.cellMasks.map((cell) => cell.clusterId)).toEqual(['0', '0']);
  });
});

describe('ROI transcript export', () => {
  it('reads raw p0 tiles over HTTP and skips missing ones', async () => {
    serveOverHttp();
    const dataset = new ZarrDataSet(BASE_URL);
    const raw = await dataset.getTranscriptTileRawData(0, 1, 1);
    const geneNames = raw!.geneNames as { get(i: number): string };
    expect({
      count: raw!.count,
      cellIds: Array.from(raw!.cellIds),
      positions: Array.from(raw!.positions),
      geneNames: [0, 1, 2].map((i) => geneNames.get(i))
    }).toEqual({
      count: 3,
      cellIds: [102, 102, 0],
      positions: [143, 144, 150, 150, 218, 200],
      geneNames: ['HLA-DRB1', 'CD8A', 'CD8A']
    });
    expect(await dataset.getTranscriptTileRawData(0, 0, 1)).toBeNull();
  });
});
