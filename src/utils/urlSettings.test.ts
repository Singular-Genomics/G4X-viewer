import { afterEach, describe, expect, it, vi } from 'vitest';
import { useChannelsStore } from '../stores/ChannelsStore';
import { useCellSegmentationLayerStore as cells } from '../stores/CellSegmentationLayerStore/CellSegmentationLayerStore';
import { useTranscriptLayerStore as transcripts } from '../stores/TranscriptLayerStore';
import { useViewerStore } from '../stores/ViewerStore';
import { useZarrDataStore as zarr } from '../stores/ZarrDataStore';
import {
  applyCellFilterUrlSettings,
  applyTranscriptFilterUrlSettings,
  applyUrlSettings,
  serializeSettings
} from './urlSettings';
import type { ClusterLabelEntry } from './ZarrCellsLoader';

// The registry only needs a view ID and the initial drawing mode in Node.
// Playwright exercises the real Viv and deck.gl modules in Chromium.
vi.mock('@hms-dbmi/viv', () => ({ DETAIL_VIEW_ID: 'detail' }));
vi.mock('@deck.gl-community/editable-layers', () => ({ DrawPolygonMode: class {} }));

afterEach(() => {
  cells.getState().reset();
  transcripts.getState().reset();
  zarr.getState().reset();
  useViewerStore.getState().reset();
  useChannelsStore.setState(useChannelsStore.getInitialState(), true);
});

describe('shared viewer links', () => {
  it('uses the loaded cluster label order for filter indices and color overrides', () => {
    const labels: ClusterLabelEntry[] = [
      { key: 'default', displayName: 'Default', index: 0, clusterIdOrder: ['0', '1'], clusterIdColors: {} },
      {
        key: 'type',
        displayName: 'Type',
        index: 1,
        clusterIdOrder: ['T', 'B'],
        clusterIdColors: { T: [255, 0, 0], B: [0, 255, 0] }
      }
    ];
    const defaults = [
      { clusterId: 'B', color: [0, 255, 0] },
      { clusterId: 'T', color: [255, 0, 0] }
    ];
    const colors = [defaults[0], { clusterId: 'T', color: [0, 0, 255] }];
    zarr.setState({ hasSegmentationData: true });
    cells.setState({
      availableClusterLabels: labels,
      selectedClusterLabelKey: 'type',
      cellNameFilters: new Set(['B']),
      cellColormapConfig: colors,
      isCellNameFilterOn: true
    });

    const params = serializeSettings();
    expect(params.get('seg_ck')).toBe('type');
    expect(params.get('seg_fi')).toBe('1');
    expect(params.get('seg_fc')).toBe('0:0000ff');

    cells.getState().reset();
    applyUrlSettings(params);
    // The loader resolves seg_ck before applying the deferred filters.
    cells.setState({ availableClusterLabels: labels, selectedClusterLabelKey: 'type', cellColormapConfig: defaults });
    applyCellFilterUrlSettings(params);
    expect(cells.getState()).toMatchObject({
      isCellNameFilterOn: true,
      cellNameFilters: new Set(['B']),
      cellColormapConfig: colors
    });
  });

  it('restores genes in dataset order after the transcript metadata arrives', () => {
    const params = new URLSearchParams('tr=1&tr_gf=1&tr_fi=0-1,9&tr_fc=1:ff8000');
    applyUrlSettings(params);
    applyTranscriptFilterUrlSettings(params);
    expect(transcripts.getState().geneNameFilters.size).toBe(0);
    const genes = ['Z', 'A', 'B'].map((gene_name) => ({ gene_name, color: [1, 2, 3] }));
    zarr.setState({ hasTranscriptsData: true, colorMapConfig: genes, loadedColorMapConfig: genes });
    applyTranscriptFilterUrlSettings(params);

    expect(transcripts.getState()).toMatchObject({
      isTranscriptLayerOn: true,
      isGeneNameFilterActive: true,
      geneNameFilters: new Set(['Z', 'A'])
    });
    expect(zarr.getState().colorMapConfig).toEqual([genes[0], { gene_name: 'A', color: [255, 128, 0] }, genes[2]]);
    expect(serializeSettings().get('tr_fi')).toBe('0-1');
    expect(serializeSettings().get('tr_fc')).toBe('1:ff8000');
  });

  it('preserves pre-solo visibility when the link is applied again after image loading', () => {
    useChannelsStore.setState({ channelsVisible: [true, true, true], loadedChannelsVisible: [true, true, true] });
    const params = new URLSearchParams('ch_v=1,0,1&ch_si=1');
    applyUrlSettings(params);
    applyUrlSettings(params);
    expect(useChannelsStore.getState().channelsVisible).toEqual([false, true, false]);
    expect(serializeSettings().get('ch_v')).toBe('1,0,1');
    useChannelsStore.getState().setSoloChannel(1);
    expect(useChannelsStore.getState().channelsVisible).toEqual([true, false, true]);
  });

  it('ignores malformed channel and camera settings without dropping valid settings', () => {
    applyUrlSettings(new URLSearchParams('ch_c=1,NaN,2&ch_cl=10,Infinity&cam=bad,0,1&ov=0'));
    expect(useViewerStore.getState()).toMatchObject({ viewState: null, isOverviewOn: false });
    expect(useChannelsStore.getState()).toMatchObject({ colors: [[255, 255, 255]], contrastLimits: [[0, 65535]] });
  });
});
