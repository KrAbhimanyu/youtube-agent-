import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { addLog, ensureScenesHaveStableIds, getProjectDir, resolveSafeProjectFile } from './db.ts';
import type { ScriptScene, SeoMetadata } from './gemini.ts';
import {
  buildIntroOutroCardSvg,
  buildLowerThirdOverlaySvg,
  buildSceneSvg,
  renderSvgFileToPng,
} from './svgRenderer.ts';
import {
  buildAssSubtitlesFromTimeline,
  buildProjectTimeline,
  buildSrtSubtitlesFromTimeline,
  buildVttSubtitlesFromTimeline,
  DEFAULT_PRODUCTION_CONFIG,
  getIntraChunkTransitionOverlapSec,
  normalizeProductionConfig,
  resolveVisualStylePreset,
  type ColorGradePreset,
  type ProductionConfig,
  type ProjectTimeline,
  type TimelineSegmentPlan,
  type TransitionType,
  type VisualStyleId,
} from './timeline.ts';

const execFileAsync = promisify(execFile);

export class RenderCancelledError extends Error {
  constructor(message = 'Render cancelled by user.') {
    super(message);
    this.name = 'RenderCancelledError';
  }
}

export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', (err) => {
      stream.destroy();
      reject(err);
    });
  });
}

export function computeNarrationHash(narration: string, voiceName: string, voiceStyle: string): string {
  return crypto
    .createHash('sha256')
    .update(`${voiceName}\n${voiceStyle}\n${String(narration ?? '').trim()}`, 'utf8')
    .digest('hex')
    .slice(0, 16);
}

export function resolveSceneAssetFilename(
  scene: Pick<ScriptScene, 'sceneId' | 'sceneIndex'>,
  ext: 'png' | 'wav'
): string {
  const safeId =
    typeof scene.sceneId === 'string' && /^[a-zA-Z0-9_-]{3,80}$/.test(scene.sceneId)
      ? scene.sceneId
      : String(scene.sceneIndex ?? 0);
  return `scene_${safeId}.${ext}`;
}

export function resolveSceneAssetFile(
  projectId: string,
  scene: Pick<ScriptScene, 'sceneId' | 'sceneIndex'>,
  ext: 'png' | 'wav'
): { filename: string; filePath: string } {
  const stableName = resolveSceneAssetFilename(scene, ext);
  const stablePath = resolveSafeProjectFile(projectId, stableName);
  if (!fs.existsSync(stablePath) && typeof scene.sceneIndex === 'number') {
    const legacyName = `scene_${scene.sceneIndex}.${ext}`;
    const legacyPath = resolveSafeProjectFile(projectId, legacyName);
    if (fs.existsSync(legacyPath)) {
      fs.copyFileSync(legacyPath, stablePath);
    }
  }
  return { filename: stableName, filePath: stablePath };
}

export interface MediaProbeResult {
  durationSec: number;
  sizeBytes: number;
  bitrateBps: number;
  videoCodec: string;
  width: number;
  height: number;
  fps: number;
  pixelFormat: string;
  audioCodec: string;
  sampleRate: number;
  channels: number;
  videoDurationSec?: number;
  audioDurationSec?: number;
}

