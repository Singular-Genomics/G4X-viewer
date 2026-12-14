import { get, open } from 'zarrita';
import type { ZarritaStoreFactory } from '../../../utils/ZarrDataSet.types';
import { ZARR_CELL_FIELDS, ZARR_SUBPATHS } from '../../../utils/ZarrPaths';
import {
  CELL_ARRAYS,
  IMAGE_KINDS,
  MAX_PYRAMID_LEVELS,
  SUPPORTED_IMAGE_DTYPES,
  TRANSCRIPT_TILE_FIELDS,
  TRANSCRIPT_TILE_FIELD_KINDS
} from './ZarrValidator.schema';
import {
  DtypeKind,
  ZarrArrayMeta,
  ZarrValidationIssue,
  ZarrValidationMode,
  ZarrValidationProgress,
  ZarrValidationReport,
  ZarrValidationSection,
  ZarrValidationSeverity
} from './ZarrValidator.types';

const CONCURRENCY = 12;
const MAX_EXAMPLES = 5;
const PROGRESS_INTERVAL_MS = 100;
const SEVERITY_ORDER: Record<ZarrValidationSeverity, number> = { error: 0, warning: 1, info: 2 };
const SECTION_ORDER: ZarrValidationSection[] = ['root', 'images', 'cells', 'transcripts', 'misc'];

type Json = Record<string, any>;
type ImageSize = { width: number; height: number };
type ArrayData = { data: any; shape: number[] };
type CellsSummary = { totalCounts: Map<number, number> | null };

type ValidationContext = {
  mode: ZarrValidationMode;
  storeFactory: ZarritaStoreFactory;
  signal: AbortSignal;
  section: ZarrValidationSection;
  issues: Map<string, ZarrValidationIssue>;
  checkedArrays: number;
  checkedTiles: number;
  progress: { done: number; total: number; reportedAt: number };
  onProgress: (progress: ZarrValidationProgress) => void;
};

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');
const isPowerOfTwo = (value: number) => value > 0 && (value & (value - 1)) === 0;
const valueAt = (data: any, index: number) => Number(data.get ? data.get(index) : data[index]);
const stringAt = (data: any, index: number) => String(data.get ? data.get(index) : data[index]);

// Grouped by message
const addIssue = (
  ctx: ValidationContext,
  severity: ZarrValidationSeverity,
  message: string,
  example?: string | string[]
) => {
  const key = `${severity}|${ctx.section}|${message}`;
  const examples = example === undefined ? [] : Array.isArray(example) ? example : [example];
  const issue = ctx.issues.get(key);
  if (!issue) {
    ctx.issues.set(key, {
      severity,
      section: ctx.section,
      message,
      count: 1,
      examples: examples.slice(0, MAX_EXAMPLES)
    });
    return;
  }
  issue.count += 1;
  issue.examples.push(...examples.slice(0, MAX_EXAMPLES - issue.examples.length));
};

const reportProgress = (ctx: ValidationContext, force = false) => {
  const now = performance.now();
  if (!force && now - ctx.progress.reportedAt < PROGRESS_INTERVAL_MS) return;
  ctx.progress.reportedAt = now;
  ctx.onProgress({ section: ctx.section, done: ctx.progress.done, total: ctx.progress.total });
};

const startSection = (ctx: ValidationContext, section: ZarrValidationSection, total = 1) => {
  ctx.section = section;
  ctx.progress.done = 0;
  ctx.progress.total = total;
  reportProgress(ctx, true);
};

const advanceProgress = (ctx: ValidationContext) => {
  ctx.progress.done += 1;
  reportProgress(ctx);
};

