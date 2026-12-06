import type { ScriptScene } from './gemini.ts';

export type VisualStyleId =
  | 'cinematic_documentary'
  | 'photorealistic'
  | 'anime_inspired'
  | 'educational_motion_graphics'
  | 'minimalist_editorial'
  | 'historical_illustration';

export type ShotType =
  | 'wide'
  | 'medium'
  | 'close_up'
  | 'detail'
  | 'aerial'
  | 'isometric'
  | 'diagram';

export type TransitionType =
  | 'crossfade'
  | 'dip_black'
  | 'wipe_left'
  | 'slide_up'
  | 'cut';

export type OverlayEffect = 'none' | 'vignette' | 'grid' | 'film_grain' | 'light_leak';

export type ColorGradePreset =
  | 'auto'
  | 'none'
  | 'cinematic_warm'
  | 'cool_documentary'
  | 'high_contrast'
  | 'archival_sepia';

export interface CaptionConfig {
  position: 'bottom_safe' | 'top' | 'auto_avoid_lower_third';
  fontName: string;
  fontSize: number;
  primaryColor: string;
  highlightColor: string;
  backgroundOpacity: number;
  highlightKeywords: boolean;
}

export interface AudioMixConfig {
  duckingEnabled: boolean;
  musicVolume: number; // linear 0.0 - 0.5 (default 0.16)
  transitionSfxEnabled: boolean;
  transitionSfxGain: number; // linear 0.0 - 0.4 (default 0.12)
  sentencePauseMs: number;
  paragraphPauseMs: number;
}

export interface ProductionConfig {
  visualStyle: VisualStyleId;
  colorGrade: ColorGradePreset;
  filmGrain: boolean;
  grainIntensity: number;
  introCard: boolean;
  outroCard: boolean;
  introDurationSec: number;
  outroDurationSec: number;
  captionConfig: CaptionConfig;
  audioMixConfig: AudioMixConfig;
  chunkSize: number;
}

export interface VisualStylePreset {
  id: VisualStyleId;
  label: string;
  description: string;
  bgPrimary: string;
  bgSecondary: string;
  surface: string;
  accent: string;
  secondaryAccent: string;
  text: string;
  muted: string;
  defaultColorGrade: ColorGradePreset;
  defaultFilmGrain: boolean;
  letterbox: boolean;
}

export const VISUAL_STYLE_PRESETS: Record<VisualStyleId, VisualStylePreset> = {
  cinematic_documentary: {
    id: 'cinematic_documentary',
    label: 'Cinematic Documentary',
    description: 'Deep slate atmosphere, anamorphic contrast, warm key highlights, subtle grain & lower thirds.',
    bgPrimary: '#090D16',
    bgSecondary: '#151B28',
    surface: '#111827',
    accent: '#F59E0B',
    secondaryAccent: '#EF4444',
    text: '#F8FAFC',
    muted: '#94A3B8',
    defaultColorGrade: 'cinematic_warm',
    defaultFilmGrain: true,
    letterbox: true,
  },
  photorealistic: {
    id: 'photorealistic',
    label: 'Photorealistic Editorial',
    description: 'Clean studio neutral framing, balanced natural contrast, sharp photographic overlays.',
    bgPrimary: '#0B1018',
    bgSecondary: '#161F2E',
    surface: '#131C2B',
    accent: '#3B82F6',
    secondaryAccent: '#10B981',
    text: '#FFFFFF',
    muted: '#CBD5E1',
    defaultColorGrade: 'high_contrast',
    defaultFilmGrain: false,
    letterbox: false,
  },
  anime_inspired: {
    id: 'anime_inspired',
    label: 'Anime-Inspired Stylized',
    description: 'Vivid atmospheric horizon glow, crisp cel silhouettes, dynamic motion framing & speedlines.',
    bgPrimary: '#0F0B1F',
    bgSecondary: '#1F133D',
    surface: '#181030',
    accent: '#EC4899',
    secondaryAccent: '#38BDF8',
    text: '#F8FAFC',
    muted: '#C4B5FD',
    defaultColorGrade: 'high_contrast',
    defaultFilmGrain: false,
    letterbox: true,
  },
  educational_motion_graphics: {
    id: 'educational_motion_graphics',
    label: 'Educational Motion Graphics',
    description: 'Structured precision diagrams, blueprint grids, crisp hierarchy & stat callouts.',
    bgPrimary: '#070E1A',
    bgSecondary: '#0F1E36',
    surface: '#112240',
    accent: '#10B981',
    secondaryAccent: '#3B82F6',
    text: '#F8FAFC',
    muted: '#94A3B8',
    defaultColorGrade: 'cool_documentary',
    defaultFilmGrain: false,
    letterbox: false,
  },
  minimalist_editorial: {
    id: 'minimalist_editorial',
    label: 'Minimalist Editorial',
    description: 'Architectural charcoal & warm ivory balance, restrained hairlines and clean typographic focus.',
    bgPrimary: '#111113',
    bgSecondary: '#1C1C20',
    surface: '#17171B',
    accent: '#E4E4E7',
    secondaryAccent: '#DC2626',
    text: '#FAFAFA',
    muted: '#A1A1AA',
    defaultColorGrade: 'none',
    defaultFilmGrain: false,
    letterbox: false,
  },
  historical_illustration: {
    id: 'historical_illustration',
    label: 'Historical Illustration',
    description: 'Archival bronze and obsidian palette, etched framing motifs, documentary chronology.',
    bgPrimary: '#14100B',
    bgSecondary: '#241B12',
    surface: '#1D160E',
    accent: '#D97706',
    secondaryAccent: '#B45309',
    text: '#FEF3C7',
    muted: '#D6D3D1',
    defaultColorGrade: 'archival_sepia',
    defaultFilmGrain: true,
    letterbox: true,
  },
};