export async function probeMedia(filePath: string): Promise<MediaProbeResult> {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Media file not found: ${path.basename(filePath)}`);
  }

  const { stdout } = await execFileAsync('ffprobe', [
    '-v',
    'quiet',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    filePath,
  ]);

  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string; size?: string; bit_rate?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      pix_fmt?: string;
      sample_rate?: string;
      channels?: number;
      duration?: string;
    }>;
  };

  const videoStream = parsed.streams?.find((s) => s.codec_type === 'video');
  const audioStream = parsed.streams?.find((s) => s.codec_type === 'audio');

  let fps = 0;
  if (videoStream?.r_frame_rate) {
    const [num, den] = videoStream.r_frame_rate.split('/').map(Number);
    if (num && den) fps = Math.round((num / den) * 100) / 100;
  }

  return {
    durationSec: Number(parsed.format?.duration ?? 0),
    sizeBytes: Number(parsed.format?.size ?? fs.statSync(filePath).size),
    bitrateBps: Number(parsed.format?.bit_rate ?? 0),
    videoCodec: videoStream?.codec_name ?? '',
    width: Number(videoStream?.width ?? 0),
    height: Number(videoStream?.height ?? 0),
    fps,
    pixelFormat: videoStream?.pix_fmt ?? '',
    audioCodec: audioStream?.codec_name ?? '',
    sampleRate: Number(audioStream?.sample_rate ?? 0),
    channels: Number(audioStream?.channels ?? 0),
    videoDurationSec: videoStream?.duration ? Number(videoStream.duration) : undefined,
    audioDurationSec: audioStream?.duration ? Number(audioStream.duration) : undefined,
  };
}

export async function measureIntegratedLoudness(filePath: string): Promise<number | null> {
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      ['-nostats', '-i', filePath, '-filter_complex', 'ebur128', '-f', 'null', '-'],
      { maxBuffer: 16 * 1024 * 1024 }
    );
    const matches = [
      ...stderr.matchAll(/Integrated loudness:\s*\n?\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g),
    ];
    if (matches.length > 0) {
      return Number(matches[matches.length - 1][1]);
    }
    return null;
  } catch {
    return null;
  }
}

export async function measureAudioVolumeStats(
  filePath: string
): Promise<{ meanVolumeDb: number | null; maxVolumeDb: number | null }> {
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      ['-nostats', '-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'],
      { maxBuffer: 16 * 1024 * 1024 }
    );
    const meanMatch = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    const maxMatch = stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    return {
      meanVolumeDb: meanMatch ? Number(meanMatch[1]) : null,
      maxVolumeDb: maxMatch ? Number(maxMatch[1]) : null,
    };
  } catch {
    return { meanVolumeDb: null, maxVolumeDb: null };
  }
}

export async function detectBlackIntervals(
  filePath: string,
  minDurationSec = 0.6
): Promise<Array<{ start: number; end: number; duration: number }>> {
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      [
        '-nostats',
        '-i',
        filePath,
        '-vf',
        `blackdetect=d=${minDurationSec}:pix_th=0.08`,
        '-an',
        '-f',
        'null',
        '-',
      ],
      { maxBuffer: 16 * 1024 * 1024 }
    );
    const intervals: Array<{ start: number; end: number; duration: number }> = [];
    const regex = /black_start:(\d+(?:\.\d+)?)\s+black_end:(\d+(?:\.\d+)?)\s+black_duration:(\d+(?:\.\d+)?)/g;
    for (const m of stderr.matchAll(regex)) {
      intervals.push({
        start: Number(m[1]),
        end: Number(m[2]),
        duration: Number(m[3]),
      });
    }
    return intervals;
  } catch {
    return [];
  }
}

export async function detectFrozenIntervals(
  filePath: string,
  minDurationSec = 2.8
): Promise<Array<{ start: number; end: number; duration: number }>> {
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      [
        '-nostats',
        '-i',
        filePath,
        '-vf',
        `freezedetect=n=0.0002:d=${minDurationSec}`,
        '-an',
        '-f',
        'null',
        '-',
      ],
      { maxBuffer: 16 * 1024 * 1024 }
    );
    const intervals: Array<{ start: number; end: number; duration: number }> = [];
    const lines = stderr.split(/\r?\n/);
    let curStart: number | null = null;
    for (const line of lines) {
      const sMatch = line.match(/freeze_start:\s*(\d+(?:\.\d+)?)/);
      if (sMatch) {
        curStart = Number(sMatch[1]);
        continue;
      }
      const dMatch = line.match(/freeze_duration:\s*(\d+(?:\.\d+)?)/);
      if (dMatch && curStart !== null) {
        const dur = Number(dMatch[1]);
        intervals.push({ start: curStart, end: curStart + dur, duration: dur });
        curStart = null;
      }
    }
    if (curStart !== null) {
      // Ongoing freeze to end of file
      const probe = await probeMedia(filePath);
      const dur = Math.max(0, probe.durationSec - curStart);
      if (dur >= minDurationSec) {
        intervals.push({ start: curStart, end: probe.durationSec, duration: dur });
      }
    }
    return intervals;
  } catch {
    return [];
  }
}

export async function detectSilenceIntervals(
  filePath: string,
  minDurationSec = 2.0,
  noiseDb = -45
): Promise<Array<{ start: number; end: number; duration: number }>> {
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      [
        '-nostats',
        '-i',
        filePath,
        '-vn',
        '-af',
        `silencedetect=n=${noiseDb}dB:d=${minDurationSec}`,
        '-f',
        'null',
        '-',
      ],
      { maxBuffer: 16 * 1024 * 1024 }
    );
    const intervals: Array<{ start: number; end: number; duration: number }> = [];
    const lines = stderr.split(/\r?\n/);
    let curStart: number | null = null;
    for (const line of lines) {
      const sMatch = line.match(/silence_start:\s*(-?\d+(?:\.\d+)?)/);
      if (sMatch) {
        curStart = Math.max(0, Number(sMatch[1]));
        continue;
      }
      const dMatch = line.match(/silence_end:\s*(\d+(?:\.\d+)?)\s*\|\s*silence_duration:\s*(\d+(?:\.\d+)?)/);
      if (dMatch) {
        const end = Number(dMatch[1]);
        const dur = Number(dMatch[2]);
        const start = curStart !== null ? curStart : Math.max(0, end - dur);
        intervals.push({ start, end, duration: dur });
        curStart = null;
      }
    }
    if (curStart !== null) {
      const probe = await probeMedia(filePath);
      const dur = Math.max(0, probe.durationSec - curStart);
      if (dur >= minDurationSec) {
        intervals.push({ start: curStart, end: probe.durationSec, duration: dur });
      }
    }
    return intervals;
  } catch {
    return [];
  }
}

export interface AudioValidationResult {
  valid: boolean;
  durationSec: number;
  sampleRate: number;
  meanVolumeDb: number | null;
  maxVolumeDb: number | null;
  reason?: string;
}

export async function validateWavAudio(filePath: string): Promise<AudioValidationResult> {
  if (!fs.existsSync(filePath)) {
    return {
      valid: false,
      durationSec: 0,
      sampleRate: 0,
      meanVolumeDb: null,
      maxVolumeDb: null,
      reason: 'Audio file does not exist.',
    };
  }
  const stat = fs.statSync(filePath);
  if (stat.size < 1000) {
    return {
      valid: false,
      durationSec: 0,
      sampleRate: 0,
      meanVolumeDb: null,
      maxVolumeDb: null,
      reason: 'Audio file is too small or empty.',
    };
  }

  const probe = await probeMedia(filePath);
  if (!probe.audioCodec || probe.durationSec < 0.5 || probe.sampleRate < 8000) {
    return {
      valid: false,
      durationSec: probe.durationSec,
      sampleRate: probe.sampleRate,
      meanVolumeDb: null,
      maxVolumeDb: null,
      reason: `Invalid audio stream (${probe.audioCodec || 'none'}, ${probe.durationSec.toFixed(2)}s @ ${probe.sampleRate}Hz).`,
    };
  }

  const stats = await measureAudioVolumeStats(filePath);
  if (stats.maxVolumeDb === null) {
    return {
      valid: false,
      durationSec: probe.durationSec,
      sampleRate: probe.sampleRate,
      meanVolumeDb: null,
      maxVolumeDb: null,
      reason: 'FFmpeg failed to analyze audio volume.',
    };
  }

  if (stats.maxVolumeDb < -55) {
    return {
      valid: false,
      durationSec: probe.durationSec,
      sampleRate: probe.sampleRate,
      meanVolumeDb: stats.meanVolumeDb,
      maxVolumeDb: stats.maxVolumeDb,
      reason: `Audio track is silent or corrupted (peak ${stats.maxVolumeDb} dB).`,
    };
  }

  return {
    valid: true,
    durationSec: probe.durationSec,
    sampleRate: probe.sampleRate,
    meanVolumeDb: stats.meanVolumeDb,
    maxVolumeDb: stats.maxVolumeDb,
  };
}

export async function validateUploadedAudioAsset(
  buf: Buffer,
  declaredExt: 'mp3' | 'wav'
): Promise<{ durationSec: number; normalizedPathBuf: Buffer }> {
  const idToken = crypto.randomBytes(6).toString('hex');
  const tmpIn = path.join(os.tmpdir(), `yt_audio_${idToken}.${declaredExt}`);
  const tmpOut = path.join(os.tmpdir(), `yt_audio_${idToken}_norm.wav`);
  fs.writeFileSync(tmpIn, buf);

  try {
    const probe = await probeMedia(tmpIn);
    if (!probe.audioCodec || probe.durationSec < 2 || probe.sampleRate < 8000) {
      throw new Error('Uploaded audio track is empty, corrupted, or under 2 seconds.');
    }
    const ok = await verifyVideoDecodeIntegrity(tmpIn);
    if (!ok) {
      throw new Error('Uploaded audio failed FFmpeg decode verification.');
    }
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      tmpIn,
      '-ar',
      '48000',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      tmpOut,
    ]);
    return {
      durationSec: probe.durationSec,
      normalizedPathBuf: fs.readFileSync(tmpOut),
    };
  } finally {
    fs.rmSync(tmpIn, { force: true });
    fs.rmSync(tmpOut, { force: true });
  }
}

export async function validateUploadedImageAsset(
  buf: Buffer,
  kind: 'thumbnail' | 'scene',
  declaredMime: 'image/png' | 'image/jpeg'
): Promise<{ width: number; height: number; ext: 'png' | 'jpg'; normalizedBuffer: Buffer }> {
  const isPng =
    buf.byteLength >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a;
  const isJpg =
    buf.byteLength >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;

  if (!isPng && !isJpg) {
    throw new Error('Unsupported or spoofed image file signature. Upload a valid PNG or JPEG image.');
  }
  if (declaredMime === 'image/png' && !isPng) {
    throw new Error('Uploaded file signature does not match a valid PNG image.');
  }
  if (declaredMime === 'image/jpeg' && !isJpg) {
    throw new Error('Uploaded file signature does not match a valid JPEG image.');
  }

  const inputExt: 'png' | 'jpg' = isJpg ? 'jpg' : 'png';
  const idToken = crypto.randomBytes(6).toString('hex');
  const tmpFile = path.join(os.tmpdir(), `yt_upload_${idToken}.${inputExt}`);
  const normPngFile = path.join(os.tmpdir(), `yt_upload_${idToken}_norm.png`);
  fs.writeFileSync(tmpFile, buf);

  try {
    const probe = await probeMedia(tmpFile);
    if (probe.width <= 0 || probe.height <= 0) {
      throw new Error('Unable to read image dimensions. File may be corrupted.');
    }

    const decodeOk = await verifyVideoDecodeIntegrity(tmpFile);
    if (!decodeOk) {
      throw new Error('Image file failed FFmpeg decode verification and appears corrupted.');
    }

    if (kind === 'thumbnail' && (probe.width < 1280 || probe.height < 720)) {
      throw new Error(
        `Thumbnail dimensions (${probe.width}x${probe.height}) are too small. YouTube requires at least 1280x720.`
      );
    }
    if (kind === 'scene' && (probe.width < 640 || probe.height < 360)) {
      throw new Error(
        `Scene image dimensions (${probe.width}x${probe.height}) are too small. Minimum is 640x360.`
      );
    }

    if (kind === 'scene') {
      await execFileAsync('ffmpeg', [
        '-y',
        '-i',
        tmpFile,
        '-vf',
        "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease",
        '-frames:v',
        '1',
        '-c:v',
        'png',
        normPngFile,
      ]);
      const normProbe = await probeMedia(normPngFile);
      const normalizedBuffer = fs.readFileSync(normPngFile);
      if (
        normalizedBuffer.byteLength < 8 ||
        normalizedBuffer[0] !== 0x89 ||
        normalizedBuffer[1] !== 0x50 ||
        normalizedBuffer[2] !== 0x4e ||
        normalizedBuffer[3] !== 0x47 ||
        normProbe.width <= 0 ||
        normProbe.height <= 0
      ) {
        throw new Error('Failed to normalize scene visual into a valid PNG.');
      }
      return {
        width: normProbe.width,
        height: normProbe.height,
        ext: 'png',
        normalizedBuffer,
      };
    }

    return { width: probe.width, height: probe.height, ext: inputExt, normalizedBuffer: buf };
  } finally {
    fs.rmSync(tmpFile, { force: true });
    fs.rmSync(normPngFile, { force: true });
  }
}

async function verifyVideoDecodeIntegrity(filePath: string): Promise<boolean> {
  try {
    const { stderr } = await execFileAsync(
      'ffmpeg',
      ['-v', 'error', '-i', filePath, '-f', 'null', '-'],
      { maxBuffer: 16 * 1024 * 1024 }
    );
    return stderr.trim().length === 0;
  } catch {
    return false;
  }
}

function formatAssTime(seconds: number): string {
  const totalCs = Math.max(0, Math.round(seconds * 100));
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${h}:${pad(m)}:${pad(s)}.${pad(cs)}`;
}

