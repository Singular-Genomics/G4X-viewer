export type ZarrValidationMode = 'quick' | 'full';

export type ZarrValidationSeverity = 'error' | 'warning' | 'info';

export type ZarrValidationSection = 'root' | 'images' | 'cells' | 'transcripts' | 'misc';

export type ZarrValidationIssue = {
  severity: ZarrValidationSeverity;
  section: ZarrValidationSection;
  message: string;
  count: number;
  examples: string[];
};

export type ZarrValidationProgress = {
  section: ZarrValidationSection;
  done: number;
  total: number;
};

export type ZarrValidationReport = {
  mode: ZarrValidationMode;
  issues: ZarrValidationIssue[];
  checkedArrays: number;
  checkedTiles: number;
  durationMs: number;
  isCancelled: boolean;
};

export type ZarrArrayMeta = {
  shape: number[];
  chunks: number[];
  dtype: string;
};

export type DtypeKind = 'int' | 'float' | 'string';

export type CellArraySpec = {
  ndim: number;
  kinds: DtypeKind[];
  // First dimension
  length: 'cells' | 'cellsPlusOne' | 'proteins' | 'genes' | 'any';
  columns?: number | 'proteins' | 'clusterLabels';
};