export function resolveVisualStylePreset(style?: string): VisualStylePreset {
  if (style && style in VISUAL_STYLE_PRESETS) {
    return VISUAL_STYLE_PRESETS[style as VisualStyleId];
  }
  return VISUAL_STYLE_PRESETS.cinematic_documentary;
}

export const DEFAULT_PRODUCTION_CONFIG: ProductionConfig = {
  visualStyle: 'cinematic_documentary',
  colorGrade: 'auto',
  filmGrain: true,
  grainIntensity: 4,
  introCard: false,
  outroCard: false,
  introDurationSec: 2.2,
  outroDurationSec: 2.8,
  captionConfig: {
    position: 'auto_avoid_lower_third',
    fontName: 'Noto Sans',
    fontSize: 42,
    primaryColor: '#FFFFFF',
    highlightColor: '#F59E0B',
    backgroundOpacity: 0.72,
    highlightKeywords: true,
  },
  audioMixConfig: {
    duckingEnabled: true,
    musicVolume: 0.16,
    transitionSfxEnabled: true,
    transitionSfxGain: 0.12,
    sentencePauseMs: 180,
    paragraphPauseMs: 360,
  },
  chunkSize: 12,
};

export function normalizeProductionConfig(
  raw?: Partial<ProductionConfig> | null,
  visualStyleOverride?: string
): ProductionConfig {
  const visualStyle = (
    visualStyleOverride && visualStyleOverride in VISUAL_STYLE_PRESETS
      ? visualStyleOverride
      : raw?.visualStyle && raw.visualStyle in VISUAL_STYLE_PRESETS
        ? raw.visualStyle
        : DEFAULT_PRODUCTION_CONFIG.visualStyle
  ) as VisualStyleId;
  const preset = VISUAL_STYLE_PRESETS[visualStyle];

  return {
    visualStyle,
    colorGrade: raw?.colorGrade || 'auto',
    filmGrain: raw?.filmGrain !== undefined ? Boolean(raw.filmGrain) : preset.defaultFilmGrain,
    grainIntensity: Math.min(12, Math.max(0, Number(raw?.grainIntensity ?? DEFAULT_PRODUCTION_CONFIG.grainIntensity))),
    introCard: raw?.introCard !== undefined ? Boolean(raw.introCard) : DEFAULT_PRODUCTION_CONFIG.introCard,
    outroCard: raw?.outroCard !== undefined ? Boolean(raw.outroCard) : DEFAULT_PRODUCTION_CONFIG.outroCard,
    introDurationSec: Math.min(6, Math.max(1.2, Number(raw?.introDurationSec ?? DEFAULT_PRODUCTION_CONFIG.introDurationSec))),
    outroDurationSec: Math.min(8, Math.max(1.5, Number(raw?.outroDurationSec ?? DEFAULT_PRODUCTION_CONFIG.outroDurationSec))),
    captionConfig: {
      position:
        raw?.captionConfig?.position === 'top' ||
        raw?.captionConfig?.position === 'bottom_safe' ||
        raw?.captionConfig?.position === 'auto_avoid_lower_third'
          ? raw.captionConfig.position
          : DEFAULT_PRODUCTION_CONFIG.captionConfig.position,
      fontName: String(raw?.captionConfig?.fontName || DEFAULT_PRODUCTION_CONFIG.captionConfig.fontName).slice(0, 60),
      fontSize: Math.min(68, Math.max(26, Number(raw?.captionConfig?.fontSize ?? DEFAULT_PRODUCTION_CONFIG.captionConfig.fontSize))),
      primaryColor: /^#[0-9a-fA-F]{6}$/.test(raw?.captionConfig?.primaryColor || '')
        ? raw!.captionConfig!.primaryColor
        : DEFAULT_PRODUCTION_CONFIG.captionConfig.primaryColor,
      highlightColor: /^#[0-9a-fA-F]{6}$/.test(raw?.captionConfig?.highlightColor || '')
        ? raw!.captionConfig!.highlightColor
        : preset.accent,
      backgroundOpacity: Math.min(0.95, Math.max(0, Number(raw?.captionConfig?.backgroundOpacity ?? DEFAULT_PRODUCTION_CONFIG.captionConfig.backgroundOpacity))),
      highlightKeywords:
        raw?.captionConfig?.highlightKeywords !== undefined
          ? Boolean(raw.captionConfig.highlightKeywords)
          : DEFAULT_PRODUCTION_CONFIG.captionConfig.highlightKeywords,
    },
    audioMixConfig: {
      duckingEnabled:
        raw?.audioMixConfig?.duckingEnabled !== undefined
          ? Boolean(raw.audioMixConfig.duckingEnabled)
          : DEFAULT_PRODUCTION_CONFIG.audioMixConfig.duckingEnabled,
      musicVolume: Math.min(0.45, Math.max(0, Number(raw?.audioMixConfig?.musicVolume ?? DEFAULT_PRODUCTION_CONFIG.audioMixConfig.musicVolume))),
      transitionSfxEnabled:
        raw?.audioMixConfig?.transitionSfxEnabled !== undefined
          ? Boolean(raw.audioMixConfig.transitionSfxEnabled)
          : DEFAULT_PRODUCTION_CONFIG.audioMixConfig.transitionSfxEnabled,
      transitionSfxGain: Math.min(0.35, Math.max(0, Number(raw?.audioMixConfig?.transitionSfxGain ?? DEFAULT_PRODUCTION_CONFIG.audioMixConfig.transitionSfxGain))),
      sentencePauseMs: Math.min(800, Math.max(0, Number(raw?.audioMixConfig?.sentencePauseMs ?? DEFAULT_PRODUCTION_CONFIG.audioMixConfig.sentencePauseMs))),
      paragraphPauseMs: Math.min(1200, Math.max(0, Number(raw?.audioMixConfig?.paragraphPauseMs ?? DEFAULT_PRODUCTION_CONFIG.audioMixConfig.paragraphPauseMs))),
    },
    chunkSize: Math.min(24, Math.max(4, Math.round(Number(raw?.chunkSize ?? DEFAULT_PRODUCTION_CONFIG.chunkSize)))),
  };
}