export function buildAssSubtitles(
  entries: Array<{ startSec: number; endSec: number; text: string }>
): { content: string; cueCount: number } {
  const header = `[Script Info]
Title: AI YouTube Agent Captions
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Noto Sans,44,&H00FFFFFF,&H000000FF,&H00000000,&HB0090D16,-1,0,0,0,100,100,0,0,3,18,0,2,140,140,74,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const dialogueLines: string[] = [];
  for (const entry of entries) {
    const words = entry.text.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;

    const chunkSize = 9;
    const chunks: string[] = [];
    for (let i = 0; i < words.length; i += chunkSize) {
      chunks.push(words.slice(i, i + chunkSize).join(' '));
    }

    const dur = Math.max(0.5, entry.endSec - entry.startSec);
    const perChunk = dur / chunks.length;

    chunks.forEach((chunkText, idx) => {
      const cStart = entry.startSec + idx * perChunk;
      const cEnd = idx === chunks.length - 1 ? entry.endSec : entry.startSec + (idx + 1) * perChunk;
      const clean = chunkText.replace(/[{}]/g, '').replace(/\r?\n/g, ' ');
      dialogueLines.push(
        `Dialogue: 0,${formatAssTime(cStart)},${formatAssTime(cEnd)},Default,,0,0,0,,${clean}`
      );
    });
  }

  return {
    content: header + dialogueLines.join('\n') + '\n',
    cueCount: dialogueLines.length,
  };
}

export function writeSubtitleExports(
  projectId: string,
  timeline: ProjectTimeline,
  config: ProductionConfig
): { assPath: string; srtPath: string; vttPath: string; cueCount: number } {
  const assText = buildAssSubtitlesFromTimeline(timeline, config.captionConfig);
  const srtText = buildSrtSubtitlesFromTimeline(timeline);
  const vttText = buildVttSubtitlesFromTimeline(timeline);

  const assPath = resolveSafeProjectFile(projectId, 'subtitles.ass');
  const srtPath = resolveSafeProjectFile(projectId, 'subtitles.srt');
  const vttPath = resolveSafeProjectFile(projectId, 'subtitles.vtt');

  fs.writeFileSync(assPath, assText, 'utf-8');
  fs.writeFileSync(srtPath, srtText, 'utf-8');
  fs.writeFileSync(vttPath, vttText, 'utf-8');

  return { assPath, srtPath, vttPath, cueCount: timeline.captions.length };
}

export function computeScenePausePadSec(narration: string, config: ProductionConfig): number {
  const sentencePauseMs = Math.min(800, Math.max(0, Number(config.audioMixConfig.sentencePauseMs ?? 180)));
  const paragraphPauseMs = Math.min(1200, Math.max(0, Number(config.audioMixConfig.paragraphPauseMs ?? 360)));
  const clean = String(narration || '').trim();
  const sentenceEnds = (clean.match(/[.!?]+(?:\s|$)/g) || []).length;
  const paragraphs = clean.split(/\n\s*\n/).filter((p) => p.trim().length > 0).length;
  const extraSentences = Math.max(0, sentenceEnds - 1);
  const extraParagraphs = Math.max(0, paragraphs - 1);
  // Ensure >= 0.40s tail room so 0.35s intra-chunk transitions never clip narration
  const baseTailSec = Math.max(0.4, sentencePauseMs / 1000 + 0.16);
  const rhythmPadSec =
    baseTailSec +
    Math.min(0.8, extraSentences * (sentencePauseMs / 1000) * 0.45) +
    Math.min(1.0, extraParagraphs * (paragraphPauseMs / 1000) * 0.65);
  return Number(Math.min(2.2, Math.max(0.4, rhythmPadSec)).toFixed(3));
}

function getZoompanExpr(
  motion: ScriptScene['cameraMotion'],
  frames: number,
  shotType?: ScriptScene['shotType']
): string {
  const maxZoom =
    shotType === 'close_up' || shotType === 'detail'
      ? 1.15
      : shotType === 'wide' || shotType === 'aerial'
        ? 1.05
        : shotType === 'isometric' || shotType === 'diagram'
          ? 1.04
          : 1.10;
  const panZoom = shotType === 'wide' || shotType === 'diagram' ? '1.05' : '1.08';
  const step = ((maxZoom - 1.0) / Math.max(45, frames)).toFixed(6);

  switch (motion) {
    case 'zoom_out':
      return `zoompan=z='if(lte(on,1),${maxZoom.toFixed(2)},max(1.0,zoom-${step}))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30`;
    case 'pan_left':
      return `zoompan=z='${panZoom}':x='max(0,(iw-iw/zoom)*(1-on/${frames}))':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30`;
    case 'pan_right':
      return `zoompan=z='${panZoom}':x='min(iw-iw/zoom,(iw-iw/zoom)*(on/${frames}))':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30`;
    case 'zoom_in':
    default:
      return `zoompan=z='min(zoom+${step},${maxZoom.toFixed(2)})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30`;
  }
}

export function getColorGradeFilter(
  grade: ColorGradePreset,
  visualStyle: VisualStyleId
): string | null {
  const effective: ColorGradePreset =
    grade === 'auto' ? resolveVisualStylePreset(visualStyle).defaultColorGrade : grade;

  switch (effective) {
    case 'cinematic_warm':
      return 'eq=contrast=1.05:saturation=1.08,colorbalance=rs=0.04:gs=0.01:bs=-0.04:rh=0.03:bh=-0.03';
    case 'cool_documentary':
      return 'eq=contrast=1.04:saturation=0.97,colorbalance=rs=-0.03:bs=0.05';
    case 'high_contrast':
      return 'eq=contrast=1.09:saturation=1.10';
    case 'archival_sepia':
      return 'eq=contrast=1.04:saturation=0.72,colorbalance=rs=0.08:gs=0.04:bs=-0.09';
    case 'none':
    default:
      return null;
  }
}

export function formatTimestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export async function renderIntroOrOutroSegment(params: {
  projectId: string;
  mode: 'intro' | 'outro';
  title: string;
  subtitle: string;
  channelTitle?: string;
  durationSec: number;
  config: ProductionConfig;
  forceRender?: boolean;
}): Promise<{ filename: string; skipped: boolean; durationSec: number }> {
  const projectDir = getProjectDir(params.projectId);
  const pngName = `card_${params.mode}.png`;
  const mp4Name = `seg_card_${params.mode}.mp4`;
  const metaName = `card_${params.mode}.meta.json`;
  const pngPath = resolveSafeProjectFile(params.projectId, pngName);
  const mp4Path = resolveSafeProjectFile(params.projectId, mp4Name);
  const metaPath = resolveSafeProjectFile(params.projectId, metaName);

  const frames = Math.max(36, Math.round(params.durationSec * 30));
  const quantizedDur = Number((frames / 30).toFixed(3));
  const cacheHash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        mode: params.mode,
        title: params.title,
        subtitle: params.subtitle,
        channelTitle: params.channelTitle || '',
        durationSec: quantizedDur,
        visualStyle: params.config.visualStyle,
        colorGrade: params.config.colorGrade,
      })
    )
    .digest('hex')
    .slice(0, 16);

  if (!params.forceRender && fs.existsSync(mp4Path) && fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as { hash?: string };
      if (meta.hash === cacheHash) {
        const probe = await probeMedia(mp4Path);
        if (probe.durationSec > 0.8 && probe.videoCodec === 'h264' && probe.audioCodec === 'aac') {
          return { filename: mp4Name, skipped: true, durationSec: probe.durationSec };
        }
      }
    } catch {
      // Fall through to fresh render
    }
  }

  const svg = buildIntroOutroCardSvg({
    mode: params.mode,
    title: params.title,
    subtitle: params.subtitle,
    channelTitle: params.channelTitle,
    visualStyle: params.config.visualStyle,
  });
  renderSvgFileToPng(svg, pngPath, 1920);

  const fadeOutSt = Math.max(0.2, Number((quantizedDur - 0.35).toFixed(2)));
  const zoompan = getZoompanExpr(params.mode === 'intro' ? 'zoom_in' : 'zoom_out', frames);

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-i',
      pngName,
      '-f',
      'lavfi',
      '-i',
      `aevalsrc=0.0004*sin(2*PI*220*t)*exp(-2*t):s=48000:d=${quantizedDur}`,
      '-filter_complex',
      `[0:v]scale=1920:1080,${zoompan},fade=t=in:st=0:d=0.35,fade=t=out:st=${fadeOutSt}:d=0.35,format=yuv420p[v];[1:a]aresample=48000,pan=stereo|c0=c0|c1=c0,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=0:${quantizedDur}[a]`,
      '-map',
      '[v]',
      '-map',
      '[a]',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '30',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-t',
      String(quantizedDur),
      mp4Name,
    ],
    { cwd: projectDir }
  );

  fs.writeFileSync(
    metaPath,
    JSON.stringify({ hash: cacheHash, durationSec: quantizedDur, updatedAt: new Date().toISOString() }),
    'utf-8'
  );

  return { filename: mp4Name, skipped: false, durationSec: quantizedDur };
}

