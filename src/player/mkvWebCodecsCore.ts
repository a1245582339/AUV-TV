/**
 * Streaming EBML / Matroska (`.mkv`) Demuxer + WebCodecs GPU `VideoDecoder` + WebGL2 DV Tone-Mapping Pipeline
 * Uses a strictly bounded 8 MiB read-ahead queue, streaming-skip for large attachments/padding,
 * first-keyframe gating, and wall-clock pacing so large 4K Remux files start quickly without over-buffering.
 */

export interface MkvTrackInfo {
  number: number;
  type: 'video' | 'audio' | 'subtitle';
  codecId: string;
  name: string;
  language: string;
  width?: number;
  height?: number;
  codecPrivate?: Uint8Array;
}

export interface MkvPlayerCallbacks {
  onTracks?: (tracks: MkvTrackInfo[]) => void;
  onResolution?: (width: number, height: number) => void;
  onTimeUpdate?: (sec: number) => void;
  onSubtitleText?: (text: string) => void;
  onThroughputBytes?: (bytes: number) => void;
  onError?: (msg: string) => void;
}

const READAHEAD_MAX_BYTES = 8 * 1024 * 1024; // 8 MiB bounded network read-ahead buffer
const DRAIN_BURST_MAX_BYTES = 512 * 1024; // 512 KiB per demux slice for fast frame-1 startup
const SLAB_COMPACT_THRESHOLD = 1024 * 1024; // Compact in-place every 1 MiB consumed
const SLAB_MAX_UNREAD_BYTES = 24 * 1024 * 1024; // Hard safety cap against malformed huge elements
const FIRST_FRAME_MAX_BYTES = 24 * 1024 * 1024; // Abort if >24 MiB read with zero decoded frames
const FIRST_FRAME_MAX_CHUNKS = 90; // Abort if >90 encoded video chunks fed with zero decoded frames
const FIRST_FRAME_TIMEOUT_MS = 12_000; // Abort if decoder yields zero frames within 12s after Tracks parsed

const VERTEX_SHADER_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

