import { open, get, FetchStore, ByteStringArray, UnicodeStringArray } from 'zarrita';
import axios from 'axios';
import type {
  ZarrLayerConfig,
  ZarrColorMapAttrs,
  ZarrTranscriptAttrs,
  ZarrTranscriptSource,
  ZarrTranscriptField,
  ZarrTileCoordinates,
  ZarrTranscriptTileData,
  ZarrTranscriptPoint,
  ZarrCellsData,
  ZarrCellsSegmentations,
  ZarritaStoreFactory,
  ZarrRunMetadata
} from './ZarrDataSet.types';
import { createZarrPaths, ZARR_SUBPATHS, ZARR_CELL_FIELDS } from './ZarrPaths';
import { loadCellsFromZarr, loadCellsFromStoreFactory, fetchClusterIdsFromStoreFactory } from './ZarrCellsLoader';

const noCacheHeaders = { 'Cache-Control': 'no-cache' };

// The layer uses geneName as the color/filter key. For indexed Direct-Seq it must
// be the full probe name, since several variants can share the same gene.
const tileStrings = (data: unknown, probeOrder?: string[]) => {
  if (probeOrder) {
    if (!(data instanceof Uint16Array)) throw new Error('Expected uint16 Direct-Seq probe indices');
    return {
      get(i: number) {
        const name = probeOrder[data[i]];
        if (typeof name !== 'string') throw new Error(`Unknown Direct-Seq probe index ${data[i]}`);
        return name;
      }
    };
  }
  // Zarrita decodes both fixed-width ASCII (S) and Unicode (U) through get().
  if (data instanceof ByteStringArray || data instanceof UnicodeStringArray) return data;
  if (Array.isArray(data)) return { get: (i: number) => String(data[i]) };
  throw new Error('Expected a string tile array');
};

export class NoCacheFetchStore {
  constructor(public url: string) {}