export async function renderSingleSceneSegment(params: {
  projectId: string;
  videoTitle: string;
  totalScenes: number;
  scene: ScriptScene;
  segmentPlan: TimelineSegmentPlan;
  config: ProductionConfig;
}): Promise<{
  segmentFilename: string;
  audioFilename: string;
  imageFilename: string;
  durationSec: number;
}> {
  const { projectId, videoTitle, totalScenes, scene, segmentPlan, config } = params;
  const projectDir = getProjectDir(projectId);
  const sceneId = scene.sceneId || `sc_${scene.sceneIndex}`;

  const { filename: audioFilename, filePath: audioFile } = resolveSceneAssetFile(projectId, scene, 'wav');
  const { filename: imageFilename, filePath: imageFile } = resolveSceneAssetFile(projectId, scene, 'png');
  const segmentFilename = `seg_${sceneId}.mp4`;
  const segmentFile = resolveSafeProjectFile(projectId, segmentFilename);

  const audioValidation = await validateWavAudio(audioFile);
  if (!audioValidation.valid) {
    throw new Error(
      `Invalid voiceover audio for scene ${scene.sceneIndex + 1}: ${audioValidation.reason || 'Generate voiceovers first.'}`
    );
  }

  if (!fs.existsSync(imageFile)) {
    const svg = buildSceneSvg(
      {
        ...scene,
        visualStyle: config.visualStyle,
      },
      videoTitle,
      totalScenes
    );
    renderSvgFileToPng(svg, imageFile, 1920);
  }

  const audioDur = Math.max(1.5, audioValidation.durationSec);
  const pausePad = computeScenePausePadSec(scene.narration || '', config);
  const frames = Math.max(45, Math.round((audioDur + pausePad) * 30));
  const sceneDur = Number((frames / 30).toFixed(3));
  const actualPad = Math.max(0.15, Number((sceneDur - audioDur).toFixed(3)));
  const transition = segmentPlan.transitionType || 'crossfade';
  const audioFadeOutStart = Math.max(0.2, Number((sceneDur - 0.05).toFixed(2)));

  const preset = resolveVisualStylePreset(config.visualStyle);
  const zoompan = getZoompanExpr(scene.cameraMotion, frames, scene.shotType);
  const gradeFilter = getColorGradeFilter(config.colorGrade, config.visualStyle);
  const grainFilter =
    config.filmGrain && config.grainIntensity > 0
      ? `noise=alls=${Math.min(8, Math.round(config.grainIntensity))}:allf=t`
      : null;

  const visualChainParts = [
    'scale=1920:1080:force_original_aspect_ratio=increase',
    'crop=1920:1080',
    zoompan,
  ];
  if (gradeFilter) visualChainParts.push(gradeFilter);
  if (grainFilter) visualChainParts.push(grainFilter);
  if (segmentPlan.overlayEffect === 'vignette') {
    visualChainParts.push('vignette=angle=PI/5');
  } else if (segmentPlan.overlayEffect === 'film_grain' && !grainFilter) {
    visualChainParts.push('noise=alls=4:allf=t');
  }
  if (preset.letterbox) {
    visualChainParts.push('drawbox=0:0:iw:54:black:t=fill', 'drawbox=0:ih-54:iw:54:black:t=fill');
  }

  let lowerThirdPngName: string | null = null;
  if (segmentPlan.lowerThirdWindow) {
    lowerThirdPngName = `lt_${sceneId}.png`;
    const ltPath = resolveSafeProjectFile(projectId, lowerThirdPngName);
    const ltSvg = buildLowerThirdOverlaySvg({
      title: segmentPlan.lowerThirdWindow.title,
      subtitle: segmentPlan.lowerThirdWindow.subtitle,
      visualStyle: config.visualStyle,
    });
    renderSvgFileToPng(ltSvg, ltPath, 1920);
  }

  const inputs = ['-y', '-i', imageFilename, '-i', audioFilename];
  if (lowerThirdPngName) {
    inputs.push('-i', lowerThirdPngName);
  }

  const ltRelStart = segmentPlan.lowerThirdWindow
    ? Math.max(0.2, Number((segmentPlan.lowerThirdWindow.startSec - segmentPlan.startSec).toFixed(2)))
    : 0.35;
  const ltRelEnd = segmentPlan.lowerThirdWindow
    ? Math.min(
        Number((sceneDur - 0.15).toFixed(2)),
        Math.max(ltRelStart + 0.6, Number((segmentPlan.lowerThirdWindow.endSec - segmentPlan.startSec).toFixed(2)))
      )
    : Math.max(ltRelStart + 0.8, Number((sceneDur - 0.35).toFixed(2)));

  let filterComplex = `[0:v]${visualChainParts.join(',')}[basev];`;
  if (lowerThirdPngName) {
    filterComplex += `[2:v]format=rgba[lt];[basev][lt]overlay=0:0:enable='between(t,${ltRelStart},${ltRelEnd})',format=yuv420p[v];`;
  } else {
    filterComplex += `[basev]format=yuv420p[v];`;
  }

  if (config.audioMixConfig.transitionSfxEnabled && transition !== 'cut' && scene.sceneIndex > 0) {
    const sfxGain = Math.min(0.25, Math.max(0.02, config.audioMixConfig.transitionSfxGain || 0.08));
    filterComplex +=
      `[1:a]aresample=48000,pan=stereo|c0=c0|c1=c0,apad=pad_dur=${actualPad.toFixed(3)},atrim=0:${sceneDur},afade=t=in:st=0:d=0.02,afade=t=out:st=${audioFadeOutStart}:d=0.04,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[narr];` +
      `aevalsrc=${(sfxGain * 0.18).toFixed(4)}*sin(2*PI*(320-140*t)*t)*exp(-7*t):s=48000:d=0.35,pan=stereo|c0=c0|c1=c0,apad=pad_dur=${sceneDur},atrim=0:${sceneDur},aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[sfx];` +
      `[narr][sfx]amix=inputs=2:duration=first:weights=1 0.5[a]`;
  } else {
    filterComplex += `[1:a]aresample=48000,pan=stereo|c0=c0|c1=c0,apad=pad_dur=${actualPad.toFixed(3)},atrim=0:${sceneDur},afade=t=in:st=0:d=0.02,afade=t=out:st=${audioFadeOutStart}:d=0.04,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[a]`;
  }

  await execFileAsync(
    'ffmpeg',
    [
      ...inputs,
      '-filter_complex',
      filterComplex,
      '-map',
      '[v]',
      '-map',
      '[a]',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '30',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-t',
      String(sceneDur),
      segmentFilename,
    ],
    { cwd: projectDir, maxBuffer: 16 * 1024 * 1024 }
  );

  if (!fs.existsSync(segmentFile)) {
    throw new Error(`Failed to render segment for scene ${scene.sceneIndex + 1}`);
  }

  return {
    segmentFilename,
    audioFilename,
    imageFilename,
    durationSec: sceneDur,
  };
}

function mapTransitionToXfade(t: TransitionType): string {
  switch (t) {
    case 'dip_black':
      return 'fadeblack';
    case 'wipe_left':
      return 'wipeleft';
    case 'slide_up':
      return 'slideup';
    case 'crossfade':
    default:
      return 'fade';
  }
}

