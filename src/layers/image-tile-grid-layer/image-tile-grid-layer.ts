import { CompositeLayer } from '@deck.gl/core';
import { TileLayer } from '@deck.gl/geo-layers';
import { PathLayer, TextLayer } from '@deck.gl/layers';
import { ImageTileGridLayerProps } from './image-tile-grid-layer.types';

const GRID_COLOR: [number, number, number] = [255, 196, 0];

type TileBoundingBox = { left: number; top: number; right: number; bottom: number };
type TileIndex = { x: number; y: number; z: number };

// Mirrors Viv's MultiscaleImageLayer tiling, fetches nothing
class ImageTileGridLayer extends CompositeLayer<ImageTileGridLayerProps> {
  // Static field keeps it tree-shakeable
  static layerName = 'ImageTileGridLayer';

  renderLayers() {
    const { imageWidth, imageHeight, tileSize, pyramidLevels, showLabels } = this.props;

    return new TileLayer({
      id: `${this.props.id}-tiles`,
      tileSize,
      extent: [0, 0, imageWidth, imageHeight],
      minZoom: Math.round(-(pyramidLevels - 1)),
      maxZoom: 0,
      refinementStrategy: 'never',
      getTileData: ({ index }: { index: TileIndex }) => index,
      updateTriggers: {
        getTileData: [imageWidth, imageHeight, tileSize, pyramidLevels],
        renderSubLayers: [showLabels]
      },
      renderSubLayers: ({ id, tile }) => {
        const bbox = tile.bbox as TileBoundingBox;
        const { left, top } = bbox;
        // Clip edge tiles to the image
        const right = Math.min(bbox.right, imageWidth);
        const bottom = Math.min(bbox.bottom, imageHeight);
        const { x, y, z } = tile.index;

        return [
          new PathLayer({
            id: `${id}-outline`,
            data: [
              {
                path: [
                  [left, top],
                  [right, top],
                  [right, bottom],
                  [left, bottom],
                  [left, top]
                ]
              }
            ],
            getPath: (d) => d.path,
            getColor: GRID_COLOR,
            getWidth: 2,
            widthUnits: 'pixels'
          }),
          new TextLayer({
            id: `${id}-label`,
            // 1-based, like the UI
            data: [{ position: [left, top], text: `img L${-z + 1} [${x}, ${y}]` }],
            getPosition: (d) => d.position,
            getText: (d) => d.text,
            getTextAnchor: 'start',
            getAlignmentBaseline: 'top',
            getPixelOffset: [6, 6],
            getSize: 14,
            fontWeight: 'bold',
            getColor: GRID_COLOR,
            background: true,
            backgroundPadding: [6, 4],
            getBackgroundColor: [0, 0, 0, 220],
            visible: showLabels
          })
        ];
      }
    });
  }
}

export default ImageTileGridLayer;
