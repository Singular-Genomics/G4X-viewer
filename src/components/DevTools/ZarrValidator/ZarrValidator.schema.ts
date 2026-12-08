import { ZARR_CELL_FIELDS } from '../../../utils/ZarrPaths';
import { CellArraySpec, DtypeKind } from './ZarrValidator.types';

// Mirrors what the viewer reads

export const IMAGE_KINDS = ['multiplex', 'h_and_e'] as const;

// Supported by Viv
export const SUPPORTED_IMAGE_DTYPES = ['u1', 'u2', 'u4', 'i1', 'i2', 'i4', 'f4', 'f8'];

export const MAX_PYRAMID_LEVELS = 20;

export const CELL_ARRAYS: Record<string, CellArraySpec> = {
  [ZARR_CELL_FIELDS.cellId]: { ndim: 1, kinds: ['int'], length: 'cells' },
  [ZARR_CELL_FIELDS.area]: { ndim: 1, kinds: ['int', 'float'], length: 'cells' },
  [ZARR_CELL_FIELDS.clusterId]: { ndim: 2, kinds: ['string', 'int'], length: 'cells', columns: 'clusterLabels' },
  [ZARR_CELL_FIELDS.polygonOffsets]: { ndim: 1, kinds: ['int'], length: 'cellsPlusOne' },
  [ZARR_CELL_FIELDS.polygonVerticesXy]: { ndim: 2, kinds: ['int', 'float'], length: 'any', columns: 2 },
  [ZARR_CELL_FIELDS.proteinValues]: { ndim: 2, kinds: ['int', 'float'], length: 'cells', columns: 'proteins' },
  [ZARR_CELL_FIELDS.proteinNames]: { ndim: 1, kinds: ['string'], length: 'proteins' },
  [ZARR_CELL_FIELDS.totalCounts]: { ndim: 1, kinds: ['int', 'float'], length: 'cells' },
  [ZARR_CELL_FIELDS.totalGenes]: { ndim: 1, kinds: ['int', 'float'], length: 'cells' },
  [ZARR_CELL_FIELDS.umap]: { ndim: 2, kinds: ['int', 'float'], length: 'cells', columns: 2 },
  [ZARR_CELL_FIELDS.position]: { ndim: 2, kinds: ['int', 'float'], length: 'cells', columns: 2 },
  [ZARR_CELL_FIELDS.geneNames]: { ndim: 1, kinds: ['string'], length: 'genes' },
  [ZARR_CELL_FIELDS.geneCounts]: { ndim: 1, kinds: ['int', 'float'], length: 'any' },
  [ZARR_CELL_FIELDS.geneIndices]: { ndim: 1, kinds: ['int'], length: 'any' },
  [ZARR_CELL_FIELDS.geneIndptr]: { ndim: 1, kinds: ['int'], length: 'cellsPlusOne' }
};

export const TRANSCRIPT_TILE_FIELDS = ['cell_id', 'gene_name', 'position'] as const;

export const TRANSCRIPT_TILE_FIELD_KINDS: Record<(typeof TRANSCRIPT_TILE_FIELDS)[number], DtypeKind[]> = {
  cell_id: ['int'],
  gene_name: ['string'],
  position: ['int', 'float']
};