const runPool = async <T>(ctx: ValidationContext, items: T[], worker: (item: T) => Promise<void>) => {
  let nextIndex = 0;
  const runWorker = async () => {
    while (nextIndex < items.length && !ctx.signal.aborted) {
      await worker(items[nextIndex++]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, runWorker));
};

// undefined = missing, null = failed (reported)
const readBytes = async (ctx: ValidationContext, path: string): Promise<Uint8Array | undefined | null> => {
  const separatorIndex = path.lastIndexOf('/');
  const dir = separatorIndex === -1 ? '' : path.slice(0, separatorIndex);
  const file = path.slice(separatorIndex + 1);
  try {
    return await ctx.storeFactory(dir).get(`/${file}`);
  } catch (error) {
    // S3 returns 403 for missing keys
    if (String(error).includes('403')) return undefined;
    addIssue(ctx, 'error', 'Request failed', `${path}: ${(error as Error).message}`);
    return null;
  }
};

const textDecoder = new TextDecoder();

const readJson = async (ctx: ValidationContext, path: string): Promise<Json | undefined | null> => {
  const bytes = await readBytes(ctx, path);
  if (!bytes) return bytes;
  try {
    return JSON.parse(textDecoder.decode(bytes));
  } catch {
    addIssue(ctx, 'error', 'Invalid JSON', path);
    return null;
  }
};

const readArrayMeta = async (ctx: ValidationContext, arrayPath: string): Promise<ZarrArrayMeta | undefined | null> => {
  const meta = await readJson(ctx, `${arrayPath}/.zarray`);
  if (!meta) return meta;
  ctx.checkedArrays += 1;
  if (!Array.isArray(meta.shape) || !Array.isArray(meta.chunks) || typeof meta.dtype !== 'string') {
    addIssue(ctx, 'error', 'Invalid .zarray (shape, chunks or dtype missing)', arrayPath);
    return null;
  }
  return meta as ZarrArrayMeta;
};

const readArrayData = async (ctx: ValidationContext, arrayPath: string): Promise<ArrayData | null> => {
  try {
    const array = await open.v2(ctx.storeFactory(arrayPath) as any, { kind: 'array', attrs: false });
    return (await get(array)) as ArrayData;
  } catch (error) {
    addIssue(ctx, 'error', 'Array data could not be read', `${arrayPath}: ${(error as Error).message}`);
    return null;
  }
};

// Rows with any NaN / Infinity
const countNonFiniteRows = (chunk: ArrayData) => {
  const columns = chunk.shape[1] ?? 1;
  let count = 0;
  for (let row = 0; row < chunk.shape[0]; row++) {
    for (let column = 0; column < columns; column++) {
      if (!Number.isFinite(valueAt(chunk.data, row * columns + column))) {
        count += 1;
        break;
      }
    }
  }
  return count;
};

// e.g. '<u2', '<U8'
const getDtypeCode = (dtype: string) => dtype.replace(/^[<>|=]/, '');

const getDtypeKind = (dtype: string): DtypeKind | null => {
  const kind = getDtypeCode(dtype)[0];
  if (kind === 'i' || kind === 'u') return 'int';
  if (kind === 'f') return 'float';
  if (kind === 'U' || kind === 'S' || kind === 'O') return 'string';
  return null;
};

const hasKind = (meta: ZarrArrayMeta, kinds: DtypeKind[]) => {
  const kind = getDtypeKind(meta.dtype);
  return kind !== null && kinds.includes(kind);
};

const validateRoot = async (ctx: ValidationContext) => {
  startSection(ctx, 'root');
  if ((await readBytes(ctx, ZARR_SUBPATHS.attrs.group)) === undefined) {
    addIssue(ctx, 'error', 'Missing .zgroup at the root', ZARR_SUBPATHS.attrs.group);
  }

  const attrs = await readJson(ctx, ZARR_SUBPATHS.attrs.root);
  if (attrs === undefined) {
    addIssue(ctx, 'warning', 'Missing root .zattrs (no run metadata)', ZARR_SUBPATHS.attrs.root);
  } else if (attrs) {
    if (!isObject(attrs.run_metadata)) addIssue(ctx, 'warning', 'run_metadata missing or not an object');
    if (!isStringArray(attrs.smp_info_order)) addIssue(ctx, 'warning', 'smp_info_order missing or not a string array');
  }
  advanceProgress(ctx);
};

const readPyramidLevels = async (ctx: ValidationContext, base: string, groupAttrs: Json | null | undefined) => {
  const datasets = groupAttrs?.multiscales?.[0]?.datasets;
  if (Array.isArray(datasets)) {
    const paths = datasets.map((dataset) => String(dataset?.path));
    const metas = await Promise.all(paths.map((path) => readArrayMeta(ctx, `${base}/${path}`)));
    const levels: { path: string; meta: ZarrArrayMeta }[] = [];
    paths.forEach((path, index) => {
      const meta = metas[index];
      if (meta === undefined)
        addIssue(ctx, 'error', 'Pyramid level listed in multiscales is missing', `${base}/${path}`);
      if (meta) levels.push({ path: `${base}/${path}`, meta });
    });
    return levels;
  }

  if (groupAttrs) addIssue(ctx, 'warning', 'multiscales[0].datasets missing, levels probed by index', base);
  const levels: { path: string; meta: ZarrArrayMeta }[] = [];
  for (let level = 0; level < MAX_PYRAMID_LEVELS; level++) {
    const meta = await readArrayMeta(ctx, `${base}/${level}`);
    if (!meta) break;
    levels.push({ path: `${base}/${level}`, meta });
  }
  return levels;
};

const validateImage = async (ctx: ValidationContext, kind: (typeof IMAGE_KINDS)[number]): Promise<ImageSize | null> => {
  const base = `${ZARR_SUBPATHS.images.base}/${kind}`;
  const groupAttrs = await readJson(ctx, `${base}/.zattrs`);
  const levels = await readPyramidLevels(ctx, base, groupAttrs);

  if (!levels.length) {
    if (kind === 'multiplex') addIssue(ctx, 'warning', 'No multiplex image', base);
    else addIssue(ctx, 'info', 'No H&E image', base);
    return null;
  }

  const level0 = levels[0].meta;
  levels.forEach(({ path, meta }, index) => {
    if (!SUPPORTED_IMAGE_DTYPES.includes(getDtypeCode(meta.dtype))) {
      addIssue(ctx, 'error', 'Image dtype not supported by Viv', `${path}: ${meta.dtype}`);
    }
    if (meta.shape.length !== level0.shape.length) {
      addIssue(ctx, 'error', 'Pyramid levels have different number of dimensions', `${path}: [${meta.shape}]`);
      return;
    }
    if (meta.shape.slice(0, -2).join() !== level0.shape.slice(0, -2).join()) {
      addIssue(ctx, 'error', 'Non-spatial dimensions differ between pyramid levels', `${path}: [${meta.shape}]`);
    }
    if (index === 0) return;
    const previous = levels[index - 1].meta.shape;
    const isHalf = (size: number, previousSize: number) =>
      size === Math.ceil(previousSize / 2) || size === Math.floor(previousSize / 2);
    if (
      !isHalf(meta.shape[meta.shape.length - 1], previous[previous.length - 1]) ||
      !isHalf(meta.shape[meta.shape.length - 2], previous[previous.length - 2])
    ) {
      addIssue(
        ctx,
        'warning',
        'Pyramid level is not half of the previous one',
        `${path}: [${meta.shape}], previous [${previous}]`
      );
    }
  });

  const [chunkY, chunkX] = level0.chunks.slice(-2);
  if (chunkY !== chunkX || !isPowerOfTwo(chunkY)) {
    addIssue(
      ctx,
      'warning',
      'Level 0 chunks are not square powers of two (Viv tiles will not match chunks)',
      `${levels[0].path}: [${level0.chunks}]`
    );
  }

  const channels = groupAttrs?.omero?.channels;
  if (!Array.isArray(channels)) {
    addIssue(ctx, 'warning', 'omero.channels missing (default channel names and ranges)', base);
  } else {
    if (channels.length !== level0.shape[0]) {
      addIssue(
        ctx,
        'warning',
        'omero.channels count differs from the channel dimension',
        `${base}: ${channels.length} vs ${level0.shape[0]}`
      );
    }
    if (channels.some((channel) => typeof channel?.label !== 'string')) {
      addIssue(ctx, 'warning', 'omero channel without a label', base);
    }
  }

  return { width: level0.shape[level0.shape.length - 1], height: level0.shape[level0.shape.length - 2] };
};

const validateImages = async (ctx: ValidationContext): Promise<ImageSize | null> => {
  startSection(ctx, 'images', IMAGE_KINDS.length + 1);
  const attrs = await readJson(ctx, ZARR_SUBPATHS.attrs.images);
  if (attrs === undefined) {
    addIssue(ctx, 'warning', 'images/.zattrs missing (viewer treats the dataset as having no images)');
  } else if (attrs) {
    const axes = attrs.axes;
    if (!(typeof axes?.pixel_per_um === 'number' && axes.pixel_per_um > 0)) {
      addIssue(ctx, 'warning', 'axes.pixel_per_um missing or invalid (no physical scale)', ZARR_SUBPATHS.attrs.images);
    }
    if (typeof axes?.unit !== 'string') addIssue(ctx, 'warning', 'axes.unit missing', ZARR_SUBPATHS.attrs.images);
  }
  advanceProgress(ctx);

  let imageSize: ImageSize | null = null;
  for (const kind of IMAGE_KINDS) {
    const size = await validateImage(ctx, kind);
    imageSize ??= size;
    advanceProgress(ctx);
  }
  return imageSize;
};

const validateSegmentationContent = async (
  ctx: ValidationContext,
  base: string,
  metas: Record<string, ZarrArrayMeta | null | undefined>,
  clusterLabels: { key: string; index: number; order: Set<string> }[],
  imageSize: ImageSize | null
): Promise<CellsSummary> => {
  const read = (field: string) => (metas[field] ? readArrayData(ctx, `${base}/${field}`) : Promise.resolve(null));
  const fields = [
    ZARR_CELL_FIELDS.cellId,
    ZARR_CELL_FIELDS.polygonOffsets,
    ZARR_CELL_FIELDS.polygonVerticesXy,
    ZARR_CELL_FIELDS.geneIndptr,
    ZARR_CELL_FIELDS.geneIndices,
    ZARR_CELL_FIELDS.geneCounts,
    ZARR_CELL_FIELDS.totalCounts,
    ZARR_CELL_FIELDS.totalGenes,
    ZARR_CELL_FIELDS.clusterId,
    ZARR_CELL_FIELDS.position,
    ZARR_CELL_FIELDS.proteinValues,
    ZARR_CELL_FIELDS.umap
  ];
  const chunks: Record<string, ArrayData | null> = {};
  // Sequential, these arrays can be large
  for (const field of fields) {
    if (ctx.signal.aborted) return { totalCounts: null };
    chunks[field] = await read(field);
  }
  const cellIdChunk = chunks[ZARR_CELL_FIELDS.cellId];
  const offsetsChunk = chunks[ZARR_CELL_FIELDS.polygonOffsets];
  const verticesChunk = chunks[ZARR_CELL_FIELDS.polygonVerticesXy];
  const indptrChunk = chunks[ZARR_CELL_FIELDS.geneIndptr];
  const indicesChunk = chunks[ZARR_CELL_FIELDS.geneIndices];
  const countsChunk = chunks[ZARR_CELL_FIELDS.geneCounts];
  const totalCountsChunk = chunks[ZARR_CELL_FIELDS.totalCounts];
  const totalGenesChunk = chunks[ZARR_CELL_FIELDS.totalGenes];
  const clusterChunk = chunks[ZARR_CELL_FIELDS.clusterId];
  const positionChunk = chunks[ZARR_CELL_FIELDS.position];
  const cellCount = cellIdChunk?.shape[0];

  if (cellIdChunk) {
    const cellIds = new Set<number>();
    for (let i = 0; i < cellIdChunk.shape[0]; i++) cellIds.add(valueAt(cellIdChunk.data, i));
    if (cellIds.size !== cellIdChunk.shape[0]) {
      addIssue(
        ctx,
        'error',
        'Duplicate cell ids',
        `${base}/cell_id: ${cellIdChunk.shape[0] - cellIds.size} duplicates`
      );
    }
  }

  // Start at 0, never decrease, end at the target length
  const isValidOffsets = (chunk: ArrayData | null, targetLength: number | undefined, field: string, target: string) => {
    if (!chunk || targetLength === undefined) return false;
    const count = chunk.shape[0];
    let isMonotonic = true;
    for (let i = 1; i < count && isMonotonic; i++) isMonotonic = valueAt(chunk.data, i) >= valueAt(chunk.data, i - 1);
    const first = valueAt(chunk.data, 0);
    const last = valueAt(chunk.data, count - 1);
    if (first === 0 && isMonotonic && last === targetLength) return true;
    addIssue(
      ctx,
      'error',
      `${field} is not consistent with ${target}`,
      `${base}/${field}: first ${first}, last ${last}, ${target} length ${targetLength}, monotonic ${isMonotonic}`
    );
    return false;
  };
  const areOffsetsValid = isValidOffsets(
    offsetsChunk,
    verticesChunk?.shape[0],
    ZARR_CELL_FIELDS.polygonOffsets,
    ZARR_CELL_FIELDS.polygonVerticesXy
  );
  const isIndptrValid = isValidOffsets(
    indptrChunk,
    indicesChunk?.shape[0],
    ZARR_CELL_FIELDS.geneIndptr,
    ZARR_CELL_FIELDS.geneIndices
  );

  if (areOffsetsValid && offsetsChunk) {
    let degenerate = 0;
    for (let i = 1; i < offsetsChunk.shape[0]; i++) {
      if (valueAt(offsetsChunk.data, i) - valueAt(offsetsChunk.data, i - 1) < 3) degenerate += 1;
    }
    if (degenerate) addIssue(ctx, 'error', 'Polygons with fewer than 3 vertices', `${base}: ${degenerate} cells`);
  }

  if (verticesChunk) {
    const nonFinite = countNonFiniteRows(verticesChunk);
    if (nonFinite)
      addIssue(ctx, 'error', 'Non-finite polygon vertices', `${base}/polygon_vertices_xy: ${nonFinite} vertices`);
    if (imageSize) {
      let outside = 0;
      for (let i = 0; i < verticesChunk.shape[0]; i++) {
        const x = valueAt(verticesChunk.data, i * 2);
        const y = valueAt(verticesChunk.data, i * 2 + 1);
        if (
          Number.isFinite(x) &&
          Number.isFinite(y) &&
          !(x >= 0 && x <= imageSize.width && y >= 0 && y <= imageSize.height)
        )
          outside += 1;
      }
      if (outside) addIssue(ctx, 'warning', 'Polygon vertices outside the image', `${base}: ${outside} vertices`);
    }
  }

  const geneCount = metas[ZARR_CELL_FIELDS.geneNames]?.shape[0];
  if (indicesChunk && geneCount !== undefined) {
    let outOfRange = 0;
    for (let i = 0; i < indicesChunk.shape[0]; i++) {
      const geneIndex = valueAt(indicesChunk.data, i);
      if (!(geneIndex >= 0 && geneIndex < geneCount)) outOfRange += 1;
    }
    if (outOfRange) addIssue(ctx, 'error', 'gene_indices out of range', `${base}/gene_indices: ${outOfRange} values`);
  }

  // Per-cell sums of the sparse gene matrix
  const canSumGenes = isIndptrValid && indptrChunk && countsChunk && cellCount === indptrChunk.shape[0] - 1;
  if (canSumGenes && totalCountsChunk && totalCountsChunk.shape[0] === cellCount) {
    let mismatched = 0;
    const examples: string[] = [];
    for (let cell = 0; cell < cellCount; cell++) {
      let sum = 0;
      const end = valueAt(indptrChunk.data, cell + 1);
      for (let i = valueAt(indptrChunk.data, cell); i < end; i++) sum += valueAt(countsChunk.data, i);
      const total = valueAt(totalCountsChunk.data, cell);
      if (Math.abs(sum - total) > 1e-3 * Math.max(1, total)) {
        mismatched += 1;
        if (examples.length < MAX_EXAMPLES)
          examples.push(`${base}: cell ${cell}, gene_counts sum ${sum}, total ${total}`);
      }
    }
    if (mismatched)
      addIssue(ctx, 'warning', `total_counts differs from the gene_counts sum in ${mismatched} cells`, examples);
  }
  if (canSumGenes && totalGenesChunk && totalGenesChunk.shape[0] === cellCount) {
    let mismatched = 0;
    for (let cell = 0; cell < cellCount; cell++) {
      const genes = valueAt(indptrChunk.data, cell + 1) - valueAt(indptrChunk.data, cell);
      if (genes !== valueAt(totalGenesChunk.data, cell)) mismatched += 1;
    }
    if (mismatched) {
      addIssue(
        ctx,
        'warning',
        'total_genes differs from the number of genes in gene_indptr',
        `${base}: ${mismatched} cells`
      );
    }
  }

  if (clusterChunk) {
    const [rows, columns] = clusterChunk.shape;
    clusterLabels.forEach(({ key, index, order }) => {
      if (index >= columns) return;
      let unknown = 0;
      for (let row = 0; row < rows; row++) {
        if (!order.has(stringAt(clusterChunk.data, row * columns + index))) unknown += 1;
      }
      if (unknown)
        addIssue(ctx, 'warning', 'Cluster ids missing from clusterID_order', `${base}: ${key}, ${unknown} cells`);
    });
  }

  if (positionChunk && imageSize) {
    let outside = 0;
    for (let i = 0; i < positionChunk.shape[0]; i++) {
      const x = valueAt(positionChunk.data, i * 2);
      const y = valueAt(positionChunk.data, i * 2 + 1);
      if (
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        !(x >= 0 && x <= imageSize.width && y >= 0 && y <= imageSize.height)
      )
        outside += 1;
    }
    if (outside) addIssue(ctx, 'warning', 'Cell centroids outside the image', `${base}/position: ${outside} cells`);
  }

  [ZARR_CELL_FIELDS.proteinValues, ZARR_CELL_FIELDS.umap, ZARR_CELL_FIELDS.position].forEach((field) => {
    const chunk = chunks[field];
    if (!chunk || getDtypeKind(metas[field]!.dtype) !== 'float') return;
    const nonFinite = countNonFiniteRows(chunk);
    if (!nonFinite) return;
    // Cells filtered out of the UMAP are expected
    if (field === ZARR_CELL_FIELDS.umap)
      addIssue(ctx, 'info', 'Cells without UMAP coordinates (NaN)', `${base}: ${nonFinite} cells`);
    else addIssue(ctx, 'warning', 'Non-finite values (NaN / Infinity)', `${base}/${field}: ${nonFinite} cells`);
  });

  if (!cellIdChunk || !totalCountsChunk || totalCountsChunk.shape[0] !== cellCount) return { totalCounts: null };
  const totalCounts = new Map<number, number>();
  for (let i = 0; i < cellIdChunk.shape[0]; i++) {
    totalCounts.set(valueAt(cellIdChunk.data, i), valueAt(totalCountsChunk.data, i));
  }
  return { totalCounts };
};

const validateSegmentation = async (
  ctx: ValidationContext,
  folder: string,
  imageSize: ImageSize | null
): Promise<CellsSummary | null> => {
  const base = `${ZARR_SUBPATHS.cells.base}/${folder}`;
  const attrs = await readJson(ctx, `${base}/.zattrs`);
  if (attrs === undefined) addIssue(ctx, 'error', 'Segmentation .zattrs missing (no cluster labels)', base);

  const clusterLabels: { key: string; index: number; order: Set<string> }[] = [];
  let clusterLabelCount: number | undefined;
  if (attrs) {
    if (!isObject(attrs.cluster_labels) || !Object.keys(attrs.cluster_labels).length) {
      addIssue(ctx, 'error', 'cluster_labels missing or empty', base);
    } else {
      clusterLabelCount = Object.keys(attrs.cluster_labels).length;
      Object.entries(attrs.cluster_labels as Json).forEach(([key, label]) => {
        const order = label?.clusterID_order;
        const colors = label?.clusterID_colors;
        if (!Number.isInteger(label?.index))
          addIssue(ctx, 'error', 'Cluster label without an integer index', `${base}: ${key}`);
        if (!isStringArray(order)) addIssue(ctx, 'warning', 'Cluster label without clusterID_order', `${base}: ${key}`);
        if (!isObject(colors)) addIssue(ctx, 'warning', 'Cluster label without clusterID_colors', `${base}: ${key}`);
        if (isStringArray(order) && isObject(colors)) {
          const withoutColor = order.filter((clusterId) => !(clusterId in colors));
          if (withoutColor.length) {
            addIssue(ctx, 'warning', 'Cluster ids without a color', `${base}: ${key}, ${withoutColor.length} ids`);
          }
        }
        if (Number.isInteger(label?.index) && isStringArray(order)) {
          clusterLabels.push({ key, index: label.index, order: new Set(order) });
        }
      });
    }
    if (!isStringArray(attrs.cluster_labels_order)) {
      addIssue(ctx, 'warning', 'cluster_labels_order missing', base);
    } else if (isObject(attrs.cluster_labels)) {
      attrs.cluster_labels_order
        .filter((key: string) => !(key in attrs.cluster_labels))
        .forEach((key: string) =>
          addIssue(ctx, 'warning', 'cluster_labels_order references an unknown label', `${base}: ${key}`)
        );
    }
  }

  const fields = Object.keys(CELL_ARRAYS);
  const metaList = await Promise.all(fields.map((field) => readArrayMeta(ctx, `${base}/${field}`)));
  const metas = Object.fromEntries(fields.map((field, index) => [field, metaList[index]]));

  const dimensions = {
    cells: metas[ZARR_CELL_FIELDS.cellId]?.shape[0],
    proteins: metas[ZARR_CELL_FIELDS.proteinNames]?.shape[0],
    genes: metas[ZARR_CELL_FIELDS.geneNames]?.shape[0]
  };

  fields.forEach((field) => {
    const spec = CELL_ARRAYS[field];
    const meta = metas[field];
    const path = `${base}/${field}`;
    if (meta === undefined) addIssue(ctx, 'error', 'Required cell array missing', path);
    if (!meta) return;

    if (meta.shape.length !== spec.ndim) {
      addIssue(
        ctx,
        'error',
        'Cell array has wrong number of dimensions',
        `${path}: [${meta.shape}], expected ${spec.ndim}D`
      );
      return;
    }
    if (!hasKind(meta, spec.kinds)) addIssue(ctx, 'error', 'Cell array has unexpected dtype', `${path}: ${meta.dtype}`);

    const expectedLength = {
      cells: dimensions.cells,
      cellsPlusOne: dimensions.cells === undefined ? undefined : dimensions.cells + 1,
      proteins: dimensions.proteins,
      genes: dimensions.genes,
      any: undefined
    }[spec.length];
    if (expectedLength !== undefined && meta.shape[0] !== expectedLength) {
      addIssue(
        ctx,
        'error',
        'Cell array length does not match',
        `${path}: ${meta.shape[0]}, expected ${expectedLength}`
      );
    }

    const expectedColumns =
      spec.columns === 'proteins'
        ? dimensions.proteins
        : spec.columns === 'clusterLabels'
          ? clusterLabelCount
          : spec.columns;
    if (expectedColumns !== undefined && meta.shape[1] !== expectedColumns) {
      addIssue(
        ctx,
        'error',
        'Cell array has wrong number of columns',
        `${path}: ${meta.shape[1]}, expected ${expectedColumns}`
      );
    }
  });

  const geneCounts = metas[ZARR_CELL_FIELDS.geneCounts];
  const geneIndices = metas[ZARR_CELL_FIELDS.geneIndices];
  if (geneCounts && geneIndices && geneCounts.shape[0] !== geneIndices.shape[0]) {
    addIssue(
      ctx,
      'error',
      'gene_counts and gene_indices lengths differ',
      `${base}: ${geneCounts.shape[0]} vs ${geneIndices.shape[0]}`
    );
  }

  const clusterColumns = metas[ZARR_CELL_FIELDS.clusterId]?.shape[1];
  clusterLabels
    .filter(({ index }) => clusterColumns !== undefined && index >= clusterColumns)
    .forEach(({ key, index }) =>
      addIssue(ctx, 'error', 'Cluster label index out of range', `${base}: ${key} index ${index}`)
    );

  const genesShape = attrs?.genes_shape;
  if (Array.isArray(genesShape) && (genesShape[0] !== dimensions.cells || genesShape[1] !== dimensions.genes)) {
    addIssue(
      ctx,
      'warning',
      'genes_shape attribute does not match the arrays',
      `${base}: [${genesShape}] vs [${dimensions.cells}, ${dimensions.genes}]`
    );
  }

  if (ctx.mode !== 'full') return null;
  return validateSegmentationContent(ctx, base, metas, clusterLabels, imageSize);
};

const validateCells = async (ctx: ValidationContext, imageSize: ImageSize | null): Promise<CellsSummary | null> => {
  startSection(ctx, 'cells');
  const attrs = await readJson(ctx, ZARR_SUBPATHS.attrs.cells);
  if (attrs === undefined) addIssue(ctx, 'info', 'No segmentation (cells/.zattrs missing)');
  if (!attrs) return null;

  const { segmentation_order: order, segmentation_sources: sources } = attrs;
  if (!isStringArray(order) || !order.length) addIssue(ctx, 'error', 'segmentation_order missing or empty');
  if (!isObject(sources)) addIssue(ctx, 'error', 'segmentation_sources missing');
  if (!isStringArray(order) || !isObject(sources)) return null;

  const folders = order.flatMap((id) => {
    if (typeof sources[id] === 'string') return [sources[id] as string];
    addIssue(ctx, 'error', 'Segmentation without a source folder', id);
    return [];
  });

  startSection(ctx, 'cells', folders.length);
  // Transcripts are assigned to the first segmentation
  let summary: CellsSummary | null = null;
  for (const [index, folder] of folders.entries()) {
    if (ctx.signal.aborted) break;
    const folderSummary = await validateSegmentation(ctx, folder, imageSize);
    if (index === 0) summary = folderSummary;
    advanceProgress(ctx);
  }
  return summary;
};

const validateTranscripts = async (ctx: ValidationContext, imageSize: ImageSize | null, cells: CellsSummary | null) => {
  startSection(ctx, 'transcripts');
  const attrs = await readJson(ctx, ZARR_SUBPATHS.attrs.transcripts);
  if (attrs === undefined) addIssue(ctx, 'info', 'No transcripts (transcripts/.zattrs missing)');
  if (!attrs) return;

  const config = attrs.layer_config;
  const isValidConfig =
    isObject(config) &&
    ['layer_width', 'layer_height', 'tile_size'].every((key) => typeof config[key] === 'number' && config[key] > 0) &&
    Number.isInteger(config.layers) &&
    config.layers >= 0;
  if (!isValidConfig) {
    addIssue(ctx, 'error', 'layer_config missing or invalid (transcripts cannot be rendered)', JSON.stringify(config));
    return;
  }
  const { layer_width: layerWidth, layer_height: layerHeight, layers, tile_size: tileSize } = config;
  if (!isPowerOfTwo(tileSize))
    addIssue(ctx, 'warning', 'layer_config.tile_size is not a power of two', String(tileSize));
  if (imageSize && (imageSize.width !== layerWidth || imageSize.height !== layerHeight)) {
    addIssue(
      ctx,
      'warning',
      'Transcript extent differs from the image size',
      `layer ${layerWidth}x${layerHeight}, image ${imageSize.width}x${imageSize.height}`
    );
  }

  const { gene_colors: geneColors, gene_order: geneOrder } = attrs;
  if (!isObject(geneColors)) {
    addIssue(ctx, 'warning', 'gene_colors missing (points rendered white)');
  } else {
    Object.entries(geneColors)
      .filter(
        ([, color]) =>
          !(Array.isArray(color) && color.length === 3 && color.every((c) => Number.isInteger(c) && c >= 0 && c <= 255))
      )
      .forEach(([gene, color]) => addIssue(ctx, 'warning', 'Invalid gene color', `${gene}: ${JSON.stringify(color)}`));
  }
  if (!isStringArray(geneOrder)) addIssue(ctx, 'warning', 'gene_order missing');
  if (isObject(geneColors) && isStringArray(geneOrder)) {
    geneOrder
      .filter((gene) => !(gene in geneColors))
      .forEach((gene) => addIssue(ctx, 'warning', 'Genes without a color', gene));
    const ordered = new Set(geneOrder);
    Object.keys(geneColors)
      .filter((gene) => !ordered.has(gene))
      .forEach((gene) => addIssue(ctx, 'info', 'Genes with a color but not in gene_order', gene));
  }
  const knownGenes = isStringArray(geneOrder)
    ? new Set(geneOrder)
    : isObject(geneColors)
      ? new Set(Object.keys(geneColors))
      : null;

  // p0 = finest level
  const tiles: { level: number; x: number; y: number; size: number }[] = [];
  for (let level = 0; level <= layers; level++) {
    const size = tileSize / 2 ** (layers - level);
    for (let y = 0; y < Math.ceil(layerHeight / size); y++) {
      for (let x = 0; x < Math.ceil(layerWidth / size); x++) tiles.push({ level, x, y, size });
    }
  }

  const pointsPerLevel: number[] = new Array(layers + 1).fill(0);
  const unknownGenes = new Set<string>();
  const unknownCellIdTiles: string[] = [];
  let unknownCellIdCount = 0;
  // p0 transcripts per cell, compared with total_counts
  const transcriptsPerCell = new Map<number, number>();

  startSection(ctx, 'transcripts', tiles.length);
  await runPool(ctx, tiles, async ({ level, x, y, size }) => {
    const base = ZARR_SUBPATHS.transcripts.tile({ z: level, y, x });
    const metas = await Promise.all(TRANSCRIPT_TILE_FIELDS.map((field) => readArrayMeta(ctx, `${base}/${field}`)));
    ctx.checkedTiles += 1;
    advanceProgress(ctx);
    if (metas.some((meta) => meta === null)) return;

    const missing = TRANSCRIPT_TILE_FIELDS.filter((_, index) => metas[index] === undefined);
    if (missing.length === TRANSCRIPT_TILE_FIELDS.length) {
      addIssue(ctx, 'warning', 'Tile missing (rendered as empty)', base);
      return;
    }
    if (missing.length) {
      addIssue(ctx, 'error', 'Tile incomplete', `${base}: missing ${missing.join(', ')}`);
      return;
    }

    const [cellIdMeta, geneMeta, positionMeta] = metas as ZarrArrayMeta[];
    let hasMetadataError = false;
    TRANSCRIPT_TILE_FIELDS.forEach((field, index) => {
      if (!hasKind(metas[index]!, TRANSCRIPT_TILE_FIELD_KINDS[field])) {
        hasMetadataError = true;
        addIssue(ctx, 'error', `Tile ${field} has unexpected dtype`, `${base}/${field}: ${metas[index]!.dtype}`);
      }
    });
    const isColumn = (shape: number[]) => shape.length === 1 || (shape.length === 2 && shape[1] === 1);
    if (!isColumn(cellIdMeta.shape) || !isColumn(geneMeta.shape)) {
      hasMetadataError = true;
      addIssue(ctx, 'error', 'Tile cell_id / gene_name must have shape [n] or [n, 1]', base);
    }
    if (positionMeta.shape.length !== 2 || positionMeta.shape[1] !== 2) {
      addIssue(ctx, 'error', 'Tile position must have shape [n, 2]', `${base}/position: [${positionMeta.shape}]`);
      return;
    }
    const count = cellIdMeta.shape[0];
    if (geneMeta.shape[0] !== count || positionMeta.shape[0] !== count) {
      addIssue(
        ctx,
        'error',
        'Tile fields have different lengths',
        `${base}: cell_id ${count}, gene_name ${geneMeta.shape[0]}, position ${positionMeta.shape[0]}`
      );
      return;
    }
    if (count === 0) addIssue(ctx, 'info', 'Empty tiles', base);
    // Content of a tile with broken metadata would only add noise
    if (ctx.mode !== 'full' || count === 0 || hasMetadataError) return;

    const [cellIdChunk, geneChunk, positionChunk] = await Promise.all(
      TRANSCRIPT_TILE_FIELDS.map((field) => readArrayData(ctx, `${base}/${field}`))
    );
    if (!cellIdChunk || !geneChunk || !positionChunk) return;
    pointsPerLevel[level] += count;

    let nonFinite = 0;
    let outsideTile = 0;
    let outsideLayer = 0;
    let unknownCellIds = 0;
    for (let i = 0; i < count; i++) {
      const px = valueAt(positionChunk.data, i * 2);
      const py = valueAt(positionChunk.data, i * 2 + 1);
      if (!Number.isFinite(px) || !Number.isFinite(py)) nonFinite += 1;
      else if (!(px >= x * size && px <= (x + 1) * size && py >= y * size && py <= (y + 1) * size)) outsideTile += 1;
      if (!(px >= 0 && px <= layerWidth && py >= 0 && py <= layerHeight)) outsideLayer += 1;
      if (knownGenes) {
        const gene = stringAt(geneChunk.data, i);
        if (!knownGenes.has(gene)) unknownGenes.add(gene);
      }
      // 0 = not assigned to a cell
      const cellId = valueAt(cellIdChunk.data, i);
      if (!cells?.totalCounts || cellId === 0) continue;
      if (!cells.totalCounts.has(cellId)) unknownCellIds += 1;
      else if (level === 0) transcriptsPerCell.set(cellId, (transcriptsPerCell.get(cellId) ?? 0) + 1);
    }
    if (nonFinite) addIssue(ctx, 'error', 'Non-finite transcript positions', `${base}: ${nonFinite} of ${count}`);
    if (outsideTile) addIssue(ctx, 'error', 'Points outside their tile', `${base}: ${outsideTile} of ${count}`);
    if (outsideLayer)
      addIssue(ctx, 'warning', 'Points outside the layer extent', `${base}: ${outsideLayer} of ${count}`);
    if (unknownCellIds) {
      unknownCellIdCount += unknownCellIds;
      if (unknownCellIdTiles.length < MAX_EXAMPLES) unknownCellIdTiles.push(`${base}: ${unknownCellIds}`);
    }
  });

  if (ctx.mode !== 'full' || ctx.signal.aborted) return;
  if (unknownGenes.size) addIssue(ctx, 'warning', 'Genes in tiles but not in gene_order', [...unknownGenes]);
  if (unknownCellIdCount) {
    addIssue(
      ctx,
      'warning',
      `Transcripts reference ${unknownCellIdCount} cell ids missing from the segmentation`,
      unknownCellIdTiles
    );
  }

  if (cells?.totalCounts) {
    let mismatched = 0;
    const examples: string[] = [];
    cells.totalCounts.forEach((total, cellId) => {
      const transcripts = transcriptsPerCell.get(cellId) ?? 0;
      if (transcripts === total) return;
      mismatched += 1;
      if (examples.length < MAX_EXAMPLES)
        examples.push(`cell ${cellId}: ${transcripts} transcripts, total_counts ${total}`);
    });
    if (mismatched) {
      addIssue(ctx, 'warning', `p0 transcripts per cell differ from total_counts in ${mismatched} cells`, examples);
    }
  }

  // Coarser levels are subsamples of finer ones
  pointsPerLevel.forEach((points, level) => {
    if (level > 0 && points > pointsPerLevel[level - 1]) {
      addIssue(
        ctx,
        'warning',
        'Coarser level has more points than the finer one',
        `p${level}: ${points}, p${level - 1}: ${pointsPerLevel[level - 1]}`
      );
    }
  });
  addIssue(
    ctx,
    'info',
    'Points per level',
    pointsPerLevel.map((points, level) => `p${level}: ${points.toLocaleString('en-US')}`).join(', ')
  );
};

const validateMisc = async (ctx: ValidationContext) => {
  startSection(ctx, 'misc');
  if ((await readBytes(ctx, ZARR_SUBPATHS.misc.summary)) === undefined) {
    addIssue(ctx, 'warning', 'Summary report missing', ZARR_SUBPATHS.misc.summary);
  }
  advanceProgress(ctx);
};

const sortIssues = (issues: ZarrValidationIssue[]) =>
  [...issues].sort(
    (a, b) =>
      SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section) ||
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
  );

