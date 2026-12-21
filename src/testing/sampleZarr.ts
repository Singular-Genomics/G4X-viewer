import { setFloat16 } from '@petamoriken/float16';
import { registry } from 'zarrita';

// Small G4X dataset shared by Vitest and Playwright. Dtypes, blosc compression, [N, 1] transcript arrays,
// multi-chunk string arrays and subsampled pyramid levels match real G4X output.
//
// Image (256x256 px, 2 channels): channel 0 fills the left half, channel 1 the right half.
// Transcripts: layers = 1, so p0 is a 2x2 grid of 128 px tiles and p1 is one 256 px tile.
//   (100,100) HLA-DRB1 cell 0    p0 tile x0 y0
//   (112,128) CD8A     cell 101  p0 tile x0 y1, p1
//   (143,144) HLA-DRB1 cell 102  p0 tile x1 y1
//   (150,150) CD8A     cell 102  p0 tile x1 y1
//   (218,200) CD8A     cell 0    p0 tile x1 y1, p1
//   p1 keeps a subsample, like real levels above p0 (~25% of the level below).
//   p0 tile x1 y0 is missing, like empty tiles in sparse datasets.
// Cells (segmentation "Cells" in folder "masks"):
//   101: 20x20 square centered at (112,128), clusters default=0 type=2, CD3=12 CD20=0.5, CD8A x1
//   102: 20x20 square centered at (143,144), clusters default=0 type=1, CD3=34 CD20=1.25, CD8A x1 + HLA-DRB1 x1

type Dtype = '<u2' | '<u4' | '<i4' | '<f2' | '<f8' | `<U${number}`;
type ArraySpec = { shape: number[]; dtype: Dtype; values: number[] | string[]; chunkRows?: number };
type Transcript = { x: number; y: number; gene: string; cellId: number; inP1: boolean };

const BLOSC = { id: 'blosc', cname: 'zstd', clevel: 5, shuffle: 1, blocksize: 0 };
const BYTES: Record<string, number> = { '<u2': 2, '<f2': 2, '<u4': 4, '<i4': 4, '<f8': 8 };

const IMAGE_SIZE = 256;
const P0_TILE_SIZE = 128;
const GENES = ['CD8A', 'HLA-DRB1'];
const channelWindow = { min: 0, max: 65535, start: 0, end: 255 };

const transcripts: Transcript[] = [
  { x: 100, y: 100, gene: 'HLA-DRB1', cellId: 0, inP1: false },
  { x: 112, y: 128, gene: 'CD8A', cellId: 101, inP1: true },
  { x: 143, y: 144, gene: 'HLA-DRB1', cellId: 102, inP1: false },
  { x: 150, y: 150, gene: 'CD8A', cellId: 102, inP1: false },
  { x: 218, y: 200, gene: 'CD8A', cellId: 0, inP1: true }
];

const metadata: Record<string, object> = {
  '.zgroup': { zarr_format: 2 },
  '.zattrs': {},
  'images/.zattrs': { axes: { pixel_per_um: 2, unit: 'μm' } },
  'images/multiplex/.zgroup': { zarr_format: 2 },
  'images/multiplex/.zattrs': {
    multiscales: [{ version: '0.3', axes: ['c', 'y', 'x'], datasets: [{ path: '0' }] }],
    omero: {
      channels: [
        { label: 'Red', color: 'FF0000', active: true, window: channelWindow },
        { label: 'Green', color: '00FF00', active: true, window: channelWindow }
      ]
    }
  },
  'transcripts/.zattrs': {
    layer_config: { layer_width: IMAGE_SIZE, layer_height: IMAGE_SIZE, tile_size: IMAGE_SIZE, layers: 1 },
    gene_colors: { CD8A: [0, 0, 255], 'HLA-DRB1': [255, 255, 0] },
    gene_order: GENES
  },
  'cells/.zgroup': { zarr_format: 2 },
  'cells/.zattrs': { segmentation_order: ['Cells'], segmentation_sources: { Cells: 'masks' } },
  'cells/masks/.zgroup': { zarr_format: 2 },
  'cells/masks/.zattrs': {
    cluster_labels_order: ['default', 'type'],
    cluster_labels: {
      default: { index: 0, clusterID_order: ['0'], clusterID_colors: { '0': [255, 255, 255] } },
      // '3' has no color, the viewer falls back to grey
      type: { index: 1, clusterID_order: ['2', '1', '3'], clusterID_colors: { '2': [0, 0, 255], '1': [255, 255, 0] } }
    }
  }
};

const square = (cx: number, cy: number) => [cx - 10, cy - 10, cx + 10, cy - 10, cx + 10, cy + 10, cx - 10, cy + 10];

const cellArrays: Record<string, ArraySpec> = {
  cell_id: { shape: [2], dtype: '<u4', values: [101, 102] },
  area: { shape: [2], dtype: '<u2', values: [400, 400] },
  cluster_id: { shape: [2, 2], dtype: '<U10', values: ['0', '2', '0', '1'] },
  position: { shape: [2, 2], dtype: '<f2', values: [112, 128, 143, 144] },
  polygon_offsets: { shape: [3], dtype: '<i4', values: [0, 4, 8] },
  polygon_vertices_xy: { shape: [8, 2], dtype: '<f8', values: [...square(112, 128), ...square(143, 144)] },
  protein_names: { shape: [2], dtype: '<U16', values: ['CD3', 'CD20'] },
  protein_values: { shape: [2, 2], dtype: '<f2', values: [12, 0.5, 34, 1.25] },
  total_counts: { shape: [2], dtype: '<u2', values: [1, 2] },
  total_genes: { shape: [2], dtype: '<u2', values: [1, 2] },
  umap: { shape: [2, 2], dtype: '<f2', values: [1.5, -2, 3, 4.25] },
  gene_names: { shape: [2], dtype: '<U9', values: GENES },
  // CSR matrix: cell 101 -> CD8A x1, cell 102 -> CD8A x1, HLA-DRB1 x1
  gene_counts: { shape: [3], dtype: '<u2', values: [1, 1, 1] },
  gene_indices: { shape: [3], dtype: '<i4', values: [0, 0, 1] },
  gene_indptr: { shape: [3], dtype: '<i4', values: [0, 1, 3] }
};

