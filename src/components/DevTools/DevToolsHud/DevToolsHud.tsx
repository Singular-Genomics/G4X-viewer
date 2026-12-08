import { Box, Theme, Typography, alpha, useTheme } from '@mui/material';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { useViewerStore } from '../../../stores/ViewerStore';
import { useChannelsStore } from '../../../stores/ChannelsStore';
import { useCellSegmentationLayerStore } from '../../../stores/CellSegmentationLayerStore/CellSegmentationLayerStore';
import { usePyramidResolution } from '../../../hooks/usePyramidResolution.hook';
import { useDevToolsSnapshot } from './DevToolsHud.hooks';

const EMPTY_VALUE = '—';

const formatMegabytes = (bytes: number | null | undefined) =>
  typeof bytes === 'number' ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : EMPTY_VALUE;

export const DevToolsHud = () => {
  const theme = useTheme();
  const sx = styles(theme);
  const { t } = useTranslation();
  const { deckMetrics, transcriptTiles, network, usedHeapBytes } = useDevToolsSnapshot();

  const viewState = useViewerStore((store) => store.viewState);
  const pyramidResolution = usePyramidResolution();
  const getLoader = useChannelsStore((store) => store.getLoader);
  const loader = getLoader();
  const cellsCount = useCellSegmentationLayerStore((store) => store.cellMasksData?.length);

  const zoom = typeof viewState?.zoom === 'number' ? viewState.zoom : null;
  const target: number[] | undefined = viewState?.target;
  const { lastTile, avgLoadTimeMs } = transcriptTiles;
  const { requestCounts } = network;

  const rows: [string, string][] = [
    [t('devTools.hud.fps'), deckMetrics ? deckMetrics.fps.toFixed(0) : EMPTY_VALUE],
    [t('devTools.hud.jsHeap'), formatMegabytes(usedHeapBytes)],
    [t('devTools.hud.zoom'), zoom !== null ? zoom.toFixed(2) : EMPTY_VALUE],
    [t('devTools.hud.center'), target ? `${target[0].toFixed(0)}, ${target[1].toFixed(0)}` : EMPTY_VALUE],
    [
      t('devTools.hud.imageLevel'),
      loader[0] ? `${pyramidResolution + 1}/${loader.length} · ${loader[0].tileSize}px` : EMPTY_VALUE
    ],
    [
      t('devTools.hud.transcriptTiles'),
      t('devTools.hud.transcriptTilesValue', {
        inFlight: transcriptTiles.inFlight,
        loaded: transcriptTiles.loaded,
        failed: transcriptTiles.failed
      })
    ],
    [t('devTools.hud.avgTileLoad'), avgLoadTimeMs !== null ? `${avgLoadTimeMs.toFixed(0)} ms` : EMPTY_VALUE],
    [
      t('devTools.hud.lastTile'),
      lastTile
        ? t('devTools.hud.lastTileValue', {
            z: lastTile.z,
            x: lastTile.x,
            y: lastTile.y,
            points: lastTile.points,
            time: lastTile.loadTimeMs.toFixed(0)
          })
        : EMPTY_VALUE
    ],
    [t('devTools.hud.cells'), typeof cellsCount === 'number' ? String(cellsCount) : EMPTY_VALUE],
    [t('devTools.hud.requests'), t('devTools.hud.requestsValue', { ...requestCounts })],
    [
      t('devTools.hud.transferred'),
      network.transferredBytes > 0 ? formatMegabytes(network.transferredBytes) : EMPTY_VALUE
    ]
  ];

  return (
    <Box sx={sx.hud}>
      {rows.map(([label, value]) => (
        <Fragment key={label}>
          <Typography sx={sx.label}>{label}</Typography>
          <Typography sx={sx.value}>{value}</Typography>
        </Fragment>
      ))}
    </Box>
  );
};

const styles = (theme: Theme) => ({
  hud: {
    position: 'absolute',
    top: '52px',
    right: '10px',
    display: 'grid',
    gridTemplateColumns: 'auto auto',
    columnGap: '12px',
    padding: '8px 12px',
    borderRadius: '8px',
    backgroundColor: alpha(theme.palette.gx.primary.black, 0.8),
    pointerEvents: 'none',
    zIndex: 110
  },
  label: {
    fontFamily: 'monospace',
    fontSize: '14px',
    color: theme.palette.gx.mediumGrey[700]
  },
  value: {
    fontFamily: 'monospace',
    fontSize: '14px',
    color: theme.palette.gx.primary.white,
    textAlign: 'right'
  }
});