async function renderSceneChunkWithTransitions(params: {
  projectId: string;
  chunkIdx: number;
  segmentFilenames: string[];
  segmentPlans?: TimelineSegmentPlan[];
  totalScenesCount: number;
  chunkSize: number;
  shouldCancel?: () => boolean;
}): Promise<string> {
  const { projectId, chunkIdx, segmentFilenames, segmentPlans, totalScenesCount, chunkSize, shouldCancel } = params;
  if (shouldCancel?.()) {
    throw new RenderCancelledError();
  }
  const projectDir = getProjectDir(projectId);
  const chunkOut = `chunk_${chunkIdx}.mp4`;
  const chunkPath = resolveSafeProjectFile(projectId, chunkOut);
  const chunkTmp = `chunk_${chunkIdx}.tmp.${process.pid}.mp4`;
  const chunkTmpPath = resolveSafeProjectFile(projectId, chunkTmp);

  if (segmentFilenames.length === 1) {
    fs.copyFileSync(resolveSafeProjectFile(projectId, segmentFilenames[0]), chunkTmpPath);
    fs.renameSync(chunkTmpPath, chunkPath);
    return chunkOut;
  }

  const probes = await Promise.all(
    segmentFilenames.map((name) => probeMedia(resolveSafeProjectFile(projectId, name)))
  );
  const hasTransitions = segmentFilenames.some((_, idx) => {
    if (idx >= segmentFilenames.length - 1) return false;
    const plan = segmentPlans?.[idx];
    const tType = plan?.transitionType || 'crossfade';
    return tType !== 'cut';
  });

  if (!hasTransitions) {
    const chunkTxt = `concat_chunk_${chunkIdx}.txt`;
    fs.writeFileSync(
      resolveSafeProjectFile(projectId, chunkTxt),
      segmentFilenames.map((n) => `file '${n}'`).join('\n') + '\n',
      'utf-8'
    );
    await execFileAsync(
      'ffmpeg',
      ['-y', '-f', 'concat', '-safe', '0', '-i', chunkTxt, '-c', 'copy', chunkTmp],
      { cwd: projectDir, maxBuffer: 16 * 1024 * 1024 }
    );
    fs.renameSync(chunkTmpPath, chunkPath);
    fs.rmSync(resolveSafeProjectFile(projectId, chunkTxt), { force: true });
    return chunkOut;
  }

  if (shouldCancel?.()) {
    throw new RenderCancelledError();
  }

  const inputArgs: string[] = ['-y'];
  const prepFilters: string[] = [];
  for (let j = 0; j < segmentFilenames.length; j++) {
    inputArgs.push('-i', segmentFilenames[j]);
    prepFilters.push(
      `[${j}:v]fps=30,setpts=PTS-STARTPTS,format=yuv420p[v${j}];` +
        `[${j}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${j}]`
    );
  }

  let accumDur = Math.max(1.0, probes[0].durationSec);
  let vPrev = 'v0';
  let aPrev = 'a0';
  const chainFilters: string[] = [];

  for (let j = 1; j < segmentFilenames.length; j++) {
    const planPrev = segmentPlans?.[j - 1];
    const tType: TransitionType = planPrev?.transitionType || 'crossfade';
    const rawDur = Math.max(1.0, probes[j].durationSec);
    const desiredOverlap = planPrev
      ? getIntraChunkTransitionOverlapSec(
          planPrev.sceneIndex,
          totalScenesCount,
          chunkSize,
          accumDur,
          tType,
          planPrev.transitionDurationSec
        )
      : tType === 'cut'
        ? 0
        : 0.35;
    const tDur =
      desiredOverlap > 0
        ? Number(Math.min(desiredOverlap, Math.max(0.05, accumDur - 0.3), Math.max(0.05, rawDur - 0.3)).toFixed(3))
        : 0.034; // 1-frame cut inside mixed xfade chunk
    const offset = Number(Math.max(0.05, accumDur - tDur).toFixed(3));
    const vOut = j === segmentFilenames.length - 1 ? 'vout' : `vx${j}`;
    const aOut = j === segmentFilenames.length - 1 ? 'aout' : `ax${j}`;
    const xfadeName = tType === 'cut' ? 'fade' : mapTransitionToXfade(tType);
    const aCurve = tType === 'cut' ? 'c1=nofade:c2=nofade' : 'c1=tri:c2=tri';

    chainFilters.push(
      `[${vPrev}][v${j}]xfade=transition=${xfadeName}:duration=${tDur.toFixed(3)}:offset=${offset.toFixed(3)}[${vOut}];` +
        `[${aPrev}][a${j}]acrossfade=d=${tDur.toFixed(3)}:${aCurve}[${aOut}]`
    );
    accumDur = accumDur + rawDur - tDur;
    vPrev = vOut;
    aPrev = aOut;
  }

  const filterComplex = `${prepFilters.join(';')};${chainFilters.join(';')}`;
  await execFileAsync(
    'ffmpeg',
    [
      ...inputArgs,
      '-filter_complex',
      filterComplex,
      '-map',
      '[vout]',
      '-map',
      '[aout]',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '30',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-f',
      'mp4',
      chunkTmp,
    ],
    { cwd: projectDir, maxBuffer: 32 * 1024 * 1024 }
  );

  const probe = await probeMedia(chunkTmpPath);
  if (!probe.videoCodec || probe.durationSec <= 0.5) {
    fs.rmSync(chunkTmpPath, { force: true });
    throw new Error(`Chunk ${chunkIdx} failed verification after xfade assembly.`);
  }
  fs.renameSync(chunkTmpPath, chunkPath);
  return chunkOut;
}

async function prepareSeamlessCustomAudioLoop(
  projectId: string,
  customAudioFilename: string,
  totalDur: number
): Promise<{ filename: string; cleanupTemp: boolean }> {
  const projectDir = getProjectDir(projectId);
  const srcPath = resolveSafeProjectFile(projectId, customAudioFilename);
  const probe = await probeMedia(srcPath);
  if (probe.durationSec >= totalDur + 1.0) {
    return { filename: customAudioFilename, cleanupTemp: false };
  }

  const d = Number(Math.min(1.5, Math.max(0.25, probe.durationSec * 0.2)).toFixed(3));
  if (probe.durationSec <= d * 2.2) {
    return { filename: customAudioFilename, cleanupTemp: false };
  }

  const loopName = `custom_bg_loop_${process.pid}.wav`;
  const loopPath = resolveSafeProjectFile(projectId, loopName);
  // Build periodic seamless ring buffer via acrossfade so -stream_loop -1 never clicks at loop seams
  const graph =
    `[0:a]aresample=48000,pan=stereo|c0=c0|c1=c1,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asplit=2[a][b];` +
    `[a]atrim=start=${d},asetpts=PTS-STARTPTS[body];` +
    `[b]atrim=0:${d},asetpts=PTS-STARTPTS[head];` +
    `[body][head]acrossfade=d=${d}:c1=tri:c2=tri[seamless]`;

  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-i',
      customAudioFilename,
      '-filter_complex',
      graph,
      '-map',
      '[seamless]',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      loopName,
    ],
    { cwd: projectDir, maxBuffer: 16 * 1024 * 1024 }
  );

  if (fs.existsSync(loopPath)) {
    return { filename: loopName, cleanupTemp: true };
  }
  return { filename: customAudioFilename, cleanupTemp: false };
}