function transcriptTile(points: Transcript[]): Record<string, ArraySpec> {
  const rows = points.length;
  return {
    cell_id: { shape: [rows, 1], dtype: '<i4', values: points.map((p) => p.cellId) },
    // Real writers split gene names into several chunks
    gene_name: { shape: [rows, 1], dtype: '<U8', values: points.map((p) => p.gene), chunkRows: Math.ceil(rows / 2) },
    position: { shape: [rows, 2], dtype: '<i4', values: points.flatMap((p) => [p.x, p.y]) }
  };
}

function encode(dtype: Dtype, values: Array<number | string>): Uint8Array {
  if (dtype.startsWith('<U')) {
    // Fixed-width UTF-32, zero padded
    const width = Number(dtype.slice(2));
    const codes = new Uint32Array(values.length * width);
    values.forEach((value, i) => {
      const chars = Array.from(String(value));
      if (chars.length > width) throw new Error(`"${value}" does not fit ${dtype}`);
      chars.forEach((char, j) => (codes[i * width + j] = char.codePointAt(0)!));
    });
    return new Uint8Array(codes.buffer);
  }
  const size = BYTES[dtype];
  const view = new DataView(new ArrayBuffer(values.length * size));
  values.forEach((value, i) => {
    const n = Number(value);
    if (dtype === '<u2') view.setUint16(i * size, n, true);
    else if (dtype === '<u4') view.setUint32(i * size, n, true);
    else if (dtype === '<i4') view.setInt32(i * size, n, true);
    else if (dtype === '<f2') setFloat16(view, i * size, n, true);
    else view.setFloat64(i * size, n, true);
  });
  return new Uint8Array(view.buffer);
}

/** Builds the dataset as a map of Zarr keys (e.g. `cells/masks/area/0`) to file contents. */
export async function createSampleZarr(): Promise<Map<string, Uint8Array>> {
  const Blosc = (await registry.get('blosc')!()) as unknown as {
    fromConfig(config: typeof BLOSC): { encode(data: Uint8Array): Promise<Uint8Array> };
  };
  const blosc = Blosc.fromConfig(BLOSC);
  const files = new Map<string, Uint8Array>();
  const json = (value: object) => new TextEncoder().encode(JSON.stringify(value));

  async function addArray(path: string, { shape, dtype, values, chunkRows = shape[0] }: ArraySpec) {
    const rowSize = shape.slice(1).reduce((a, b) => a * b, 1);
    if (values.length !== shape[0] * rowSize) throw new Error('Invalid shape for ' + path);
    const isString = dtype.startsWith('<U');
    files.set(
      path + '/.zarray',
      json({
        zarr_format: 2,
        shape,
        chunks: [chunkRows, ...shape.slice(1)],
        dtype,
        compressor: BLOSC,
        fill_value: isString ? '' : 0,
        order: 'C',
        filters: null
      })
    );
    for (let start = 0, i = 0; start < shape[0]; start += chunkRows, i++) {
      // Edge chunks are padded to the full chunk size
      const chunk: Array<number | string> = values.slice(start * rowSize, (start + chunkRows) * rowSize);
      while (chunk.length < chunkRows * rowSize) chunk.push(isString ? '' : 0);
      const key = [i, ...shape.slice(1).map(() => 0)].join('.');
      files.set(`${path}/${key}`, await blosc.encode(encode(dtype, chunk)));
    }
  }

  for (const [key, value] of Object.entries(metadata)) files.set(key, json(value));

  const pixels = Array.from({ length: 2 * IMAGE_SIZE * IMAGE_SIZE }, (_, i) => {
    const channel = Math.floor(i / (IMAGE_SIZE * IMAGE_SIZE));
    const isLeft = i % IMAGE_SIZE < IMAGE_SIZE / 2;
    return isLeft === (channel === 0) ? 255 : 0;
  });
  await addArray('images/multiplex/0', {
    shape: [2, IMAGE_SIZE, IMAGE_SIZE],
    dtype: '<u2',
    values: pixels,
    chunkRows: 1
  });

  for (const [name, spec] of Object.entries(cellArrays)) await addArray('cells/masks/' + name, spec);

  const pad = (n: number) => String(n).padStart(2, '0');
  const tiles: Record<string, Transcript[]> = { 'p1/y00/x00': transcripts.filter((p) => p.inP1) };
  for (const point of transcripts) {
    const tile = `p0/y${pad(Math.floor(point.y / P0_TILE_SIZE))}/x${pad(Math.floor(point.x / P0_TILE_SIZE))}`;
    (tiles[tile] ??= []).push(point);
  }
  for (const [tile, points] of Object.entries(tiles)) {
    for (const [field, spec] of Object.entries(transcriptTile(points))) {
      await addArray(`transcripts/${tile}/${field}`, spec);
    }
  }

  return files;
}
