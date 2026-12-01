import { AdditiveColormapExtension, DETAIL_VIEW_ID, getDefaultInitialViewState, LensExtension } from '@hms-dbmi/viv';
import { useChannelsStore } from '../../stores/ChannelsStore/ChannelsStore';
import { useShallow } from 'zustand/react/shallow';
import { DEFAULT_OVERVIEW, DEFAULT_OVERVIEW_MOBILE, FILL_PIXEL_VALUE } from '../../shared/constants';
import { useViewerStore } from '../../stores/ViewerStore/ViewerStore';
import { Box, Button, Typography, useMediaQuery, useTheme, type Theme } from '@mui/material';
import {
  useCellSegmentationLayer,
  useTranscriptLayer,
  useResizableContainer,
  useBrightfieldImageLayer,
  usePolygonDrawingLayer,
  usePolygonTextLayer
} from './PictureInPictureViewerAdapter.hooks';
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { Tooltip } from '../Tooltip';
import { useTooltipStore } from '../../stores/TooltipStore';
import { debounce } from 'lodash';
import { useBrightfieldImagesStore } from '../../stores/BrightfieldImagesStore';
import { useSnackbar } from 'notistack';
import { PolygonDrawingMenu } from '../PolygonDrawingMenu';
import { usePolygonDrawingStore } from '../../stores/PolygonDrawingStore';
import PictureInPictureViewer from '../PictureInPictureViewer';
import { useTranslation } from 'react-i18next';
import { VIEWER_LOADING_TYPES } from '../../stores/ViewerStore';
import { PictureInPictureViewerAdapterProps } from './PictureInPictureViewerAdapter.types';
import { drawScaleBarOnCanvas } from '../ScaleBar/utils';
import { DrawPolygonMode } from '@deck.gl-community/editable-layers';
import type { Device } from '@luma.gl/core';

// Stop remounting after this many context losses to avoid a recovery loop
const MAX_CONTEXT_LOSS_RECOVERIES = 3;