export async function concatenateChunksAndMaster(params: {
  projectId: string;
  segmentFilenames: string[];
  chunkSize: number;
  burnCaptions: boolean;
  ambientBed: boolean;
  customAudioFilename?: string;
  config: ProductionConfig;
  totalDurationEstimateSec: number;
  segmentPlans?: TimelineSegmentPlan[];
  introSegmentFilename?: string;
  outroSegmentFilename?: string;
  completedChunks?: number[];
  onChunkCompleted?: (chunkIdx: number) => void;
  shouldCancel?: () => boolean;
  cleanIntermediateChunks?: boolean;
}): Promise<{ masterFile: string; durationSec: number; hash: string; chunkFiles: string[] }> {
  const {
    projectId,
    segmentFilenames,
    chunkSize,
    burnCaptions,
    ambientBed,
    customAudioFilename,
    config,
    totalDurationEstimateSec,
    segmentPlans,
    introSegmentFilename,
    outroSegmentFilename,
    completedChunks = [],
    onChunkCompleted,
    shouldCancel,
    cleanIntermediateChunks = true,
  } = params;
  const projectDir = getProjectDir(projectId);

  if (!segmentFilenames.length) {
    throw new Error('No video segments provided for concatenation.');
  }

  const effectiveChunkSize = Math.max(4, chunkSize || 12);
  const chunkFiles: string[] = [];
  const concatRawPath = resolveSafeProjectFile(projectId, 'concat_raw.mp4');
  const concatTxtPath = resolveSafeProjectFile(projectId, 'concat.txt');
  const tmpMasterName = `master.tmp.${process.pid}.mp4`;
  const tmpMasterPath = resolveSafeProjectFile(projectId, tmpMasterName);
  let seamlessAudioCleanupPath: string | null = null;

  try {
    // Pass 1: Assemble scene chunks with intra-chunk xfade transitions & chunk-level checkpoint reuse
    for (let c = 0; c < segmentFilenames.length; c += effectiveChunkSize) {
      if (shouldCancel?.()) {
        throw new RenderCancelledError();
      }
      const chunkIdx = Math.floor(c / effectiveChunkSize);
      const slice = segmentFilenames.slice(c, c + effectiveChunkSize);
      const slicePlans = segmentPlans?.slice(c, c + effectiveChunkSize);
      const chunkOut = `chunk_${chunkIdx}.mp4`;
      const chunkPath = resolveSafeProjectFile(projectId, chunkOut);

      let reused = false;
      if (completedChunks.includes(chunkIdx) && fs.existsSync(chunkPath)) {
        try {
          const chunkProbe = await probeMedia(chunkPath);
          if (chunkProbe.durationSec > 0.5 && chunkProbe.videoCodec === 'h264' && chunkProbe.audioCodec === 'aac') {
            reused = true;
          }
        } catch {
          reused = false;
        }
      }

      if (!reused) {
        await renderSceneChunkWithTransitions({
          projectId,
          chunkIdx,
          segmentFilenames: slice,
          segmentPlans: slicePlans,
          totalScenesCount: segmentFilenames.length,
          chunkSize: effectiveChunkSize,
          shouldCancel,
        });
        onChunkCompleted?.(chunkIdx);
      }

      chunkFiles.push(chunkOut);
    }

    if (shouldCancel?.()) {
      throw new RenderCancelledError();
    }

    // Pass 2: O(1) stream-copy concatenation across intro card + chunks + outro card
    const finalConcatList = [
      ...(introSegmentFilename ? [introSegmentFilename] : []),
      ...chunkFiles,
      ...(outroSegmentFilename ? [outroSegmentFilename] : []),
    ];
    fs.writeFileSync(
      concatTxtPath,
      finalConcatList.map((n) => `file '${n}'`).join('\n') + '\n',
      'utf-8'
    );
    await execFileAsync(
      'ffmpeg',
      ['-y', '-f', 'concat', '-safe', '0', '-i', 'concat.txt', '-c', 'copy', 'concat_raw.mp4'],
      { cwd: projectDir, maxBuffer: 16 * 1024 * 1024 }
    );

    const masterName = 'master.mp4';
    const masterFile = resolveSafeProjectFile(projectId, masterName);
    const rawProbe = await probeMedia(concatRawPath);
    const totalDur = Number(Math.max(1, rawProbe.durationSec || totalDurationEstimateSec).toFixed(2));
    const vFilter = burnCaptions ? '[0:v]ass=subtitles.ass,format=yuv420p[vout]' : '[0:v]format=yuv420p[vout]';

    const hasCustomAudio =
      Boolean(customAudioFilename) && fs.existsSync(resolveSafeProjectFile(projectId, customAudioFilename!));

    if (ambientBed || hasCustomAudio) {
      const musicVol = Math.min(0.4, Math.max(0.05, config.audioMixConfig.musicVolume || 0.16));
      const ducking = config.audioMixConfig.duckingEnabled !== false;

      let customLoopFile = customAudioFilename;
      if (hasCustomAudio && customAudioFilename) {
        const prepared = await prepareSeamlessCustomAudioLoop(projectId, customAudioFilename, totalDur);
        customLoopFile = prepared.filename;
        if (prepared.cleanupTemp) {
          seamlessAudioCleanupPath = resolveSafeProjectFile(projectId, prepared.filename);
        }
      }

      const bedInputs = hasCustomAudio
        ? ['-stream_loop', '-1', '-t', String(totalDur), '-i', customLoopFile!]
        : [
            '-f',
            'lavfi',
            '-i',
            `aevalsrc=0.016*sin(2*PI*110*t)+0.011*sin(2*PI*164.81*t)+0.007*sin(2*PI*220*t):s=48000:d=${totalDur}`,
          ];

      const bedPrep = hasCustomAudio
        ? `[1:a]aresample=48000,pan=stereo|c0=c0|c1=c1,volume=${musicVol.toFixed(2)},afade=t=in:st=0:d=1.5,afade=t=out:st=${Math.max(0, totalDur - 2)}:d=2,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[bed]`
        : `[1:a]lowpass=f=420,afade=t=in:st=0:d=1.5,afade=t=out:st=${Math.max(0, totalDur - 2)}:d=2,pan=stereo|c0=c0|c1=c0,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[bed]`;

      const audioGraph = ducking
        ? `${bedPrep};[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asplit=2[narr][sc];[bed][sc]sidechaincompress=threshold=0.02:ratio=6:attack=40:release=350[ducked];[narr][ducked]amix=inputs=2:duration=first:weights=1 ${hasCustomAudio ? '1' : '0.42'},alimiter=limit=0.95,loudnorm=I=-14:TP=-1.5:LRA=11[aout]`
        : `${bedPrep};[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[narr];[narr][bed]amix=inputs=2:duration=first:weights=1 ${hasCustomAudio ? '0.6' : '0.35'},alimiter=limit=0.95,loudnorm=I=-14:TP=-1.5:LRA=11[aout]`;

      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i',
          'concat_raw.mp4',
          ...bedInputs,
          '-filter_complex',
          `${vFilter};${audioGraph}`,
          '-map',
          '[vout]',
          '-map',
          '[aout]',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '19',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-movflags',
          '+faststart',
          '-f',
          'mp4',
          tmpMasterName,
        ],
        { cwd: projectDir, maxBuffer: 32 * 1024 * 1024 }
      );
    } else {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i',
          'concat_raw.mp4',
          ...(burnCaptions ? ['-vf', 'ass=subtitles.ass'] : []),
          '-af',
          'alimiter=limit=0.95,loudnorm=I=-14:TP=-1.5:LRA=11',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '19',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-movflags',
          '+faststart',
          '-f',
          'mp4',
          tmpMasterName,
        ],
        { cwd: projectDir, maxBuffer: 32 * 1024 * 1024 }
      );
    }

    const tmpProbe = await probeMedia(tmpMasterPath);
    const decodeClean = await verifyVideoDecodeIntegrity(tmpMasterPath);
    if (!decodeClean || !tmpProbe.videoCodec || tmpProbe.sizeBytes <= 0) {
      throw new Error('Rendered temporary master MP4 failed integrity verification.');
    }

    fs.renameSync(tmpMasterPath, masterFile);

    if (cleanIntermediateChunks) {
      for (const cf of chunkFiles) {
        fs.rmSync(resolveSafeProjectFile(projectId, cf), { force: true });
      }
    }

    const finalProbe = await probeMedia(masterFile);
    const hash = await computeFileSha256(masterFile);
    return { masterFile, durationSec: finalProbe.durationSec, hash, chunkFiles };
  } finally {
    fs.rmSync(concatTxtPath, { force: true });
    fs.rmSync(concatRawPath, { force: true });
    fs.rmSync(tmpMasterPath, { force: true });
    if (seamlessAudioCleanupPath) {
      fs.rmSync(seamlessAudioCleanupPath, { force: true });
    }
  }
}

export interface VideoBuildResult {
  videoPath: string;
  videoHash: string;
  durationSec: number;
  chapters: Array<{ timestamp: string; label: string }>;
  scenes: ScriptScene[];
  burnCaptions: boolean;
  timeline: ProjectTimeline;
}

