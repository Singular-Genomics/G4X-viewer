import { useEffect, useRef, useState } from 'react';
import { devToolsStats } from '../../../stores/DevToolsStore';
import { DevToolsSnapshot, NetworkRequestCategory, NetworkRequestEntry } from './DevToolsHud.types';

const HUD_REFRESH_MS = 500;
const NETWORK_WINDOW_MS = 5000;

const getRequestCategory = (url: string): NetworkRequestCategory => {
  if (url.includes('/images/')) return 'images';
  if (url.includes('/transcripts/')) return 'transcripts';
  if (url.includes('/cells/')) return 'cells';
  return 'other';
};

// Chromium only
const getUsedHeapBytes = () =>
  (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null;

const takeSnapshot = (requests: NetworkRequestEntry[]): DevToolsSnapshot => {
  const { transcriptTiles } = devToolsStats;
  const { recentLoadTimesMs } = transcriptTiles;
  const requestCounts = { images: 0, transcripts: 0, cells: 0, other: 0 };
  let transferredBytes = 0;
  requests.forEach((request) => {
    requestCounts[request.category] += 1;
    transferredBytes += request.transferredBytes;
  });

  return {
    deckMetrics: devToolsStats.deckMetrics,
    transcriptTiles: {
      inFlight: transcriptTiles.inFlight,
      loaded: transcriptTiles.loaded,
      failed: transcriptTiles.failed,
      avgLoadTimeMs: recentLoadTimesMs.length
        ? recentLoadTimesMs.reduce((sum, time) => sum + time, 0) / recentLoadTimesMs.length
        : null,
      lastTile: transcriptTiles.lastTile
    },
    network: { requestCounts, transferredBytes },
    usedHeapBytes: getUsedHeapBytes()
  };
};

export const useDevToolsSnapshot = () => {
  const requestsRef = useRef<NetworkRequestEntry[]>([]);
  const [snapshot, setSnapshot] = useState<DevToolsSnapshot>(() => takeSnapshot([]));

  useEffect(() => {
    if (typeof PerformanceObserver === 'undefined') return;

    const observer = new PerformanceObserver((list) => {
      (list.getEntries() as PerformanceResourceTiming[]).forEach((entry) => {
        requestsRef.current.push({
          finishedAt: entry.responseEnd,
          category: getRequestCategory(entry.name),
          // 0 cross-origin without Timing-Allow-Origin
          transferredBytes: entry.transferSize
        });
      });
    });
    observer.observe({ type: 'resource' });

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => {
      const windowStart = performance.now() - NETWORK_WINDOW_MS;
      requestsRef.current = requestsRef.current.filter((request) => request.finishedAt >= windowStart);
      setSnapshot(takeSnapshot(requestsRef.current));
    }, HUD_REFRESH_MS);

    return () => window.clearInterval(interval);
  }, []);

  return snapshot;
};