export const PictureInPictureViewerAdapter = ({ isViewerActive = true }: PictureInPictureViewerAdapterProps) => {
  const theme = useTheme();
  const sx = styles(theme);
  const isDesktop = useMediaQuery(theme.breakpoints.up('md'));
  const getLoader = useChannelsStore((store) => store.getLoader);
  const [brightfieldImageSource] = useBrightfieldImagesStore(useShallow((store) => [store.brightfieldImageSource]));
  const loader = getLoader();
  const { t } = useTranslation();
  const { containerRef, containerSize } = useResizableContainer();
  const cellMasksLayer = useCellSegmentationLayer();
  const transcriptLayer = useTranscriptLayer();
  const brightfieldImageLayer = useBrightfieldImageLayer();
  const polygonDrawingLayer = usePolygonDrawingLayer();
  const polygonTextLayer = usePolygonTextLayer();
  const deckGLRef = useRef<any>(null);
  const { enqueueSnackbar } = useSnackbar();
  // Remount viewer on WebGL context loss
  const [deckKey, setDeckKey] = useState(0);
  // Browser refused a new WebGL context (Chrome blocks it after repeated GPU resets)
  const [isDeviceCreationFailed, setIsDeviceCreationFailed] = useState(false);
  const isContextLossUnrecoverable = deckKey > MAX_CONTEXT_LOSS_RECOVERIES || isDeviceCreationFailed;

  const debouncedUpdateRef = useRef<any>(null);

  useEffect(
    () =>
      useViewerStore.setState({
        viewportWidth: containerSize.width,
        viewportHeight: containerSize.height
      }),
    [containerSize]
  );

  const [colors, contrastLimits, channelsVisible, selections, isLayerVisible] = useChannelsStore(
    useShallow((store) => [
      store.colors,
      store.contrastLimits,
      store.channelsVisible,
      store.selections,
      store.isLayerVisible
    ])
  );
  const visibleChannels = isLayerVisible ? channelsVisible : [];

  const [colormap, isLensOn, isOverviewOn, lensSelection, onViewportLoad, viewState, isViewerLoading, physicalSize] =
    useViewerStore(
      useShallow((store) => [
        store.colormap,
        store.isLensOn,
        store.isOverviewOn,
        store.lensSelection,
        store.onViewportLoad,
        store.viewState,
        store.isViewerLoading,
        store.physicalSize
      ])
    );

  const [isPolygonDrawingEnabled, isDetecting, polygonDrawingMode, setDrawPolygonMode] = usePolygonDrawingStore(
    useShallow((store) => [store.isPolygonDrawingEnabled, store.isDetecting, store.mode, store.setDrawPolygonMode])
  );

  const canCancelPolygonDrawing = (eventTarget: EventTarget | null) => {
    const deckCanvas = deckGLRef.current?.deck?.canvas;
    return (
      eventTarget === deckCanvas &&
      isViewerActive &&
      isPolygonDrawingEnabled &&
      !isDetecting &&
      polygonDrawingMode instanceof DrawPolygonMode
    );
  };

  const handlePointerDownCapture = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 2 || !canCancelPolygonDrawing(event.target)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    setDrawPolygonMode();
  };

  const handleContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    if (!canCancelPolygonDrawing(event.target)) {
      return;
    }

    event.preventDefault();
  };

  // Deck.gl doesn't emit hover "out" when leaving the canvas
  const handlePointerOut = (event: PointerEvent<HTMLDivElement>) => {
    if (event.target === deckGLRef.current?.deck?.canvas) {
      useTooltipStore.setState({ object: undefined });
    }
  };

  useEffect(() => {
    debouncedUpdateRef.current = debounce(
      (zoom: number) => {
        const z = Math.min(Math.max(Math.round(-zoom), 0), loader.length - 1);
        useViewerStore.setState({
          pyramidResolution: z
        });
      },
      250,
      { trailing: true }
    );

    return () => {
      if (debouncedUpdateRef.current) {
        debouncedUpdateRef.current.cancel();
      }
    };
  }, [loader.length]);

  useEffect(() => {
    if (containerSize.width && containerSize.height && loader[0]?.shape?.length) {
      const width = containerSize.width;
      const height = containerSize.height;

      if (!viewState) {
        // Create initial viewState
        const defualtViewerState = getDefaultInitialViewState(loader, { width, height }, 0.5);

        useViewerStore.setState({
          viewState: {
            ...defualtViewerState,
            id: DETAIL_VIEW_ID,
            width,
            height
          }
        });
      } else {
        // Update existing viewState with new dimensions
        useViewerStore.setState({
          viewState: {
            ...viewState,
            width,
            height
          }
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loader, containerSize.width, containerSize.height]);

  const takeScreenshot = () => {
    try {
      const deck = deckGLRef.current?.deck;
      if (!deck?.canvas) throw new Error('DeckGL reference is not available');

      deck.redraw?.(true);

      const tempCanvas = document.createElement('canvas');
      const ctx = tempCanvas.getContext('2d');
      if (!ctx) throw new Error('Could not get canvas context');

      tempCanvas.width = deck.canvas.width;
      tempCanvas.height = deck.canvas.height;
      ctx.drawImage(deck.canvas, 0, 0);

      drawScaleBarOnCanvas(ctx, deck.canvas, viewState, physicalSize);

      const link = document.createElement('a');
      link.href = tempCanvas.toDataURL('image/png');
      link.download = `screenshot-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (error) {
      enqueueSnackbar({
        message: t('viewer.screenshotError', { message: (error as Error).message }),
        variant: 'gxSnackbar',
        titleMode: 'error'
      });
    }
  };

  const deckProps = {
    layers: [cellMasksLayer, transcriptLayer],
    ref: deckGLRef,
    onDeviceInitialized: (device: Device) => {
      device.lost.then(() => {
        // Ignore stale canvases
        if (deckGLRef.current?.deck?.device === device) setDeckKey((key) => key + 1);
      });
    },
    onError: (error: Error) => {
      console.error(error);
      // No device means WebGL context creation failed
      if (deckGLRef.current?.deck && !deckGLRef.current.deck.device) setIsDeviceCreationFailed(true);
    },
    glOptions: {
      preserveDrawingBuffer: true
    },
    controller: {
      doubleClickZoom: false
    }
  };

  if (brightfieldImageSource && !(isViewerLoading && isViewerLoading.type === VIEWER_LOADING_TYPES.BRIGHTFIELD_IMAGE)) {
    deckProps.layers = [brightfieldImageLayer, ...deckProps.layers];
  }

  if (polygonDrawingLayer) {
    deckProps.layers.push(polygonDrawingLayer as any);
  }

  if (polygonTextLayer) {
    deckProps.layers.push(polygonTextLayer as any);
  }

  if (isContextLossUnrecoverable) {
    return (
      <Box sx={sx.contextLostContainer}>
        <Typography sx={sx.contextLostText}>{t('viewer.webglContextLost')}</Typography>
        <Button
          variant="contained"
          onClick={() => window.location.reload()}
          sx={sx.reloadButton}
        >
          {t('viewer.reloadPage')}
        </Button>
      </Box>
    );
  }

  return (
    <Box
      sx={sx.viewerContainer}
      ref={containerRef}
      onPointerDownCapture={handlePointerDownCapture}
      onPointerOut={handlePointerOut}
      onContextMenu={handleContextMenu}
    >
      {containerSize.width && containerSize.height && viewState && loader[0]?.shape?.length && (
        <>
          <PictureInPictureViewer
            key={deckKey}
            contrastLimits={contrastLimits}
            colors={colors}
            channelsVisible={visibleChannels}
            overviewChannelsVisible={channelsVisible}
            loader={loader}
            selections={selections}
            overview={isDesktop ? DEFAULT_OVERVIEW : DEFAULT_OVERVIEW_MOBILE}
            overviewOn={isOverviewOn && !isPolygonDrawingEnabled}
            height={containerSize.height}
            width={containerSize.width}
            extensions={[colormap ? new AdditiveColormapExtension() : new LensExtension()]}
            lensSelection={lensSelection}
            lensEnabled={isLensOn}
            deckProps={deckProps}
            colormap={colormap}
            onViewportLoad={onViewportLoad}
            viewStates={viewState ? [viewState] : []}
            onViewStateChange={({ viewState: newViewState, viewId }: { viewState: any; viewId: any }) => {
              // Update the viewState immediately
              useViewerStore.setState({
                viewState: { ...newViewState, id: viewId }
              });

              // Update the pyramidResolution with debounce
              if (debouncedUpdateRef.current) {
                debouncedUpdateRef.current((newViewState as any).zoom);
              }
            }}
            hoverHooks={
              {
                handleValue: (values: any) =>
                  useViewerStore.setState({
                    pixelValues: values.map((value: any) =>
                      Number.isInteger(value) ? value.toFixed(1).toString() : FILL_PIXEL_VALUE
                    )
                  }),
                handleCoordnate: (coords: number[]) =>
                  coords &&
                  useViewerStore.setState({
                    hoverCoordinates: {
                      x: coords[0].toFixed(0).toString(),
                      y: coords[1].toFixed(0).toString()
                    }
                  })
              } as any
            }
          />
          {isDesktop && (
            <PolygonDrawingMenu
              takeScreenshot={takeScreenshot}
              isViewerActive={isViewerActive}
            />
          )}
          <Tooltip />
        </>
      )}
    </Box>
  );
};

const styles = (theme: Theme) => ({
  viewerContainer: {
    position: 'relative',
    width: '100%',
    height: '100%'
  },
  contextLostContainer: {
    width: '100%',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '16px',
    padding: '16px',
    boxSizing: 'border-box',
    textAlign: 'center'
  },
  contextLostText: {
    color: theme.palette.gx.lightGrey[900],
    fontSize: '16px'
  },
  reloadButton: {
    background: theme.palette.gx.gradients.brand(),
    fontWeight: 600,
    '&:hover': {
      boxShadow: `0px 4px 24px ${theme.palette.gx.primary.black}`
    }
  }
});
