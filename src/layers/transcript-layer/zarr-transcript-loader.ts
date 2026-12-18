import type { ZarrDataSet } from '../../utils/ZarrDataSet';
import type { ZarrTranscriptSource } from '../../utils/ZarrDataSet.types';

export class ZarrTranscriptLoader {
  // Reuse the dataset that loaded the layer config and probe dictionary.
  constructor(
    private zarrDataSet: ZarrDataSet,
    private source: ZarrTranscriptSource = 'transcripts'
  ) {}

  async loadTileData(z: number, x: number, y: number) {
    return await this.zarrDataSet.getTranscriptTileData({ z, y, x }, this.source);
  }
}