export async function synthesizeProjectVideo(params: {
  projectId: string;
  videoTitle: string;
  scenes: ScriptScene[];
  burnCaptions: boolean;
  ambientBed: boolean;
  productionConfig?: Partial<ProductionConfig> | null;
  visualStyle?: string;
  channelTitle?: string;
  customAudioFilename?: string;
}): Promise<VideoBuildResult> {
  const { projectId, videoTitle, scenes, burnCaptions, ambientBed } = params;
  if (!scenes.length) {
    throw new Error('Cannot render video without script scenes.');
  }

  const config = normalizeProductionConfig(
    params.productionConfig ?? DEFAULT_PRODUCTION_CONFIG,
    params.visualStyle
  );
  const { scenes: stableScenes } = ensureScenesHaveStableIds(scenes, { projectId });
  addLog(
    'video_render',
    `Starting Stage 2 cinematic 1080p MP4 synthesis (${config.visualStyle}) for ${stableScenes.length} scenes`,
    'info',
    projectId
  );

  const measuredAudioDurationsSec: Record<string, number> = {};
  for (const scene of stableScenes) {
    const { filePath: wavPath } = resolveSceneAssetFile(projectId, scene, 'wav');
    const check = await validateWavAudio(wavPath);
    if (!check.valid) {
      throw new Error(
        `Invalid voiceover audio for scene ${scene.sceneIndex + 1}: ${check.reason || 'Generate voiceovers first.'}`
      );
    }
    const audioDur = Math.max(1.5, check.durationSec);
    const pausePad = computeScenePausePadSec(scene.narration || '', config);
    const frames = Math.max(45, Math.round((audioDur + pausePad) * 30));
    measuredAudioDurationsSec[scene.sceneId] = Number((frames / 30).toFixed(3));
  }

  const timeline = buildProjectTimeline({
    scenes: stableScenes,
    config,
    measuredAudioDurationsSec,
  });

  writeSubtitleExports(projectId, timeline, config);

  let introSegmentFilename: string | undefined;
  if (config.introCard) {
    const introRes = await renderIntroOrOutroSegment({
      projectId,
      mode: 'intro',
      title: videoTitle,
      subtitle: stableScenes[0]?.sectionLabel || 'Feature Presentation',
      channelTitle: params.channelTitle,
      durationSec: config.introDurationSec,
      config,
    });
    introSegmentFilename = introRes.filename;
  }

  const sceneSegmentFilenames: string[] = [];
  const chapters: Array<{ timestamp: string; label: string }> = [];
  const updatedScenes: ScriptScene[] = [];
  const assetStamp = Date.now();

  for (let i = 0; i < stableScenes.length; i++) {
    const scene = stableScenes[i];
    const segPlan = timeline.segments[i];
    const rendered = await renderSingleSceneSegment({
      projectId,
      videoTitle,
      totalScenes: stableScenes.length,
      scene,
      segmentPlan: segPlan,
      config,
    });

    sceneSegmentFilenames.push(rendered.segmentFilename);
    chapters.push({
      timestamp: formatTimestamp(segPlan.startSec),
      label: scene.sectionLabel || `Part ${i + 1}`,
    });

    updatedScenes.push({
      ...scene,
      sceneIndex: i,
      audioPath: `/api/projects/${projectId}/assets/${rendered.audioFilename}?v=${assetStamp}`,
      imagePath: `/api/projects/${projectId}/assets/${rendered.imageFilename}?v=${assetStamp}`,
      durationSec: rendered.durationSec,
      voiceStatus: 'ready',
      voiceError: undefined,
    });
  }

  let outroSegmentFilename: string | undefined;
  if (config.outroCard) {
    const outroRes = await renderIntroOrOutroSegment({
      projectId,
      mode: 'outro',
      title: 'Thanks for Watching',
      subtitle: videoTitle,
      channelTitle: params.channelTitle,
      durationSec: config.outroDurationSec,
      config,
    });
    outroSegmentFilename = outroRes.filename;
  }

  const master = await concatenateChunksAndMaster({
    projectId,
    segmentFilenames: sceneSegmentFilenames,
    segmentPlans: timeline.segments,
    introSegmentFilename,
    outroSegmentFilename,
    chunkSize: config.chunkSize,
    burnCaptions,
    ambientBed,
    customAudioFilename: params.customAudioFilename,
    config,
    totalDurationEstimateSec: timeline.totalDurationSec,
  });

  addLog(
    'video_render',
    `Master MP4 rendered (${master.durationSec.toFixed(1)}s, chunks: ${timeline.chunkCount}, hash: ${master.hash.slice(0, 12)})`,
    'success',
    projectId
  );

  return {
    videoPath: `/api/projects/${projectId}/video`,
    videoHash: master.hash,
    durationSec: master.durationSec,
    chapters,
    scenes: updatedScenes,
    burnCaptions,
    timeline,
  };
}

export interface QaCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  actual: string;
  requirement: string;
}

export interface QaReport {
  passed: boolean;
  checkedAt: string;
  probe: MediaProbeResult | null;
  loudnessLufs: number | null;
  checks: QaCheckItem[];
}