export const validateZarr = async ({
  mode,
  storeFactory,
  signal,
  onProgress
}: {
  mode: ZarrValidationMode;
  storeFactory: ZarritaStoreFactory;
  signal: AbortSignal;
  onProgress: (progress: ZarrValidationProgress) => void;
}): Promise<ZarrValidationReport> => {
  const startedAt = performance.now();
  const ctx: ValidationContext = {
    mode,
    storeFactory,
    signal,
    section: 'root',
    issues: new Map(),
    checkedArrays: 0,
    checkedTiles: 0,
    progress: { done: 0, total: 0, reportedAt: 0 },
    onProgress
  };

  try {
    await validateRoot(ctx);
    const imageSize = signal.aborted ? null : await validateImages(ctx);
    const cells = signal.aborted ? null : await validateCells(ctx, imageSize);
    if (!signal.aborted) await validateTranscripts(ctx, imageSize, cells);
    if (!signal.aborted) await validateMisc(ctx);
  } catch (error) {
    addIssue(ctx, 'error', 'Validation stopped by an unexpected error', (error as Error).message);
  }

  return {
    mode,
    issues: sortIssues([...ctx.issues.values()]),
    checkedArrays: ctx.checkedArrays,
    checkedTiles: ctx.checkedTiles,
    durationMs: performance.now() - startedAt,
    isCancelled: signal.aborted
  };
};

export const formatReportAsText = (report: ZarrValidationReport, datasetName: string) => {
  const count = (severity: ZarrValidationSeverity) =>
    report.issues.filter((issue) => issue.severity === severity).length;
  const lines = [
    `Zarr validation (${report.mode}): ${datasetName}`,
    `${count('error')} errors, ${count('warning')} warnings, ${count('info')} info | ` +
      `${report.checkedArrays} arrays, ${report.checkedTiles} tiles, ${(report.durationMs / 1000).toFixed(1)} s` +
      (report.isCancelled ? ' | CANCELLED' : ''),
    ''
  ];
  report.issues.forEach((issue) => {
    lines.push(
      `[${issue.severity.toUpperCase()}] ${issue.section}: ${issue.message}${issue.count > 1 ? ` (x${issue.count})` : ''}`
    );
    issue.examples.forEach((example) => lines.push(`  - ${example}`));
  });
  return lines.join('\n');
};
