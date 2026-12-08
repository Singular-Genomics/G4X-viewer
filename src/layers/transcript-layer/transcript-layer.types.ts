import { PickingInfo } from '@deck.gl/core';
import { ColorMapEntry, LayerConfig } from '../../stores/ZarrDataStore';
import { GeneNameFilterType } from '../../stores/TranscriptLayerStore';
import { PointData } from '../../shared/types';
import type { ZarritaStoreFactory } from '../../utils/ZarrDataSet.types';

export type SingleTileLayerProps = CompositeLayerProps & {
  layerData: LayerDataItem[];
  pointSize: number;
  showBoundries: boolean;
  showData: boolean;
  showDiscardedPoints: boolean;
  disabledTiledView: boolean;
  parsedColorMap: Record<string, number[]>;
  transcriptLevels: number;
  imageTileInfo: ImageTileInfo | null;
};

export type ImageTileInfo = {
  level: number;
  tileWorldSize: number;
};

export type LayerDataItem = {
  index: LayerDataIndex;
  textPosition: { x: number; y: number };
  points: PointData[];
  outlierPoints: PointData[];
  tileData: { width: number; height: number };
  boundingBox: number[];
};

export type TranscriptLayerProps = CompositeLayerProps & {
  zarrUrl?: string | null;
  zarrStoreFactory?: ZarritaStoreFactory;
  config: LayerConfig;
  geneFilters: GeneNameFilterType | 'all';
  pointSize: number;
  showTilesBoundries: boolean;
  showTilesData: boolean;
  showDiscardedPoints: boolean;
  overrideLayers: boolean;
  maxVisibleLayers: number;
  colormap: ColorMapEntry[];
  imageTileInfo?: ImageTileInfo | null;
  onHover?: (pikingInfo: PickingInfo) => void;
  onLoadingStateChange?: (isLoading: boolean) => void;
};

export type getTileDataProps = {
  index: LayerDataIndex;
  bbox: any;
};

type CompositeLayerProps = {
  id?: string;
  visible?: boolean;
  pickable?: boolean;
};

type LayerDataIndex = { x: number; y: number; z: number };