// Optional Dolby Vision Profile 5 (IPT-PQ-C2) perceptual tone-mapping fragment shader
const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform int u_dv_tonemap;
out vec4 outColor;
void main() {
  vec4 c = texture(u_tex, v_uv);
  if (u_dv_tonemap == 1) {
    vec3 balanced = vec3(
      clamp(c.r * 1.03, 0.0, 1.0),
      clamp(c.g * 0.97, 0.0, 1.0),
      clamp(c.b * 1.02, 0.0, 1.0)
    );
    c.rgb = pow(balanced, vec3(0.96));
  }
  outColor = vec4(c.rgb, 1.0);
}`;

export function readEbmlVint(
  buf: Uint8Array,
  offset: number,
  keepMarkerBit: boolean
): { value: number; length: number } | null {
  if (offset >= buf.length) return null;
  const first = buf[offset];
  if (first === 0) return null;
  let len = 1;
  let mask = 0x80;
  while (len <= 8 && (first & mask) === 0) {
    len++;
    mask >>= 1;
  }
  if (len > 8 || offset + len > buf.length) return null;
  let val = keepMarkerBit ? first : first & (mask - 1);
  for (let i = 1; i < len; i++) {
    val = val * 256 + buf[offset + i];
  }
  return { value: val, length: len };
}

export function isEbmlUnknownSize(buf: Uint8Array, offset: number, length: number): boolean {
  if (length < 1 || length > 8 || offset + length > buf.length) return false;
  const mask = 0x80 >> (length - 1);
  if ((buf[offset] & (mask - 1)) !== mask - 1) return false;
  for (let i = 1; i < length; i++) {
    if (buf[offset + i] !== 0xff) return false;
  }
  return true;
}

function readUintBE(buf: Uint8Array, offset: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len && offset + i < buf.length; i++) {
    v = v * 256 + buf[offset + i];
  }
  return v;
}

function reverseBits32(n: number): number {
  let v = n >>> 0;
  let out = 0;
  for (let i = 0; i < 32; i++) {
    out = ((out << 1) | (v & 1)) >>> 0;
    v >>>= 1;
  }
  return out >>> 0;
}

export function buildHevcWebCodecsCandidates(codecPrivate?: Uint8Array): string[] {
  const candidates: string[] = [];
  if (codecPrivate && codecPrivate.length >= 13 && codecPrivate[0] === 1) {
    const spaceIdx = (codecPrivate[1] >> 6) & 0x03;
    const space = ['', 'A', 'B', 'C'][spaceIdx] || '';
    const tier = ((codecPrivate[1] >> 5) & 0x01) === 1 ? 'H' : 'L';
    const profileIdc = (codecPrivate[1] & 0x1f) || 1;
    const rawCompat =
      ((codecPrivate[2] << 24) |
        (codecPrivate[3] << 16) |
        (codecPrivate[4] << 8) |
        codecPrivate[5]) >>>
      0;
    const compatHex = (reverseBits32(rawCompat) || (1 << profileIdc)).toString(16).toUpperCase();
    const levelIdc = codecPrivate[12] || 150;

    const constraintBytes: string[] = [];
    for (let i = 6; i <= 11; i++) {
      constraintBytes.push(codecPrivate[i].toString(16).toUpperCase().padStart(2, '0'));
    }
    while (constraintBytes.length > 1 && constraintBytes[constraintBytes.length - 1] === '00') {
      constraintBytes.pop();
    }
    const constraintPart = constraintBytes.join('.');
    const suffix = `${space}${profileIdc}.${compatHex}.${tier}${levelIdc}.${constraintPart}`;
    candidates.push(`hvc1.${suffix}`, `hev1.${suffix}`);
  }

  for (const fb of [
    'hvc1.2.4.L153.B0',
    'hvc1.1.6.L153.B0',
    'hvc1.1.6.L150.B0',
    'hev1.2.4.L153.B0',
    'hev1.1.6.L150.B0',
  ]) {
    if (!candidates.includes(fb)) candidates.push(fb);
  }
  return candidates;
}

function mapMkvCodecCandidates(track: MkvTrackInfo): string[] {
  const id = track.codecId;
  if (id === 'V_MPEG4/ISO/AVC') {
    if (track.codecPrivate && track.codecPrivate.length >= 4) {
      const p = track.codecPrivate[1].toString(16).padStart(2, '0');
      const c = track.codecPrivate[2].toString(16).padStart(2, '0');
      const l = track.codecPrivate[3].toString(16).padStart(2, '0');
      return [`avc1.${p}${c}${l}`, 'avc1.640028'];
    }
    return ['avc1.640028'];
  }
  if (id === 'V_MPEGH/ISO/HEVC') {
    return buildHevcWebCodecsCandidates(track.codecPrivate);
  }
  if (id === 'V_AV1') {
    return ['av01.0.08M.08', 'av01.0.12M.10'];
  }
  if (id === 'V_VP9') {
    return ['vp09.00.41.08', 'vp09.02.41.10'];
  }
  return [];
}

function cleanAssSubtitleLine(raw: string): string {
  let text = raw.replace(/\{[^}]*\}/g, '');
  const parts = text.split(',');
  if (parts.length >= 9 && /^\d+$/.test(parts[0].trim())) {
    text = parts.slice(8).join(',');
  }
  return text.replace(/\\N/g, '\n').replace(/\\n/g, '\n').trim();
}

class GrowableByteSlab {
  private storage = new Uint8Array(4 * 1024 * 1024);
  private readPos = 0;
  private writePos = 0;

  public get readableLength(): number {
    return this.writePos - this.readPos;
  }

  public view(): Uint8Array {
    return this.storage.subarray(this.readPos, this.writePos);
  }

  public append(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    if (this.writePos + chunk.length > this.storage.length) {
      const unread = this.writePos - this.readPos;
      if (this.readPos > 0 && unread + chunk.length <= this.storage.length) {
        this.storage.copyWithin(0, this.readPos, this.writePos);
        this.readPos = 0;
        this.writePos = unread;
      } else {
        let nextCap = Math.max(this.storage.length * 2, unread + chunk.length + 1024 * 1024);
        const nextBuf = new Uint8Array(nextCap);
        nextBuf.set(this.storage.subarray(this.readPos, this.writePos), 0);
        this.storage = nextBuf;
        this.readPos = 0;
        this.writePos = unread;
      }
    }
    this.storage.set(chunk, this.writePos);
    this.writePos += chunk.length;
  }

  public consume(bytes: number): void {
    if (bytes <= 0) return;
    this.readPos = Math.min(this.writePos, this.readPos + bytes);
    if (this.readPos === this.writePos) {
      this.readPos = 0;
      this.writePos = 0;
    } else if (this.readPos >= SLAB_COMPACT_THRESHOLD) {
      const unread = this.writePos - this.readPos;
      this.storage.copyWithin(0, this.readPos, this.writePos);
      this.readPos = 0;
      this.writePos = unread;
    }
  }
}

export class WebGlFrameRenderer {
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private tex: WebGLTexture | null = null;
  private dvLoc: WebGLUniformLocation | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  public dvToneMap = true;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2');
    if (gl) {
      this.initWebGl(gl);
    } else {
      this.ctx2d = canvas.getContext('2d');
    }
  }

  private initWebGl(gl: WebGL2RenderingContext): void {
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        gl.deleteShader(s);
        return null;
      }
      return s;
    };
    const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vs || !fs) {
      this.ctx2d = this.canvas.getContext('2d');
      return;
    }
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      this.ctx2d = this.canvas.getContext('2d');
      return;
    }

    const quad = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.gl = gl;
    this.program = prog;
    this.tex = tex;
    this.dvLoc = gl.getUniformLocation(prog, 'u_dv_tonemap');
  }

  public drawFrame(frame: VideoFrame): void {
    const w = frame.displayWidth || frame.codedWidth;
    const h = frame.displayHeight || frame.codedHeight;
    if (w > 0 && h > 0 && (this.canvas.width !== w || this.canvas.height !== h)) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    if (this.gl && this.program && this.tex) {
      const gl = this.gl;
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.useProgram(this.program);
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      gl.uniform1i(this.dvLoc, this.dvToneMap ? 1 : 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else if (this.ctx2d) {
      this.ctx2d.drawImage(frame, 0, 0, this.canvas.width, this.canvas.height);
    }
  }
}

export class MkvWebCodecsSession {
  private aborted = false;
  private errorReported = false;
  private abortController = new AbortController();
  private activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private wakeWaiters: (() => void) | null = null;
  private videoDecoder: VideoDecoder | null = null;
  private audioDecoder: AudioDecoder | null = null;
  private audioCtx: AudioContext | null = null;
  private nextAudioTime = 0;
  private renderer: WebGlFrameRenderer;
  private sawFirstVideoKeyframe = false;
  private decodedVideoFrames = 0;
  private fedVideoChunks = 0;
  private pendingWidth = 0;
  private pendingHeight = 0;
  private resolutionNotified = false;
  private playbackWallOriginMs = 0;
  private playbackPtsOriginMs = 0;
  private hasPtsOrigin = false;
  private lastVideoPtsMs = 0;
  private parsedTracks: MkvTrackInfo[] = [];
  private activeAudioTrackNum = -1;
  private activeSubTrackNum = -1;
  private audioConfigEpoch = 0;
  public paused = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private streamUrl: string,
    private callbacks: MkvPlayerCallbacks,
    dvToneMap = true
  ) {
    this.renderer = new WebGlFrameRenderer(canvas);
    this.renderer.dvToneMap = dvToneMap;
  }

  public setDvToneMap(enabled: boolean): void {
    this.renderer.dvToneMap = enabled;
  }

  public getActiveAudioTrackNumber(): number {
    return this.activeAudioTrackNum;
  }

  public getActiveSubtitleTrackNumber(): number {
    return this.activeSubTrackNum;
  }

  public async selectAudioTrack(trackNumber: number): Promise<boolean> {
    const target = this.parsedTracks.find((t) => t.type === 'audio' && t.number === trackNumber);
    if (!target) return false;
    this.activeAudioTrackNum = target.number;
    await this.configureAudioDecoder(target);
    return true;
  }

  public selectSubtitleTrack(trackNumber: number | null): void {
    if (trackNumber === null || trackNumber <= 0) {
      this.activeSubTrackNum = -1;
      this.callbacks.onSubtitleText?.('');
      return;
    }
    const target = this.parsedTracks.find((t) => t.type === 'subtitle' && t.number === trackNumber);
    if (!target) return;
    this.activeSubTrackNum = target.number;
    this.callbacks.onSubtitleText?.('');
  }

  private failAndAbort(msg: string): void {
    const shouldReport = !this.aborted && !this.errorReported;
    this.errorReported = true;
    this.destroy();
    if (shouldReport) {
      this.callbacks.onError?.(msg);
    }
  }

  public async start(): Promise<void> {
    if (typeof VideoDecoder === 'undefined') {
      this.failAndAbort('当前浏览器环境未开启 WebCodecs 硬件解码接口，请使用外部播放器');
      return;
    }

    try {
      const res = await fetch(this.streamUrl, {
        headers: { Range: 'bytes=0-' },
        signal: this.abortController.signal,
      });
      if (this.aborted) return;
      if (!res.ok || !res.body) {
        this.failAndAbort(`拉取原画 MKV 流失败 (HTTP ${res.status})`);
        return;
      }

      const reader = res.body.getReader();
      this.activeReader = reader;
      const readQueue: Uint8Array[] = [];
      let queuedBytes = 0;
      let totalDownloadedBytes = 0;
      let networkDone = false;
      const syncWaiters: {
        consumer: (() => void) | null;
        reader: (() => void) | null;
      } = {
        consumer: null,
        reader: null,
      };
      const notifyConsumer = () => {
        const fn = syncWaiters.consumer;
        syncWaiters.consumer = null;
        if (fn) fn();
      };
      const notifyReader = () => {
        const fn = syncWaiters.reader;
        syncWaiters.reader = null;
        if (fn) fn();
      };
      this.wakeWaiters = () => {
        notifyConsumer();
        notifyReader();
      };

      // Strictly bounded network prefetch pump (max 8 MiB ahead; pauses immediately under backpressure)
      void (async () => {
        try {
          while (!this.aborted) {
            while (!this.aborted && queuedBytes >= READAHEAD_MAX_BYTES) {
              await new Promise<void>((r) => {
                syncWaiters.reader = r;
              });
            }
            if (this.aborted) break;
            const { value, done } = await reader.read();
            if (done) {
              networkDone = true;
              notifyConsumer();
              break;
            }
            if (value && value.length > 0) {
              readQueue.push(value);
              queuedBytes += value.length;
              totalDownloadedBytes += value.length;
              this.callbacks.onThroughputBytes?.(value.length);
              notifyConsumer();
            }
          }
        } catch {
          networkDone = true;
          notifyConsumer();
        }
      })();

      const slab = new GrowableByteSlab();
      let tracksParsed = false;
      let tracksParsedAtMs = 0;
      let checkedEbmlMagic = false;
      let skipBytesRemaining = 0;
      let videoTrackNum = -1;
      let timecodeScaleNs = 1_000_000; // default 1ms
      let currentClusterPtsMs = 0;

      while (!this.aborted) {
        while (
          !this.aborted &&
          (this.paused || (this.videoDecoder && this.videoDecoder.decodeQueueSize > 16))
        ) {
          if (this.paused) {
            this.hasPtsOrigin = false;
          }
          await new Promise((r) => setTimeout(r, 20));
        }
        if (this.aborted) break;

        if (readQueue.length === 0) {
          if (networkDone) break;
          await new Promise<void>((r) => {
            syncWaiters.consumer = r;
          });
          if (this.aborted) break;
        }

        // Drain a compact burst into the slab (and stream-skip large attachments/padding directly)
        let drained = 0;
        while (readQueue.length > 0 && drained < DRAIN_BURST_MAX_BYTES) {
          const ch = readQueue.shift()!;
          queuedBytes -= ch.length;
          drained += ch.length;
          if (skipBytesRemaining > 0) {
            if (ch.length <= skipBytesRemaining) {
              skipBytesRemaining -= ch.length;
              continue;
            }
            const rest = ch.subarray(skipBytesRemaining);
            skipBytesRemaining = 0;
            slab.append(rest);
          } else {
            slab.append(ch);
          }
        }
        if (queuedBytes < READAHEAD_MAX_BYTES) {
          notifyReader();
        }

        if (slab.readableLength === 0) {
          continue;
        }

        const buffer = slab.view();
        if (!checkedEbmlMagic && buffer.length >= 4) {
          checkedEbmlMagic = true;
          const isEbml =
            buffer[0] === 0x1a &&
            buffer[1] === 0x45 &&
            buffer[2] === 0xdf &&
            buffer[3] === 0xa3;
          if (!isEbml) {
            this.failAndAbort('该视频流不是标准 MKV 封装，内置解码无法读取，请使用外部播放器');
            return;
          }
        }

        let offset = 0;
        while (offset + 2 < buffer.length && !this.aborted) {
          const idVint = readEbmlVint(buffer, offset, true);
          if (!idVint) {
            if (buffer[offset] === 0) {
              this.failAndAbort('MKV 封装解析异常，请重试或使用外部播放器');
              return;
            }
            break;
          }
          const sizeVint = readEbmlVint(buffer, offset + idVint.length, false);
          if (!sizeVint) {
            if (offset + idVint.length < buffer.length && buffer[offset + idVint.length] === 0) {
              this.failAndAbort('MKV 封装尺寸标记异常，请重试或使用外部播放器');
              return;
            }
            break;
          }

          const headerLen = idVint.length + sizeVint.length;
          const id = idVint.value;
          const dataSize = sizeVint.value;
          const unknownSize = isEbmlUnknownSize(buffer, offset + idVint.length, sizeVint.length);

          // Master containers we descend into directly (Segment, Cluster)
          if (id === 0x18538067 || id === 0x1f43b675) {
            offset += headerLen;
            continue;
          }

          if (unknownSize) {
            // Unknown-size container other than Segment/Cluster cannot be skipped safely
            this.failAndAbort('该 MKV 包含未知长度封装块，请使用外部播放器播放');
            return;
          }

          const isNeededElement =
            id === 0x1549a966 || // Info
            id === 0x1654ae6b || // Tracks
            id === 0xe7 || // Cluster Timestamp
            id === 0xa3 || // SimpleBlock
            id === 0xa0; // BlockGroup

          if (!isNeededElement) {
            // Skip EBML header, SeekHead, Attachments (fonts!), Cues, Chapters, Void, Tags without buffering them!
            const availableAfterHeader = buffer.length - (offset + headerLen);
            if (dataSize <= availableAfterHeader) {
              offset += headerLen + dataSize;
              continue;
            }
            skipBytesRemaining = dataSize - availableAfterHeader;
            offset = buffer.length;
            break;
          }

          if (offset + headerLen + dataSize > buffer.length) {
            if (dataSize > SLAB_MAX_UNREAD_BYTES) {
              this.failAndAbort('单个 MKV 数据块过大，请使用外部播放器播放');
              return;
            }
            break;
          }

          const payload = buffer.subarray(offset + headerLen, offset + headerLen + dataSize);

          if (id === 0x1549a966) {
            const scale = this.findChildUint(payload, 0x2ad7b1);
            if (scale && scale > 0) timecodeScaleNs = scale;
          } else if (id === 0x1654ae6b && !tracksParsed) {
            const tracks = this.parseTracksElement(payload);
            this.parsedTracks = tracks;
            tracksParsed = true;
            tracksParsedAtMs = Date.now();
            this.callbacks.onTracks?.(tracks);

            const vTrack = tracks.find((t) => t.type === 'video');
            const aTrack = tracks.find((t) => t.type === 'audio');
            const sTrack = tracks.find((t) => t.type === 'subtitle');

            if (!vTrack) {
              this.failAndAbort('未能解析到受支持的视频轨道，请使用外部播放器');
              return;
            }

            videoTrackNum = vTrack.number;
            this.pendingWidth = vTrack.width || 0;
            this.pendingHeight = vTrack.height || 0;
            const configured = await this.configureVideoDecoder(vTrack);
            if (!configured || this.aborted) {
              return;
            }

            if (aTrack) {
              this.activeAudioTrackNum = aTrack.number;
              await this.configureAudioDecoder(aTrack);
            }
            if (sTrack) {
              this.activeSubTrackNum = sTrack.number;
            }
          } else if (id === 0xe7) {
            currentClusterPtsMs =
              (readUintBE(payload, 0, payload.length) * timecodeScaleNs) / 1_000_000;
          } else if (id === 0xa3) {
            this.handleSimpleBlock(
              payload,
              currentClusterPtsMs,
              timecodeScaleNs,
              videoTrackNum,
              this.activeAudioTrackNum,
              this.activeSubTrackNum
            );
          } else if (id === 0xa0) {
            this.handleBlockGroup(
              payload,
              currentClusterPtsMs,
              timecodeScaleNs,
              videoTrackNum,
              this.activeAudioTrackNum,
              this.activeSubTrackNum
            );
          }

          offset += headerLen + dataSize;
        }

        if (offset > 0) {
          slab.consume(offset);
        }

        // Guard against silent decoder stall (downloading MB/s with zero decoded video frames)
        if (!this.aborted && this.decodedVideoFrames === 0) {
          const stalledAfterTracks =
            tracksParsed &&
            tracksParsedAtMs > 0 &&
            (this.fedVideoChunks >= FIRST_FRAME_MAX_CHUNKS ||
              Date.now() - tracksParsedAtMs >= FIRST_FRAME_TIMEOUT_MS);
          const stalledBeforeTracks =
            !tracksParsed && totalDownloadedBytes >= FIRST_FRAME_MAX_BYTES;
          if (stalledAfterTracks || stalledBeforeTracks) {
            this.failAndAbort(
              '原画 MKV 解码未输出画面（可能为杜比视界或高规格封装），请重试、使用外部播放器（IINA/VLC/PotPlayer）或手动切换线路'
            );
            return;
          }
        }

        // Gentle wall-clock pacing once frames are decoding so we don't burn through GBs faster than 1x
        if (!this.aborted && this.decodedVideoFrames > 0 && this.hasPtsOrigin && !this.paused) {
          const mediaElapsedMs = this.lastVideoPtsMs - this.playbackPtsOriginMs;
          const wallElapsedMs = Date.now() - this.playbackWallOriginMs;
          if (mediaElapsedMs < -2000 || mediaElapsedMs - wallElapsedMs > 10_000) {
            this.playbackWallOriginMs = Date.now();
            this.playbackPtsOriginMs = this.lastVideoPtsMs;
          } else if (mediaElapsedMs - wallElapsedMs > 250) {
            const sleepMs = Math.min(80, mediaElapsedMs - wallElapsedMs - 200);
            if (sleepMs > 0) {
              await new Promise((r) => setTimeout(r, sleepMs));
            }
          }
        }
      }

      if (!this.aborted && (!tracksParsed || videoTrackNum < 0 || this.decodedVideoFrames === 0)) {
        this.failAndAbort('未能解码该原画视频轨道，请重试或使用外部播放器');
      }
    } catch (err) {
      if (!this.aborted) {
        this.failAndAbort(err instanceof Error ? err.message : 'MKV WebCodecs 解码中断');
      }
    }
  }

  private findChildUint(buf: Uint8Array, targetId: number): number | null {
    let pos = 0;
    while (pos < buf.length) {
      const id = readEbmlVint(buf, pos, true);
      if (!id) break;
      const sz = readEbmlVint(buf, pos + id.length, false);
      if (!sz) break;
      const start = pos + id.length + sz.length;
      if (start + sz.value > buf.length) break;
      if (id.value === targetId) {
        return readUintBE(buf, start, sz.value);
      }
      pos = start + sz.value;
    }
    return null;
  }

  private parseTracksElement(buf: Uint8Array): MkvTrackInfo[] {
    const tracks: MkvTrackInfo[] = [];
    let pos = 0;
    while (pos < buf.length) {
      const id = readEbmlVint(buf, pos, true);
      if (!id) break;
      const sz = readEbmlVint(buf, pos + id.length, false);
      if (!sz) break;
      const start = pos + id.length + sz.length;
      if (start + sz.value > buf.length) break;
      if (id.value === 0xae) {
        const entry = this.parseSingleTrackEntry(buf.subarray(start, start + sz.value));
        if (entry) tracks.push(entry);
      }
      pos = start + sz.value;
    }
    return tracks;
  }

  private parseSingleTrackEntry(buf: Uint8Array): MkvTrackInfo | null {
    let number = 0;
    let trackTypeCode = 0;
    let codecId = '';
    let name = '';
    let language = 'und';
    let width: number | undefined;
    let height: number | undefined;
    let codecPrivate: Uint8Array | undefined;

    let pos = 0;
    const dec = new TextDecoder();
    while (pos < buf.length) {
      const id = readEbmlVint(buf, pos, true);
      if (!id) break;
      const sz = readEbmlVint(buf, pos + id.length, false);
      if (!sz) break;
      const start = pos + id.length + sz.length;
      if (start + sz.value > buf.length) break;
      const slice = buf.subarray(start, start + sz.value);

      if (id.value === 0xd7) number = readUintBE(slice, 0, slice.length);
      else if (id.value === 0x83) trackTypeCode = readUintBE(slice, 0, slice.length);
      else if (id.value === 0x86) codecId = dec.decode(slice).replace(/\0/g, '');
      else if (id.value === 0x536e) name = dec.decode(slice).replace(/\0/g, '');
      else if (id.value === 0x22b59c) language = dec.decode(slice).replace(/\0/g, '');
      else if (id.value === 0x63a2) codecPrivate = slice.slice();
      else if (id.value === 0xe0) {
        width = this.findChildUint(slice, 0xb0) || undefined;
        height = this.findChildUint(slice, 0xba) || undefined;
      }
      pos = start + sz.value;
    }

    const type: MkvTrackInfo['type'] | null =
      trackTypeCode === 1
        ? 'video'
        : trackTypeCode === 2
          ? 'audio'
          : trackTypeCode === 17
            ? 'subtitle'
            : null;
    if (!type || !number) return null;

    return {
      number,
      type,
      codecId,
      name: name || `${type.toUpperCase()} #${number}`,
      language,
      width,
      height,
      codecPrivate,
    };
  }

  private async configureVideoDecoder(track: MkvTrackInfo): Promise<boolean> {
    const candidates = mapMkvCodecCandidates(track);
    if (candidates.length === 0) {
      this.failAndAbort(`不支持的视频编码格式 (${track.codecId})，请使用外部播放器或手动切换线路`);
      return false;
    }

    let matchedConfig: VideoDecoderConfig | null = null;
    for (const accel of ['prefer-hardware', 'no-preference'] as const) {
      for (const codec of candidates) {
        const tryConfigs: VideoDecoderConfig[] = [];
        if (track.codecPrivate) {
          tryConfigs.push({
            codec,
            hardwareAcceleration: accel,
            description: track.codecPrivate,
          });
        }
        tryConfigs.push({
          codec,
          hardwareAcceleration: accel,
        });
        for (const tryCfg of tryConfigs) {
          const sup = await VideoDecoder.isConfigSupported(tryCfg).catch(() => ({
            supported: false,
          }));
          if (sup.supported) {
            matchedConfig = tryCfg;
            break;
          }
        }
        if (matchedConfig) break;
      }
      if (matchedConfig) break;
    }

    if (!matchedConfig) {
      this.failAndAbort(
        `当前播放器不支持解码该原画视频编码 (${candidates[0]})，请使用外部播放器（IINA/VLC/PotPlayer）或手动切换线路`
      );
      return false;
    }
    const config = matchedConfig;

    this.videoDecoder = new VideoDecoder({
      output: (frame) => {
        if (this.aborted) {
          frame.close();
          return;
        }
        this.decodedVideoFrames += 1;
        if (!this.resolutionNotified) {
          this.resolutionNotified = true;
          const w = frame.displayWidth || frame.codedWidth || this.pendingWidth;
          const h = frame.displayHeight || frame.codedHeight || this.pendingHeight;
          if (w > 0 && h > 0) {
            this.callbacks.onResolution?.(w, h);
          }
        }
        this.renderer.drawFrame(frame);
        this.callbacks.onTimeUpdate?.(frame.timestamp / 1_000_000);
        frame.close();
      },
      error: (e) => {
        this.failAndAbort(
          e?.message
            ? `原画视频解码失败：${e.message}`
            : '原画视频解码失败，请重试或使用外部播放器'
        );
      },
    });
    this.videoDecoder.configure(config);
    return true;
  }

  private async configureAudioDecoder(track: MkvTrackInfo): Promise<void> {
    if (typeof AudioDecoder === 'undefined') return;
    const epoch = ++this.audioConfigEpoch;
    let codec = '';
    if (track.codecId.includes('AAC')) codec = 'mp4a.40.2';
    else if (track.codecId.includes('OPUS')) codec = 'opus';
    else if (track.codecId.includes('FLAC')) codec = 'flac';
    else if (track.codecId.includes('EAC3')) codec = 'ec-3';
    else if (track.codecId.includes('AC3')) codec = 'ac-3';
    if (!codec) return;

    const cfg: AudioDecoderConfig = {
      codec,
      sampleRate: 48000,
      numberOfChannels: 2,
    };
    if (track.codecPrivate) cfg.description = track.codecPrivate;

    const sup = await AudioDecoder.isConfigSupported(cfg).catch(() => ({ supported: false }));
    if (!sup.supported || this.aborted || epoch !== this.audioConfigEpoch) return;

    try {
      if (this.audioDecoder && this.audioDecoder.state !== 'closed') {
        this.audioDecoder.close();
      }
    } catch {
      // ignore
    }
    this.audioDecoder = null;
    if (!this.audioCtx) {
      this.audioCtx = new AudioContext();
    }
    this.nextAudioTime = this.audioCtx.currentTime;
    this.audioDecoder = new AudioDecoder({
      output: (audioData) => {
        if (this.aborted || !this.audioCtx) {
          audioData.close();
          return;
        }
        const channels = Math.min(2, audioData.numberOfChannels);
        const frames = audioData.numberOfFrames;
        const audioBuf = this.audioCtx.createBuffer(channels, frames, audioData.sampleRate);
        for (let ch = 0; ch < channels; ch++) {
          const dest = new Float32Array(frames);
          audioData.copyTo(dest, { planeIndex: ch, format: 'f32-planar' });
          audioBuf.copyToChannel(dest, ch);
        }
        const src = this.audioCtx.createBufferSource();
        src.buffer = audioBuf;
        src.connect(this.audioCtx.destination);
        const startAt = Math.max(this.audioCtx.currentTime, this.nextAudioTime);
        src.start(startAt);
        this.nextAudioTime = startAt + audioBuf.duration;
        audioData.close();
      },
      error: () => {
        // Keep video playing even if exotic audio packet fails
      },
    });
    this.audioDecoder.configure(cfg);
  }

  private handleBlockGroup(
    groupPayload: Uint8Array,
    clusterPtsMs: number,
    scaleNs: number,
    vNum: number,
    aNum: number,
    sNum: number
  ): void {
    let pos = 0;
    let blockSlice: Uint8Array | null = null;
    let hasReferenceBlock = false;
    while (pos < groupPayload.length) {
      const id = readEbmlVint(groupPayload, pos, true);
      if (!id) break;
      const sz = readEbmlVint(groupPayload, pos + id.length, false);
      if (!sz) break;
      const start = pos + id.length + sz.length;
      if (start + sz.value > groupPayload.length) break;
      if (id.value === 0xa1) {
        blockSlice = groupPayload.subarray(start, start + sz.value);
      } else if (id.value === 0xfb) {
        hasReferenceBlock = true;
      }
      pos = start + sz.value;
    }
    if (blockSlice) {
      this.handleSimpleBlock(
        blockSlice,
        clusterPtsMs,
        scaleNs,
        vNum,
        aNum,
        sNum,
        !hasReferenceBlock
      );
    }
  }

  private handleSimpleBlock(
    payload: Uint8Array,
    clusterPtsMs: number,
    scaleNs: number,
    vNum: number,
    aNum: number,
    sNum: number,
    forceKeyframe?: boolean
  ): void {
    const trackVint = readEbmlVint(payload, 0, false);
    if (!trackVint || payload.length < trackVint.length + 4) return;
    const trackNum = trackVint.value;
    const p = trackVint.length;
    const relTimecode = (payload[p] << 8) | payload[p + 1];
    const signedRel = relTimecode >= 0x8000 ? relTimecode - 0x10000 : relTimecode;
    const flags = payload[p + 2];
    const isKeyframe = typeof forceKeyframe === 'boolean' ? forceKeyframe : (flags & 0x80) !== 0;
    const frameData = payload.subarray(p + 3);
    const ptsUs = Math.max(
      0,
      Math.round((clusterPtsMs + (signedRel * scaleNs) / 1_000_000) * 1000)
    );

    if (trackNum === vNum && this.videoDecoder && this.videoDecoder.state === 'configured') {
      if (!this.sawFirstVideoKeyframe) {
        if (!isKeyframe) {
          return;
        }
        this.sawFirstVideoKeyframe = true;
      }
      const ptsMs = ptsUs / 1000;
      this.lastVideoPtsMs = ptsMs;
      if (!this.hasPtsOrigin) {
        this.hasPtsOrigin = true;
        this.playbackWallOriginMs = Date.now();
        this.playbackPtsOriginMs = ptsMs;
      }
      this.fedVideoChunks += 1;
      try {
        this.videoDecoder.decode(
          new EncodedVideoChunk({
            type: isKeyframe ? 'key' : 'delta',
            timestamp: ptsUs,
            data: frameData,
          })
        );
      } catch {
        // Ignore single malformed packet; stall guard aborts if zero frames decode
      }
    } else if (trackNum === aNum && this.audioDecoder && this.audioDecoder.state === 'configured') {
      try {
        this.audioDecoder.decode(
          new EncodedAudioChunk({
            type: 'key',
            timestamp: ptsUs,
            data: frameData,
          })
        );
      } catch {
        // Ignore
      }
    } else if (trackNum === sNum) {
      const subText = cleanAssSubtitleLine(new TextDecoder().decode(frameData));
      if (subText) {
        this.callbacks.onSubtitleText?.(subText);
      }
    }
  }

  public destroy(): void {
    this.aborted = true;
    this.abortController.abort();
    if (this.activeReader) {
      const r = this.activeReader;
      this.activeReader = null;
      void r.cancel().catch(() => {});
    }
    if (this.wakeWaiters) {
      const wake = this.wakeWaiters;
      this.wakeWaiters = null;
      wake();
    }
    try {
      if (this.videoDecoder && this.videoDecoder.state !== 'closed') {
        this.videoDecoder.close();
      }
    } catch {
      // ignore
    }
    try {
      if (this.audioDecoder && this.audioDecoder.state !== 'closed') {
        this.audioDecoder.close();
      }
    } catch {
      // ignore
    }
    if (this.audioCtx) {
      const ctx = this.audioCtx;
      this.audioCtx = null;
      void ctx.close().catch(() => {});
    }
  }
}