export interface TimelineSegmentPlan {
  sceneId: string;
  sceneIndex: number;
  sectionLabel: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  audioDurationSec: number;
  transitionType: TransitionType;
  transitionDurationSec: number;
  cameraMotion: 'zoom_in' | 'zoom_out' | 'pan_left' | 'pan_right';
  shotType: ShotType;
  overlayEffect: OverlayEffect;
  lowerThirdWindow: {
    startSec: number;
    endSec: number;
    title: string;
    subtitle: string;
  } | null;
  chunkIndex: number;
  assetSource: string;
  assetProvider: string;
}

export interface TimelineChunkPlan {
  chunkIndex: number;
  sceneIds: string[];
  startSec: number;
  endSec: number;
}

export interface CaptionCue {
  index: number;
  sceneId: string;
  sceneIndex: number;
  startSec: number;
  endSec: number;
  text: string;
  highlightedWord?: string;
  placement: 'bottom' | 'lifted' | 'top';
}

export interface ProjectTimeline {
  version: 2;
  visualStyle: VisualStyleId;
  totalDurationSec: number;
  narrationDurationSec: number;
  introDurationSec: number;
  outroDurationSec: number;
  sceneCount: number;
  chunkSize: number;
  chunkCount: number;
  estimatedPeakMemoryMb: number;
  chunks: TimelineChunkPlan[];
  segments: TimelineSegmentPlan[];
  captions: CaptionCue[];
}

