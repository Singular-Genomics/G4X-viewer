export type ImageTileGridLayerProps = {
  id?: string;
  visible?: boolean;
  imageWidth: number;
  imageHeight: number;
  tileSize: number;
  pyramidLevels: number;
  // Off when transcript labels include it
  showLabels: boolean;
};
