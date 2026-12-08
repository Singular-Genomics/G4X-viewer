import { DEV_TOOLS_ENABLED } from '../../shared/constants';
import { DeckMetrics, DevToolsStats, TranscriptTileLoadStats } from './DevToolsStore.types';

const RECENT_TILE_SAMPLES = 20;

// Mutable, polled by the HUD to avoid re-renders
export const devToolsStats: DevToolsStats = {
  deckMetrics: null,
  transcriptTiles: {
    inFlight: 0,
    loaded: 0,
    failed: 0,
    recentLoadTimesMs: [],
    lastTile: null
  }
};

export const recordDeckMetrics = (metrics: DeckMetrics) => {
  // Deck reuses the object
  devToolsStats.deckMetrics = { ...metrics };
};

export const recordTranscriptTileStart = () => {
  if (!DEV_TOOLS_ENABLED) return;
  devToolsStats.transcriptTiles.inFlight += 1;
};

// null = load failed
export const recordTranscriptTileEnd = (tile: TranscriptTileLoadStats | null) => {
  if (!DEV_TOOLS_ENABLED) return;
  const stats = devToolsStats.transcriptTiles;
  stats.inFlight = Math.max(stats.inFlight - 1, 0);

  if (!tile) {
    stats.failed += 1;
    return;
  }

  stats.loaded += 1;
  stats.lastTile = tile;
  stats.recentLoadTimesMs.push(tile.loadTimeMs);
  if (stats.recentLoadTimesMs.length > RECENT_TILE_SAMPLES) stats.recentLoadTimesMs.shift();
};