  async get(key: string): Promise<Uint8Array | undefined> {
    const url = `${this.url.replace(/\/$/, '')}/${key.replace(/^\//, '')}`;
    const response = await fetch(url, { cache: 'no-cache' });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`Request unsuccessful: ${response.statusText}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

/**
 * ZarrDataSet - manages Zarr structure URL formatting
 *
 * Structure: /{cells,images,transcripts,misc}
 * - images/multiplex: /images/multiplex/{level}
 * - images/h_and_e: /images/h_and_e/{level}
 * - cells/{segmentation}: /cells/{segmentation}/{area,cell_id,cluster_id,total_counts,total_genes,umap,
 *     position,polygon_offsets,polygon_vertices_xy,protein_names,protein_values,
 *     gene_names,gene_counts,gene_indices,gene_indptr}
 *   (cluster_labels & cluster_labels_order live in /cells/{segmentation}/.zattrs)
 * - transcripts: /transcripts/p{z}/y{yy}/x{xx}/{cell_id,gene_name,position}
 * - direct_seq: /direct_seq/p{z}/y{yy}/x{xx}/{cell_id,probe,position,sequence,mean_QS}
 * - run_metadata: stored in .zattrs at root level
 */
export class ZarrDataSet {
  private zarrURL: string;
  private paths: ReturnType<typeof createZarrPaths>;
  private transcriptAttrs: Partial<Record<ZarrTranscriptSource, ZarrTranscriptAttrs>> = {};
  private storeFactory: ZarritaStoreFactory;
  private isCustomStore: boolean;

  private async hasZarrNode(path: string): Promise<boolean> {
    try {
      const response = await axios.head(path, { headers: noCacheHeaders });
      const contentType = response.headers['content-type'] ?? '';
      return !contentType.includes('text/html');
    } catch {
      return false;
    }
  }

  constructor(zarrUrl: string, storeFactory?: ZarritaStoreFactory) {
    this.zarrURL = zarrUrl.endsWith('/') ? zarrUrl.slice(0, -1) : zarrUrl;
    this.paths = createZarrPaths(this.zarrURL);
    this.isCustomStore = !!storeFactory;
    this.storeFactory = storeFactory ?? ((subpath: string) => new FetchStore(this.zarrURL + '/' + subpath));
  }

  public getBaseURL(): string {
    return this.zarrURL;
  }

  public isValid(): boolean {
    return /\.zarr\/?$/.test(this.zarrURL);
  }

  public getZarrDirectoryName(): string {
    const urlParts = this.zarrURL.split('/');
    const zarrDir = urlParts.find((part) => part.endsWith('.zarr'));
    return zarrDir || '';
  }

  public getMultiplexPath(): string {
    return this.paths.images.multiplex();
  }

  public getHAndEPath(): string {
    return this.paths.images.h_and_e();
  }

  public async isAccessible(): Promise<boolean> {
    const [hasGroup, hasAttrs] = await Promise.all([
      this.hasZarrNode(this.paths.attrs.group()),
      this.hasZarrNode(this.paths.attrs.root())
    ]);
    return hasGroup || hasAttrs;
  }

  public async hasImagesData(): Promise<boolean> {
    return this.hasZarrNode(this.paths.attrs.images());
  }

  public async hasTranscriptsData(): Promise<boolean> {
    const layerConfig = await this.fetchTranscriptLayerConfig();
    return layerConfig !== null;
  }

  public async hasDirectSeqData(): Promise<boolean> {
    // HEAD probe first, avoids the .zattrs error path when the group is absent
    if (!this.isCustomStore && !(await this.hasZarrNode(this.paths.attrs.directSeq()))) {
      return false;
    }
    const layerConfig = await this.fetchTranscriptLayerConfig('directSeq');
    return layerConfig !== null;
  }

  public async hasSegmentationData(): Promise<boolean> {
    return this.hasZarrNode(`${this.paths.cells.base()}/${ZARR_SUBPATHS.attrs.group}`);
  }

  public async fetchImageAxesMetadata(): Promise<{ unit: string; pixel_per_um: number } | null> {
    try {
      const response = await axios.get(this.paths.attrs.images(), { headers: noCacheHeaders });
      const axes = response.data?.axes;
      if (axes?.pixel_per_um) {
        return { unit: axes.unit ?? 'μm', pixel_per_um: axes.pixel_per_um };
      }
      return null;
    } catch (error) {
      console.error('Failed to fetch image axes metadata from .zattrs:', error);
      return null;
    }
  }

  public async fetchRunMetadata(): Promise<ZarrRunMetadata | null> {
    try {
      const response = await axios.get(this.paths.attrs.root(), { headers: noCacheHeaders });
      const metadata = response.data.run_metadata;
      if (!metadata) return null;
      return {
        metadata,
        smpInfoOrder: response.data.smp_info_order ?? []
      };
    } catch (error) {
      console.error('Failed to fetch run metadata from .zattrs:', error);
      return null;
    }
  }

  private async fetchTranscriptAttrs(source: ZarrTranscriptSource = 'transcripts'): Promise<ZarrTranscriptAttrs> {
    const cached = this.transcriptAttrs[source];
    if (cached) {
      return cached;
    }
    try {
      const store = this.storeFactory(ZARR_SUBPATHS[source].base);
      const data = await store.get(`/${ZARR_SUBPATHS.attrs.root}`);
      if (!data && this.isCustomStore) return {};

      const attrs: ZarrTranscriptAttrs = data
        ? JSON.parse(new TextDecoder().decode(data))
        : (await axios.get(this.paths.attrs[source](), { headers: noCacheHeaders })).data;
      if (
        source === 'directSeq' &&
        (!Array.isArray(attrs.probe_order) || !attrs.probe_order.length || !attrs.metadata)
      ) {
        return {};
      }
      this.transcriptAttrs[source] = attrs;
      return attrs;
    } catch (error) {
      console.error(`Failed to fetch ${source} .zattrs:`, error);
      return {};
    }
  }

  public async fetchTranscriptLayerConfig(
    source: ZarrTranscriptSource = 'transcripts'
  ): Promise<ZarrLayerConfig | null> {
    const attrs = await this.fetchTranscriptAttrs(source);
    return attrs.layer_config || null;
  }

  // Everything the filter table and colormap are built from, `metadata` takes precedence over gene_colors / gene_order
  public async fetchColorMapAttrs(source: ZarrTranscriptSource = 'transcripts'): Promise<ZarrColorMapAttrs> {
    const { gene_colors, gene_order, metadata, metadata_order, probe_order } = await this.fetchTranscriptAttrs(source);
    if (source === 'directSeq' && probe_order && metadata) {
      // Include the dictionary key as a searchable column in the metadata table.
      const entries = Object.entries(metadata).map(([probe, fields]) => [probe, { probe, ...fields }] as const);
      return { metadata: Object.fromEntries(entries), metadata_order: metadata_order ?? probe_order };
    }
    return { gene_colors, gene_order, metadata, metadata_order };
  }

  public async detectLayerConfig(source: ZarrTranscriptSource = 'transcripts'): Promise<ZarrLayerConfig | null> {
    try {
      const transcriptConfig = await this.fetchTranscriptLayerConfig(source);
      if (transcriptConfig || source === 'directSeq') {
        return transcriptConfig;
      }

      const response = await axios.get(this.paths.attrs.multiplexLevel(0), { headers: noCacheHeaders });
      const metadata = response.data;
      const shape = metadata.shape;
      const chunks = metadata.chunks;

      const pyramidLevels = await this.detectPyramidLevels();

      return {
        layer_width: shape[shape.length - 1],
        layer_height: shape[shape.length - 2],
        layers: pyramidLevels.length > 0 ? pyramidLevels.length - 1 : 4,
        tile_size: chunks[chunks.length - 1]
      };
    } catch (error) {
      console.error('Failed to auto-detect layer config:', error);
      return null;
    }
  }

  private async detectPyramidLevels(): Promise<number[]> {
    const levels: number[] = [];
    for (let level = 0; level <= 10; level++) {
      try {
        await axios.head(this.paths.attrs.multiplexLevel(level), { headers: noCacheHeaders });
        levels.push(level);
      } catch {
        break;
      }
    }
    return levels.length > 0 ? levels : [0, 1, 2, 3, 4];
  }

  private async getTileConfig(source: ZarrTranscriptSource) {
    const attrs = await this.fetchTranscriptAttrs(source);
    const isDirectSeq = source === 'directSeq';
    const probeOrder = isDirectSeq ? attrs.probe_order : undefined;
    if (isDirectSeq && !probeOrder) return null;
    const nameField: ZarrTranscriptField = isDirectSeq ? 'probe' : 'gene_name';
    return {
      nameField,
      probeOrder,
      metadata: probeOrder ? attrs.metadata : undefined,
      maxZoom: attrs.layer_config?.layers ?? 4
    };
  }

  public async getTranscriptTileData(
    { z, y, x }: ZarrTileCoordinates,
    source: ZarrTranscriptSource = 'transcripts'
  ): Promise<ZarrTranscriptTileData | null> {
    try {
      const config = await this.getTileConfig(source);
      if (!config) return null;
      const { nameField, probeOrder, metadata, maxZoom } = config;
      const invertedZ = maxZoom - z;

      const tileField = (field: ZarrTranscriptField) => ZARR_SUBPATHS[source].tileField({ z: invertedZ, y, x, field });
      const isDirectSeq = source === 'directSeq';

      // open.v2 + attrs: false skips the .zattrs request (tile arrays have none, so it always ends in a 404 round trip)
      // and the Zarr v3 fallback probe for missing tiles. Transcript data is Zarr v2 only.
      const openField = (field: ZarrTranscriptField) =>
        open.v2(this.storeFactory(tileField(field)), { kind: 'array', attrs: false }).catch(() => null);

      // sequence and mean_QS are Direct-Seq only
      const [cellIdArray, geneNameArray, positionArray, sequenceArray, meanQsArray] = await Promise.all([
        openField('cell_id'),
        openField(nameField),
        openField('position'),
        isDirectSeq ? openField('sequence') : null,
        isDirectSeq ? openField('mean_QS') : null
      ]);

      if (!cellIdArray || !geneNameArray || !positionArray) {
        return { pointsData: [], numberOfPoints: 0 };
      }

      const [cellIdChunk, geneNameChunk, positionChunk, sequenceChunk, meanQsChunk] = await Promise.all([
        get(cellIdArray),
        get(geneNameArray),
        get(positionArray),
        sequenceArray && get(sequenceArray),
        meanQsArray && get(meanQsArray)
      ]);

      const cellIds = cellIdChunk.data as Int32Array;
      const geneNames = tileStrings(geneNameChunk.data, probeOrder);
      const positions = positionChunk.data as Int32Array;
      const sequences = sequenceChunk && tileStrings(sequenceChunk.data);
      const meanQs = meanQsChunk?.data as Float32Array | undefined;
      const numberOfPoints = cellIds.length;

      const pointsData: ZarrTranscriptPoint[] = [];
      for (let i = 0; i < numberOfPoints; i++) {
        const geneName = geneNames.get(i);
        const point: ZarrTranscriptPoint = {
          cellId: String(cellIds[i]),
          geneName,
          position: [positions[i * 2], positions[i * 2 + 1]]
        };
        const target = metadata?.[geneName]?.gene_name;
        if (typeof target === 'string') point.target = target;
        if (sequences) point.sequence = sequences.get(i);
        if (meanQs) point.meanQs = meanQs[i];
        pointsData.push(point);
      }

      return {
        pointsData,
        numberOfPoints
      };
    } catch (error) {
      console.error(`Failed to fetch transcript tile data [z:${z}, y:${y}, x:${x}]:`, error);
      return null;
    }
  }

  public async getTranscriptTileRawData(
    invertedZ: number,
    y: number,
    x: number,
    source: ZarrTranscriptSource = 'transcripts'
  ): Promise<{ cellIds: Int32Array; geneNames: unknown; positions: Int32Array; count: number } | null> {
    try {
      const tileParams = { z: invertedZ, y, x };
      const config =
        source === 'directSeq'
          ? await this.getTileConfig(source)
          : { nameField: 'gene_name' as const, probeOrder: undefined };
      if (!config) return null;
      const { nameField, probeOrder } = config;
      const openField = (field: ZarrTranscriptField) => {
        const params = { ...tileParams, field };
        const store = this.isCustomStore
          ? this.storeFactory(ZARR_SUBPATHS[source].tileField(params))
          : new NoCacheFetchStore(this.paths[source].tileField(params));
        return open.v2(store, { kind: 'array', attrs: false }).catch(() => null);
      };
      const [cellIdArray, geneNameArray, positionArray] = await Promise.all([
        openField('cell_id'),
        openField(nameField),
        openField('position')
      ]);

      if (!cellIdArray || !geneNameArray || !positionArray) return null;

      const [cellIdChunk, geneNameChunk, positionChunk] = await Promise.all([
        get(cellIdArray),
        get(geneNameArray),
        get(positionArray)
      ]);

      return {
        cellIds: cellIdChunk.data as Int32Array,
        geneNames: tileStrings(geneNameChunk.data, probeOrder),
        positions: positionChunk.data as Int32Array,
        count: (cellIdChunk.data as Int32Array).length
      };
    } catch (error) {
      console.error(`Failed to fetch transcript tile raw data [invertedZ:${invertedZ}, y:${y}, x:${x}]:`, error);
      return null;
    }
  }

  public async fetchCellsSegmentations(): Promise<ZarrCellsSegmentations> {
    const response = await axios.get(this.paths.attrs.cells());
    const attrs = response.data;
    return {
      segmentationOrder: attrs.segmentation_order as string[],
      segmentationSources: attrs.segmentation_sources as Record<string, string>
    };
  }

  public async fetchCellsData(segmentationFolderName: string, clusterLabelKey?: string): Promise<ZarrCellsData> {
    if (this.isCustomStore) {
      return loadCellsFromStoreFactory(this.storeFactory, segmentationFolderName, clusterLabelKey);
    }
    return loadCellsFromZarr(this, segmentationFolderName, clusterLabelKey);
  }

  public async fetchClusterIds(segmentationFolderName: string): Promise<{ data: any; columnCount: number }> {
    if (this.isCustomStore) {
      return fetchClusterIdsFromStoreFactory(this.storeFactory, segmentationFolderName);
    }
    const clusterIdArray = await open(
      new FetchStore(this.paths.cells.field(segmentationFolderName, ZARR_CELL_FIELDS.clusterId)),
      { kind: 'array' }
    );
    const chunk = await get(clusterIdArray);
    return { data: chunk.data, columnCount: chunk.shape[1] };
  }

  public async fetchSummaryHtmlBlob(): Promise<Blob | null> {
    const [dir, file] = ZARR_SUBPATHS.misc.summary.split('/');
    const store = this.storeFactory(dir);
    const data = await store.get(`/${file}`);
    if (!data) return null;

    const content =
      data.buffer instanceof ArrayBuffer ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : data.slice();

    return new Blob([content], { type: 'text/html;charset=utf-8' });
  }
}