export async function validateVideoQuality(params: {
  projectId: string;
  seo: Partial<SeoMetadata>;
  thumbnailFilename: string;
  sceneCount?: number;
  scenes?: ScriptScene[];
  expectedTimelineDurationSec?: number;
  expectedBodyRange?: { startSec: number; endSec: number };
}): Promise<QaReport> {
  const {
    projectId,
    seo,
    thumbnailFilename,
    sceneCount = 0,
    scenes,
    expectedTimelineDurationSec,
    expectedBodyRange,
  } = params;
  const masterFile = resolveSafeProjectFile(projectId, 'master.mp4');
  const checks: QaCheckItem[] = [];

  if (!fs.existsSync(masterFile)) {
    return {
      passed: false,
      checkedAt: new Date().toISOString(),
      probe: null,
      loudnessLufs: null,
      checks: [
        {
          id: 'video_exists',
          label: 'Master MP4 File',
          status: 'fail',
          actual: 'Missing',
          requirement: 'Rendered MP4 file required',
        },
      ],
    };
  }

  const [probe, loudnessLufs, volumeStats, streamClean, blackIntervals, frozenIntervals, silenceIntervals] =
    await Promise.all([
      probeMedia(masterFile),
      measureIntegratedLoudness(masterFile),
      measureAudioVolumeStats(masterFile),
      verifyVideoDecodeIntegrity(masterFile),
      detectBlackIntervals(masterFile, 0.6),
      detectFrozenIntervals(masterFile, 2.8),
      detectSilenceIntervals(masterFile, 2.0, -45),
    ]);

  checks.push({
    id: 'stream_integrity',
    label: 'MP4 Playability & Decode Integrity',
    status: streamClean && probe.sizeBytes > 50_000 ? 'pass' : 'fail',
    actual: streamClean ? 'Zero decode errors' : 'Corrupt or unreadable frames',
    requirement: 'Playable H.264/AAC MP4 with zero decode errors',
  });

  checks.push({
    id: 'resolution',
    label: 'Video Resolution (1080p HD)',
    status: probe.width === 1920 && probe.height === 1080 ? 'pass' : 'fail',
    actual: `${probe.width}x${probe.height}`,
    requirement: '1920x1080 required',
  });

  checks.push({
    id: 'video_codec',
    label: 'Video Codec & Pixel Format',
    status: probe.videoCodec === 'h264' && probe.pixelFormat === 'yuv420p' ? 'pass' : 'fail',
    actual: `${probe.videoCodec || 'none'} / ${probe.pixelFormat || 'none'}`,
    requirement: 'h264 / yuv420p required',
  });

  checks.push({
    id: 'fps',
    label: 'Frame Rate',
    status: probe.fps >= 24 && probe.fps <= 60 ? 'pass' : 'fail',
    actual: `${probe.fps} fps`,
    requirement: '24 - 60 fps',
  });

  checks.push({
    id: 'black_frames',
    label: 'Black Frame Inspection',
    status: blackIntervals.length === 0 ? 'pass' : 'fail',
    actual:
      blackIntervals.length === 0
        ? 'No prolonged black intervals (>= 0.6s)'
        : `${blackIntervals.length} black interval(s), max ${Math.max(...blackIntervals.map((b) => b.duration)).toFixed(2)}s`,
    requirement: 'Zero unexpected black-frame intervals >= 0.6s',
  });

  checks.push({
    id: 'frozen_frames',
    label: 'Motion & Frozen Frame Check',
    status: frozenIntervals.length === 0 ? 'pass' : 'fail',
    actual:
      frozenIntervals.length === 0
        ? 'Continuous visual motion verified'
        : `${frozenIntervals.length} frozen interval(s), max ${Math.max(...frozenIntervals.map((f) => f.duration)).toFixed(2)}s`,
    requirement: 'Zero static frozen intervals >= 2.8s',
  });

  checks.push({
    id: 'audio_stream',
    label: 'Audio Stream & Sample Rate',
    status: probe.audioCodec === 'aac' && probe.sampleRate >= 44100 && probe.channels >= 1 ? 'pass' : 'fail',
    actual: probe.audioCodec ? `${probe.audioCodec} @ ${probe.sampleRate} Hz (${probe.channels}ch)` : 'No audio stream',
    requirement: 'AAC @ >= 44100 Hz',
  });

  const isSilentAudio = loudnessLufs === null || loudnessLufs < -50;
  checks.push({
    id: 'loudness',
    label: 'Non-Silent Audio & Loudness (LUFS)',
    status: isSilentAudio
      ? 'fail'
      : loudnessLufs >= -20 && loudnessLufs <= -10
        ? 'pass'
        : 'warn',
    actual:
      loudnessLufs !== null
        ? isSilentAudio
          ? `${loudnessLufs.toFixed(1)} LUFS (Silent)`
          : `${loudnessLufs.toFixed(1)} LUFS`
        : 'Silent / Unmeasurable',
    requirement: 'Non-silent audio, target -16 to -12 LUFS',
  });

  const bodyStart = expectedBodyRange ? expectedBodyRange.startSec : 0;
  const bodyEnd =
    expectedBodyRange && expectedBodyRange.endSec > bodyStart
      ? expectedBodyRange.endSec
      : probe.durationSec;
  const badSilences = silenceIntervals.filter((s) => {
    const overlapStart = Math.max(s.start, bodyStart);
    const overlapEnd = Math.min(s.end, bodyEnd);
    return overlapEnd - overlapStart >= 2.0;
  });
  checks.push({
    id: 'mid_video_silence',
    label: 'Continuous Narration & Mid-Video Silence Check',
    status: badSilences.length === 0 ? 'pass' : 'fail',
    actual:
      badSilences.length === 0
        ? 'No unexpected >= 2.0s silent gaps inside spoken body'
        : `${badSilences.length} silent body gap(s), max ${Math.max(...badSilences.map((s) => s.duration)).toFixed(2)}s`,
    requirement: 'Zero silent gaps >= 2.0s within body narration range',
  });

  const isClipped = volumeStats.maxVolumeDb !== null && volumeStats.maxVolumeDb >= -0.05;
  checks.push({
    id: 'audio_clipping',
    label: 'Audio Peak & Clipping Safety',
    status: volumeStats.maxVolumeDb === null ? 'warn' : isClipped ? 'fail' : 'pass',
    actual:
      volumeStats.maxVolumeDb !== null
        ? `Peak ${volumeStats.maxVolumeDb.toFixed(1)} dB (${isClipped ? 'Clipped' : 'Clean'})`
        : 'Peak unmeasurable',
    requirement: 'Peak strictly below 0.0 dBFS (no digital clipping)',
  });

  const streamDriftSec =
    probe.videoDurationSec !== undefined && probe.audioDurationSec !== undefined
      ? Math.abs(probe.videoDurationSec - probe.audioDurationSec)
      : 0;
  checks.push({
    id: 'av_sync',
    label: 'Audio / Video Stream Sync',
    status: streamDriftSec <= 1.5 ? 'pass' : 'fail',
    actual: `${streamDriftSec.toFixed(2)}s stream duration delta`,
    requirement: 'Video and audio tracks synchronized within 1.5s',
  });

  const durationSyncOk =
    !expectedTimelineDurationSec ||
    expectedTimelineDurationSec <= 0 ||
    Math.abs(probe.durationSec - expectedTimelineDurationSec) <= Math.max(2.5, expectedTimelineDurationSec * 0.05);

  checks.push({
    id: 'duration',
    label: 'Duration, Timeline Sync & File Size',
    status:
      probe.durationSec >= 5 &&
      probe.sizeBytes > 50_000 &&
      durationSyncOk
        ? 'pass'
        : 'fail',
    actual: `${probe.durationSec.toFixed(1)}s (${(probe.sizeBytes / 1024 / 1024).toFixed(2)} MB)${
      expectedTimelineDurationSec ? ` vs ${expectedTimelineDurationSec.toFixed(1)}s planned` : ''
    }`,
    requirement: '>= 5.0s, matches planned timeline duration, non-empty faststart MP4',
  });

  const expectedSceneTotal = scenes?.length ?? sceneCount;
  if (expectedSceneTotal > 0) {
    let missingAssets = 0;
    if (scenes && scenes.length > 0) {
      for (const scene of scenes) {
        const { filePath: imgFile } = resolveSceneAssetFile(projectId, scene, 'png');
        const { filePath: wavFile } = resolveSceneAssetFile(projectId, scene, 'wav');
        if (!fs.existsSync(imgFile) || !fs.existsSync(wavFile)) {
          missingAssets++;
        }
      }
    } else {
      for (let i = 0; i < expectedSceneTotal; i++) {
        const imgFile = resolveSafeProjectFile(projectId, `scene_${i}.png`);
        const wavFile = resolveSafeProjectFile(projectId, `scene_${i}.wav`);
        if (!fs.existsSync(imgFile) || !fs.existsSync(wavFile)) {
          missingAssets++;
        }
      }
    }
    checks.push({
      id: 'scene_assets',
      label: 'Scene Visual & Audio Assets',
      status: missingAssets === 0 ? 'pass' : 'fail',
      actual:
        missingAssets === 0
          ? `All ${expectedSceneTotal}/${expectedSceneTotal} scenes present`
          : `${missingAssets} missing assets`,
      requirement: `All ${expectedSceneTotal} scene images and voiceovers present`,
    });
  }

  const assFile = resolveSafeProjectFile(projectId, 'subtitles.ass');
  const assExists = fs.existsSync(assFile);
  let cueCount = 0;
  let lastCueEndSec = 0;
  if (assExists) {
    const assText = fs.readFileSync(assFile, 'utf-8');
    const dialogues = assText.match(/^Dialogue:.*$/gm) || [];
    cueCount = dialogues.length;
    for (const d of dialogues) {
      const parts = d.split(',');
      if (parts[2]) {
        const [h, m, s] = parts[2].split(':').map(Number);
        if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
          lastCueEndSec = Math.max(lastCueEndSec, h * 3600 + m * 60 + s);
        }
      }
    }
  }
  const captionsAligned = assExists && cueCount > 0 && lastCueEndSec <= probe.durationSec + 2.0;
  checks.push({
    id: 'captions',
    label: 'Synchronized Captions Track',
    status: !captionsAligned
      ? 'fail'
      : expectedSceneTotal > 0 && cueCount < expectedSceneTotal
        ? 'warn'
        : 'pass',
    actual:
      cueCount > 0
        ? `${cueCount} cues (ends ${lastCueEndSec.toFixed(1)}s / video ${probe.durationSec.toFixed(1)}s)`
        : assExists
          ? 'Zero caption cues in subtitles.ass'
          : 'Missing subtitles.ass',
    requirement: 'Timed ASS/SRT/VTT subtitle cues present and synced within video duration',
  });

  let thumbOk = false;
  let thumbActual = 'No thumbnail selected';
  const cleanThumbName = thumbnailFilename.split(/[?#]/)[0].trim();
  if (cleanThumbName) {
    const thumbFile = resolveSafeProjectFile(projectId, cleanThumbName);
    if (fs.existsSync(thumbFile)) {
      const thumbStat = fs.statSync(thumbFile);
      const thumbProbe = await probeMedia(thumbFile);
      thumbOk = thumbProbe.width >= 1280 && thumbProbe.height >= 720 && thumbStat.size <= 2 * 1024 * 1024;
      thumbActual = `${thumbProbe.width}x${thumbProbe.height} (${(thumbStat.size / 1024).toFixed(0)} KB)`;
    }
  }
  checks.push({
    id: 'thumbnail',
    label: 'Thumbnail Dimensions & Size',
    status: thumbOk ? 'pass' : 'fail',
    actual: thumbActual,
    requirement: '>= 1280x720, <= 2 MB',
  });

  const titleLen = (seo.title || '').trim().length;
  const descLen = (seo.description || '').trim().length;
  const tagsTotalLen = (seo.tags || []).join(',').length;
  checks.push({
    id: 'seo_title',
    label: 'SEO Title Compliance',
    status: titleLen >= 10 && titleLen <= 100 ? 'pass' : 'fail',
    actual: `${titleLen} chars`,
    requirement: '10 - 100 chars',
  });

  checks.push({
    id: 'seo_metadata',
    label: 'Description & Tags Budget',
    status: descLen >= 40 && tagsTotalLen <= 500 ? 'pass' : 'fail',
    actual: `Desc ${descLen} chars · Tags ${tagsTotalLen}/500 chars`,
    requirement: 'Desc >= 40 chars, Tags <= 500 chars',
  });

  const passed = checks.every((c) => c.status !== 'fail');
  return {
    passed,
    checkedAt: new Date().toISOString(),
    probe,
    loudnessLufs,
    checks,
  };
}
