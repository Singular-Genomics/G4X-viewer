import { DeckMetrics, TranscriptTileLoadStats } from '../../../stores/DevToolsStore';

export type NetworkRequestCategory = 'images' | 'transcripts' | 'cells' | 'other';

export type NetworkRequestEntry = {
  finishedAt: number;
  category: NetworkRequestCategory;
  transferredBytes: number;
};

export type DevToolsSnapshot = {
  deckMetrics: DeckMetrics | null;
  transcriptTiles: {
    inFlight: number;
    loaded: number;
    failed: number;
    avgLoadTimeMs: number | null;
    lastTile: TranscriptTileLoadStats | null;
  };
  network: {
    requestCounts: Record<NetworkRequestCategory, number>;
    transferredBytes: number;
  };
  usedHeapBytes: number | null;
};