export function estimateNarrationDurationSec(narration: string, wordsPerSec = 2.45): number {
  const words = String(narration || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  if (words === 0) return 3.0;
  return Number(Math.max(2.5, words / wordsPerSec).toFixed(3));
}

function splitNarrationIntoCaptionSegments(narration: string): string[] {
  const clean = String(narration || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  // Split at sentence boundaries first, then break overly long sentences into <= 10-word readable phrases
  const rawSentences = clean
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  for (const sentence of rawSentences) {
    const words = sentence.split(/\s+/).filter(Boolean);
    if (words.length <= 10) {
      chunks.push(sentence);
      continue;
    }
    for (let i = 0; i < words.length; i += 8) {
      chunks.push(words.slice(i, i + 8).join(' '));
    }
  }
  return chunks;
}

function pickHighlightKeyword(phrase: string, scene: ScriptScene): string | undefined {
  if (!phrase) return undefined;
  const statTokens = String(scene.statHighlight || '')
    .split(/\s+/)
    .map((w) => w.replace(/[^a-zA-Z0-9%$+-]/g, ''))
    .filter((w) => w.length >= 3);
  const words = phrase.split(/\s+/);
  for (const w of words) {
    const clean = w.replace(/[^a-zA-Z0-9%$+-]/g, '');
    if (statTokens.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      return clean;
    }
  }
  // Pick any numeric/percentage figure or longest meaningful word >= 6 chars
  const numeric = words.find((w) => /\d/.test(w));
  if (numeric) return numeric;
  const longWord = words.find((w) => w.replace(/[^a-zA-Z]/g, '').length >= 7);
  return longWord;
}

export function getIntraChunkTransitionOverlapSec(
  sceneIndex: number,
  totalScenes: number,
  chunkSize: number,
  segmentDurationSec: number,
  transitionType: TransitionType,
  transitionDurationSec: number
): number {
  if (sceneIndex >= totalScenes - 1) return 0;
  if ((sceneIndex + 1) % Math.max(4, chunkSize || 12) === 0) return 0;
  if (transitionType === 'cut' || transitionDurationSec <= 0) return 0;
  return Number(
    Math.min(0.35, transitionDurationSec, Math.max(0, segmentDurationSec - 1.0)).toFixed(3)
  );
}

export function computeBodyRangeFromTimeline(timeline: {
  introDurationSec?: number;
  outroDurationSec?: number;
  totalDurationSec?: number;
}): { startSec: number; endSec: number } {
  const startSec = Number(Math.max(0, timeline.introDurationSec || 0).toFixed(3));
  const total = Number(Math.max(startSec, timeline.totalDurationSec || 0).toFixed(3));
  const endSec = Number(Math.max(startSec, total - Math.max(0, timeline.outroDurationSec || 0)).toFixed(3));
  return { startSec, endSec };
}

export function buildProjectTimeline(params: {
  scenes: ScriptScene[];
  config: ProductionConfig;
  measuredAudioDurationsSec?: Record<string, number>;
}): ProjectTimeline {
  const { scenes, config, measuredAudioDurationsSec } = params;
  const introDurationSec = config.introCard && scenes.length > 0 ? config.introDurationSec : 0;
  const outroDurationSec = config.outroCard && scenes.length > 0 ? config.outroDurationSec : 0;
  const chunkSize = Math.max(4, config.chunkSize || 12);

  let cursor = introDurationSec;
  let narrationTotal = 0;
  const segments: TimelineSegmentPlan[] = [];
  const captions: CaptionCue[] = [];
  const chunksMap = new Map<number, TimelineChunkPlan>();

  let captionIndex = 1;

  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    const sceneId = scene.sceneId || `scene_${i}`;
    const measured =
      measuredAudioDurationsSec?.[sceneId] ??
      (typeof scene.durationSec === 'number' && scene.durationSec > 0 ? scene.durationSec : 0);
    const audioDurationSec = Number(
      (measured > 0 ? measured : estimateNarrationDurationSec(scene.narration)).toFixed(3)
    );

    const transitionType: TransitionType =
      i === scenes.length - 1
        ? 'cut'
        : scene.transitionType || (i % 4 === 2 ? 'dip_black' : 'crossfade');
    const transitionDurationSec =
      transitionType === 'cut'
        ? 0
        : Math.min(1.0, Math.max(0.25, Number(scene.transitionDurationSec ?? 0.4)));

    const overlapSec = getIntraChunkTransitionOverlapSec(
      i,
      scenes.length,
      chunkSize,
      audioDurationSec,
      transitionType,
      transitionDurationSec
    );

    const startSec = Number(cursor.toFixed(3));
    const endSec = Number((startSec + audioDurationSec).toFixed(3));
    const effectiveEndSec = Number((startSec + Math.max(0.5, audioDurationSec - overlapSec)).toFixed(3));
    cursor = effectiveEndSec;
    narrationTotal += audioDurationSec;

    const lowerTitle = String(scene.lowerThirdText || '').trim();
    const lowerSub = String(scene.lowerThirdSubtext || scene.sectionLabel || '').trim();
    const hasLowerThird = Boolean(lowerTitle) && audioDurationSec >= 2.6;
    const lowerThirdWindow = hasLowerThird
      ? {
          startSec: Number((startSec + 0.35).toFixed(3)),
          endSec: Number(
            Math.min(effectiveEndSec - 0.15, startSec + Math.min(4.2, audioDurationSec * 0.72)).toFixed(3)
          ),
          title: lowerTitle.slice(0, 48),
          subtitle: lowerSub.slice(0, 60),
        }
      : null;

    const chunkIndex = Math.floor(i / chunkSize);
    const existingChunk = chunksMap.get(chunkIndex);
    if (!existingChunk) {
      chunksMap.set(chunkIndex, {
        chunkIndex,
        sceneIds: [sceneId],
        startSec,
        endSec: effectiveEndSec,
      });
    } else {
      existingChunk.sceneIds.push(sceneId);
      existingChunk.endSec = effectiveEndSec;
    }

    segments.push({
      sceneId,
      sceneIndex: i,
      sectionLabel: scene.sectionLabel,
      startSec,
      endSec: effectiveEndSec,
      durationSec: audioDurationSec,
      audioDurationSec,
      transitionType,
      transitionDurationSec,
      cameraMotion: scene.cameraMotion || 'zoom_in',
      shotType: scene.shotType || 'medium',
      overlayEffect: scene.overlayEffect || (config.filmGrain ? 'film_grain' : 'vignette'),
      lowerThirdWindow,
      chunkIndex,
      assetSource: scene.assetSource || (scene.isCustomImage ? 'user_upload' : 'procedural_vector'),
      assetProvider: scene.assetProvider || (scene.isCustomImage ? 'user_upload' : 'procedural_vector'),
    });

    // Sentence-aware accurate narration cues proportional to spoken character/word weight
    const captionPieces = splitNarrationIntoCaptionSegments(scene.narration);
    if (captionPieces.length > 0) {
      const captionSpan = Math.max(0.5, effectiveEndSec - startSec);
      const weights = captionPieces.map((p) => Math.max(4, p.length));
      const totalWeight = weights.reduce((a, b) => a + b, 0);
      let cueCursor = startSec;

      for (let cIdx = 0; cIdx < captionPieces.length; cIdx++) {
        const piece = captionPieces[cIdx];
        const share = weights[cIdx] / totalWeight;
        const cueDur = Math.max(0.45, captionSpan * share);
        const cueStart = Number(cueCursor.toFixed(3));
        const cueEnd =
          cIdx === captionPieces.length - 1
            ? effectiveEndSec
            : Number(Math.min(effectiveEndSec, cueStart + cueDur).toFixed(3));
        cueCursor = cueEnd;

        const overlapsLowerThird =
          lowerThirdWindow !== null &&
          cueStart < lowerThirdWindow.endSec &&
          cueEnd > lowerThirdWindow.startSec;

        let placement: CaptionCue['placement'] = 'bottom';
        if (config.captionConfig.position === 'top') {
          placement = 'top';
        } else if (config.captionConfig.position === 'auto_avoid_lower_third' && overlapsLowerThird) {
          placement = 'lifted';
        }

        captions.push({
          index: captionIndex++,
          sceneId,
          sceneIndex: i,
          startSec: cueStart,
          endSec: cueEnd,
          text: piece,
          highlightedWord: config.captionConfig.highlightKeywords
            ? pickHighlightKeyword(piece, scene)
            : undefined,
          placement,
        });
      }
    }
  }

  const totalDurationSec = Number((cursor + outroDurationSec).toFixed(3));
  const chunks = Array.from(chunksMap.values()).sort((a, b) => a.chunkIndex - b.chunkIndex);

  // Chunked rendering streams one chunk at a time, keeping working memory flat (~180 MB regardless of 60+ min length)
  const estimatedPeakMemoryMb = Math.min(480, 140 + Math.min(chunkSize, Math.max(1, scenes.length)) * 12);

  return {
    version: 2,
    visualStyle: config.visualStyle,
    totalDurationSec,
    narrationDurationSec: Number(narrationTotal.toFixed(3)),
    introDurationSec,
    outroDurationSec,
    sceneCount: scenes.length,
    chunkSize,
    chunkCount: chunks.length,
    estimatedPeakMemoryMb,
    chunks,
    segments,
    captions,
  };
}

function formatAssTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const whole = Math.floor(rem);
  const cs = Math.min(99, Math.round((rem - whole) * 100));
  return `${h}:${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function formatSrtTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const whole = Math.floor(rem);
  const ms = Math.min(999, Math.round((rem - whole) * 1000));
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function formatVttTime(sec: number): string {
  return formatSrtTime(sec).replace(',', '.');
}

function hexToAssColor(hex: string, alpha = 1): string {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : 'FFFFFF';
  const r = clean.slice(0, 2).toUpperCase();
  const g = clean.slice(2, 4).toUpperCase();
  const b = clean.slice(4, 6).toUpperCase();
  const aByte = Math.round((1 - Math.min(1, Math.max(0, alpha))) * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
  return `&H${aByte}${b}${g}${r}`;
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\{/g, '(').replace(/\}/g, ')');
}

export function buildAssSubtitlesFromTimeline(
  timeline: ProjectTimeline,
  captionConfig: CaptionConfig = DEFAULT_PRODUCTION_CONFIG.captionConfig
): string {
  const primaryAss = hexToAssColor(captionConfig.primaryColor, 1);
  const highlightAss = hexToAssColor(captionConfig.highlightColor, 1);
  const backAss = hexToAssColor('#090D16', captionConfig.backgroundOpacity);
  const fontName = captionConfig.fontName || 'Noto Sans';
  const fontSize = Math.round(captionConfig.fontSize || 42);

  const header = `[Script Info]
Title: Studio Production Captions
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontName},${fontSize},${primaryAss},${highlightAss},&H000B0F19,${backAss},1,0,0,0,100,100,0,0,4,2,0,2,90,90,68,1
Style: Lifted,${fontName},${fontSize},${primaryAss},${highlightAss},&H000B0F19,${backAss},1,0,0,0,100,100,0,0,4,2,0,2,90,90,210,1
Style: TopSafe,${fontName},${fontSize},${primaryAss},${highlightAss},&H000B0F19,${backAss},1,0,0,0,100,100,0,0,4,2,0,8,90,90,56,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;

  const lines: string[] = [header];
  for (const cue of timeline.captions) {
    if (cue.endSec <= cue.startSec) continue;
    const styleName =
      cue.placement === 'top' ? 'TopSafe' : cue.placement === 'lifted' ? 'Lifted' : 'Default';

    let formatted = escapeAssText(cue.text);
    if (cue.highlightedWord) {
      const target = escapeAssText(cue.highlightedWord);
      const escapedRegex = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      formatted = formatted.replace(
        new RegExp(`\\b(${escapedRegex})\\b`, 'i'),
        `{\\c${highlightAss}\\b1}$1{\\c${primaryAss}}`
      );
    }

    lines.push(
      `Dialogue: 0,${formatAssTime(cue.startSec)},${formatAssTime(cue.endSec)},${styleName},,0,0,0,,${formatted}`
    );
  }
  return lines.join('\n') + '\n';
}

export function buildSrtSubtitlesFromTimeline(timeline: ProjectTimeline): string {
  const blocks: string[] = [];
  let seq = 1;
  for (const cue of timeline.captions) {
    if (cue.endSec <= cue.startSec) continue;
    blocks.push(
      `${seq++}\n${formatSrtTime(cue.startSec)} --> ${formatSrtTime(cue.endSec)}\n${cue.text}`
    );
  }
  return blocks.join('\n\n') + (blocks.length ? '\n' : '');
}

export function buildVttSubtitlesFromTimeline(timeline: ProjectTimeline): string {
  const blocks: string[] = ['WEBVTT', ''];
  for (const cue of timeline.captions) {
    if (cue.endSec <= cue.startSec) continue;
    blocks.push(
      `${cue.index}\n${formatVttTime(cue.startSec)} --> ${formatVttTime(cue.endSec)}\n${cue.text}\n`
    );
  }
  return blocks.join('\n');
}
