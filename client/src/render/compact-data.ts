/**
 * Compact client data loader: fetch gzip-compressed static assets, decompress
 * them off the main thread where the browser supports DecompressionStream, and
 * decode the BBT1 terrain binary format (int16 row-delta, 1mm scale).
 */
export const TERRAIN_MAGIC = 'BBT1';
const TERRAIN_HEADER_BYTES = 24;

export class ClientDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClientDataError';
  }
}

export interface FetchProgressOptions {
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

function isGzip(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function gunzip(bytes: Uint8Array): Promise<ArrayBuffer> {
  if (typeof DecompressionStream === 'undefined') {
    throw new ClientDataError('当前浏览器不支持 gzip 解压（DecompressionStream 不可用）');
  }
  try {
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
    const stream = source.pipeThrough(
      new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>,
    );
    return await new Response(stream).arrayBuffer();
  } catch (err) {
    throw new ClientDataError(
      `解压客户端数据失败: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function concatChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Fetch raw bytes with progress based on Content-Length when available. */
export async function fetchResourceBytes(
  url: string,
  options: FetchProgressOptions = {},
): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetch(url, { signal: options.signal });
  } catch (err) {
    if (options.signal?.aborted) throw err;
    throw new ClientDataError(
      `加载资源失败: ${url} (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (!response.ok) {
    throw new ClientDataError(`加载资源失败: ${url} (HTTP ${response.status})`);
  }
  const totalHeader = response.headers?.get?.('content-length');
  const total = totalHeader ? Number(totalHeader) : 0;
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    options.onProgress?.(0);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.length > 0) {
        chunks.push(value);
        received += value.length;
        if (total > 0) options.onProgress?.(Math.min(1, received / total));
      }
    }
    options.onProgress?.(1);
    return concatChunks(chunks, received);
  }
  const buffer = await response.arrayBuffer();
  options.onProgress?.(1);
  return new Uint8Array(buffer);
}

/** Fetch a URL, transparently gunzipping BBT1 `.gz` payloads. */
export async function fetchMaybeGzip(
  url: string,
  options: FetchProgressOptions = {},
): Promise<ArrayBuffer> {
  const bytes = await fetchResourceBytes(url, options);
  if (isGzip(bytes)) return gunzip(bytes);
  // Copy into a dedicated ArrayBuffer so DataView offsets start at 0.
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export interface TerrainBinaryInfo {
  samplesPerSide: number;
  sampleCount: number;
  scale: number;
}

export function readTerrainBinaryInfo(buffer: ArrayBuffer): TerrainBinaryInfo {
  if (buffer.byteLength < TERRAIN_HEADER_BYTES) {
    throw new ClientDataError('地形数据过短，缺少 BBT1 文件头');
  }
  const view = new DataView(buffer);
  const magic = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3),
  );
  if (magic !== TERRAIN_MAGIC) {
    throw new ClientDataError(`地形数据格式无效（magic=${magic}）`);
  }
  const version = view.getUint32(4, true);
  const encoding = view.getUint32(8, true);
  if (version !== 1 || encoding !== 1) {
    throw new ClientDataError(`不支持的地形数据版本/编码: v${version}/e${encoding}`);
  }
  const scale = view.getUint32(12, true);
  const samplesPerSide = view.getUint32(16, true);
  const sampleCount = view.getUint32(20, true);
  if (scale <= 0 || samplesPerSide < 2 || sampleCount !== samplesPerSide * samplesPerSide) {
    throw new ClientDataError(
      `地形数据维度无效: samples=${samplesPerSide}, count=${sampleCount}, scale=${scale}`,
    );
  }
  if (buffer.byteLength !== TERRAIN_HEADER_BYTES + sampleCount * 2) {
    throw new ClientDataError(
      `地形数据长度不匹配: ${buffer.byteLength} != ${TERRAIN_HEADER_BYTES + sampleCount * 2}`,
    );
  }
  return { samplesPerSide, sampleCount, scale };
}

/** Decode BBT1 int16 row-delta heightfield into a Float32Array. */
export function decodeTerrainBinary(buffer: ArrayBuffer): Float32Array {
  const { samplesPerSide, sampleCount, scale } = readTerrainBinaryInfo(buffer);
  const view = new DataView(buffer);
  const heights = new Float32Array(sampleCount);
  let offset = TERRAIN_HEADER_BYTES;
  for (let z = 0; z < samplesPerSide; z += 1) {
    let prev = 0;
    const rowStart = z * samplesPerSide;
    for (let x = 0; x < samplesPerSide; x += 1) {
      prev += view.getInt16(offset, true);
      offset += 2;
      heights[rowStart + x] = prev / scale;
    }
  }
  return heights;
}

export async function fetchTerrainHeights(
  url: string,
  options: FetchProgressOptions = {},
): Promise<Float32Array> {
  const buffer = await fetchMaybeGzip(url, options);
  return decodeTerrainBinary(buffer);
}

export async function fetchGzipJson(
  url: string,
  options: FetchProgressOptions = {},
): Promise<unknown> {
  const buffer = await fetchMaybeGzip(url, options);
  try {
    return JSON.parse(new TextDecoder().decode(buffer));
  } catch (err) {
    throw new ClientDataError(
      `解析 JSON 失败: ${url} (${err instanceof Error ? err.message : String(err)})`,
    );
  }
}
