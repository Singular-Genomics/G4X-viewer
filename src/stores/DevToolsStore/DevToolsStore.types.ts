import type { DeckProps } from '@deck.gl/core';

// Not exported by @deck.gl/core
export type DeckMetrics = Parameters<NonNullable<DeckProps['_onMetrics']>>[0];

export type DevToolsStore = DevToolsStoreValues & DevToolsStoreMethods;

export type DevToolsStoreValues = {
  isHudOn: boolean;
  showImageTileBoundaries: boolean;
};

export type DevToolsStoreMethods = {
  toggleHud: () => void;
  toggleImageTileBoundaries: () => void;
};

export type TranscriptTileLoadStats = {
  z: number;
  x: number;
  y: number;
  points: number;
  loadTimeMs: number;
};

export type DevToolsStats = {
  deckMetrics: DeckMetrics | null;
  transcriptTiles: {
    inFlight: number;
    loaded: number;
    failed: number;
    recentLoadTimesMs: number[];
    lastTile: TranscriptTileLoadStats | null;
  };
};
