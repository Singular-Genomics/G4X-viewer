import { afterEach, describe, expect, it } from 'vitest';
import { useCellSegmentationLayerStore as cells } from './CellSegmentationLayerStore';

afterEach(() => {
  cells.getState().reset();
});

describe('cluster name filters', () => {
  it('keeps filters separate per cluster label and clears them for a new dataset', () => {
    // Cluster IDs differ between labels, so a filter must never carry over to another label
    cells.getState().setSelectedClusterLabelKey('type');
    cells.getState().setCellNameFilter(new Set(['B']));
    cells.getState().toggleCellNameFilter();
    cells.getState().setSelectedClusterLabelKey('region');
    expect(cells.getState()).toMatchObject({ cellNameFilters: new Set(), isCellNameFilterOn: false });

    cells.getState().setCellNameFilter(new Set(['north']));
    cells.getState().setSelectedClusterLabelKey('type');
    expect(cells.getState()).toMatchObject({ cellNameFilters: new Set(['B']), isCellNameFilterOn: true });

    cells.getState().reset();
    cells.getState().setSelectedClusterLabelKey('type');
    expect(cells.getState()).toMatchObject({ cellNameFilters: new Set(), isCellNameFilterOn: false });
  });
});
