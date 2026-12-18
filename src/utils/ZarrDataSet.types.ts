import { SingleMask, ColormapEntry, SegmentationMetadata } from '../shared/types';
import type { ClusterLabelEntry } from './ZarrCellsLoader';

export type ZarritaReadableStore = { get(key: string): Promise<Uint8Array | undefined> };
export type ZarritaStoreFactory = (subpath: string) => ZarritaReadableStore;

export type ZarrLayerConfig = {
  layer_width: number;
  layer_height: number;
  layers: number;
  tile_size: number;
};

export type ZarrGeneColors = Record<string, [number, number, number]>;

export type ZarrTranscriptAttrs = {
  layer_config?: ZarrLayerConfig;
  gene_colors?: ZarrGeneColors;
  gene_order?: string[];
  // Per-target metadata, fully replaces gene_colors / gene_order when present
  metadata?: Record<string, ZarrTargetMetadata>;
  metadata_order?: string[];
  // Indexed Direct-Seq tiles address this dictionary, independent of display order.
  probe_order?: string[];
};

// `color` is required, every other field (gene, hotspot, variant, length, ...) becomes a filter table column
export type ZarrTargetMetadata = { color: [number, number, number] } & Record<string, unknown>;

export type ZarrColorMapAttrs = Pick<ZarrTranscriptAttrs, 'gene_colors' | 'gene_order' | 'metadata' | 'metadata_order'>;

export type ZarrTranscriptSource = 'transcripts' | 'directSeq';

export type ZarrTileCoordinates = {
  z: number;
  y: number;
  x: number;
};

export type ZarrTranscriptTileData = {
  pointsData: ZarrTranscriptPoint[];
  numberOfPoints: number;
};

export type ZarrTranscriptPoint = {
  cellId: string;
  geneName: string;
  position: [number, number];
  target?: string;
  sequence?: string;
  meanQs?: number;
};

export type ZarrCellsData = {
  cellMasks: SingleMask[];
  colormap: ColormapEntry[];
  metadata: SegmentationMetadata;
  clusterLabels: ClusterLabelEntry[];
  selectedClusterLabelKey: string;
};

export type ZarrRunMetadata = {
  metadata: Record<string, any>;
  smpInfoOrder: string[];
};

export type ZarrCellsSegmentations = {
  segmentationOrder: string[];
  segmentationSources: Record<string, string>;
};

export type ZarrTranscriptField = 'cell_id' | 'gene_name' | 'probe' | 'position' | 'sequence' | 'mean_QS';

export type ZarrTranscriptTileFieldParams = ZarrTileCoordinates & {
  field: ZarrTranscriptField;
};

export type ZarrPathsCells = {
  base: () => string;
  segmentation: (folder: string) => string;
  field: (folder: string, field: string) => string;
};

export type ZarrPathsImages = {
  multiplex: (level?: number) => string;
  h_and_e: (level?: number) => string;
};

export type ZarrPathsTranscripts = {
  base: () => string;
  tile: (params: ZarrTileCoordinates) => string;
  tileField: (params: ZarrTranscriptTileFieldParams) => string;
};

export type ZarrPathsAttrs = {
  root: () => string;
  group: () => string;
  transcripts: () => string;
  directSeq: () => string;
  multiplexLevel: (level: number) => string;
  images: () => string;
  cells: () => string;
  cellsSegmentation: (folder: string) => string;
};

export type ZarrPathsMisc = {
  summary: () => string;
};

export type ZarrPathBuilder = {
  cells: ZarrPathsCells;
  images: ZarrPathsImages;
  transcripts: ZarrPathsTranscripts;
  directSeq: ZarrPathsTranscripts;
  attrs: ZarrPathsAttrs;
  misc: ZarrPathsMisc;
};
