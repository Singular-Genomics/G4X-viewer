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

type ValidationContext = {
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

const validateSegmentation = async (ctx: ValidationContext, folder: string) => {
  const base = `${ZARR_SUBPATHS.cells.base}/${folder}`;
  const attrs = await readJson(ctx, `${base}/.zattrs`);
  if (attrs === undefined) addIssue(ctx, 'error', 'Segmentation .zattrs missing (no cluster labels)', base);

  const clusterLabels: { key: string; index: number }[] = [];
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
        if (Number.isInteger(label?.index)) clusterLabels.push({ key, index: label.index });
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
};

const validateCells = async (ctx: ValidationContext) => {
  startSection(ctx, 'cells');
  const attrs = await readJson(ctx, ZARR_SUBPATHS.attrs.cells);
  if (attrs === undefined) addIssue(ctx, 'info', 'No segmentation (cells/.zattrs missing)');
  if (!attrs) return;

  const { segmentation_order: order, segmentation_sources: sources } = attrs;
  if (!isStringArray(order) || !order.length) addIssue(ctx, 'error', 'segmentation_order missing or empty');
  if (!isObject(sources)) addIssue(ctx, 'error', 'segmentation_sources missing');
  if (!isStringArray(order) || !isObject(sources)) return;

  const folders = order.flatMap((id) => {
    if (typeof sources[id] === 'string') return [sources[id] as string];
    addIssue(ctx, 'error', 'Segmentation without a source folder', id);
    return [];
  });

  startSection(ctx, 'cells', folders.length);
  for (const folder of folders) {
    await validateSegmentation(ctx, folder);
    advanceProgress(ctx);
  }
};

const validateTranscripts = async (ctx: ValidationContext, imageSize: ImageSize | null) => {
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

  // p0 = finest level
  const tiles: { level: number; x: number; y: number }[] = [];
  for (let level = 0; level <= layers; level++) {
    const size = tileSize / 2 ** (layers - level);
    for (let y = 0; y < Math.ceil(layerHeight / size); y++) {
      for (let x = 0; x < Math.ceil(layerWidth / size); x++) tiles.push({ level, x, y });
    }
  }

  startSection(ctx, 'transcripts', tiles.length);
  await runPool(ctx, tiles, async ({ level, x, y }) => {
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
    TRANSCRIPT_TILE_FIELDS.forEach((field, index) => {
      if (!hasKind(metas[index]!, TRANSCRIPT_TILE_FIELD_KINDS[field])) {
        addIssue(ctx, 'error', `Tile ${field} has unexpected dtype`, `${base}/${field}: ${metas[index]!.dtype}`);
      }
    });
    const isColumn = (shape: number[]) => shape.length === 1 || (shape.length === 2 && shape[1] === 1);
    if (!isColumn(cellIdMeta.shape) || !isColumn(geneMeta.shape)) {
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
  });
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
  storeFactory,
  signal,
  onProgress
}: {
  storeFactory: ZarritaStoreFactory;
  signal: AbortSignal;
  onProgress: (progress: ZarrValidationProgress) => void;
}): Promise<ZarrValidationReport> => {
  const startedAt = performance.now();
  const ctx: ValidationContext = {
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
    if (!signal.aborted) await validateCells(ctx);
    if (!signal.aborted) await validateTranscripts(ctx, imageSize);
    if (!signal.aborted) await validateMisc(ctx);
  } catch (error) {
    addIssue(ctx, 'error', 'Validation stopped by an unexpected error', (error as Error).message);
  }

  return {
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
    `Zarr validation: ${datasetName}`,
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
