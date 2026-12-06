export type AppTab =
  | 'dashboard'
  | 'research'
  | 'studio'
  | 'preview'
  | 'upload'
  | 'analytics'
  | 'history'
  | 'settings';

export type ScriptFormat =
  | 'educational'
  | 'tutorial'
  | 'storytelling'
  | 'documentary'
  | 'entertainment';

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

export type ColorGradePreset =
  | 'auto'
  | 'none'
  | 'cinematic_warm'
  | 'cool_documentary'
  | 'high_contrast'
  | 'archival_sepia';

export interface ProductionConfig {
  visualStyle: VisualStyleId;
  colorGrade: ColorGradePreset;
  filmGrain: boolean;
  grainIntensity: number;
  introCard: boolean;
  outroCard: boolean;
  introDurationSec: number;
  outroDurationSec: number;
  captionConfig: {
    position: 'bottom_safe' | 'top' | 'auto_avoid_lower_third';
    fontName: string;
    fontSize: number;
    primaryColor: string;
    highlightColor: string;
    backgroundOpacity: number;
    highlightKeywords: boolean;
  };
  audioMixConfig: {
    duckingEnabled: boolean;
    musicVolume: number;
    transitionSfxEnabled: boolean;
    transitionSfxGain: number;
    sentencePauseMs: number;
    paragraphPauseMs: number;
  };
  chunkSize: number;
}

export interface VisualStylePreset {
  id: VisualStyleId;
  label: string;
  description: string;
  accent: string;
}

export interface TrendingTopic {
  title: string;
  trendSignal: string;
  targetAudience: string;
  recommendedAngle: string;
  whyWorthCreating?: string;
  searchIntent?: string;
  competitionNotes?: string;
  estimatedInterest: string;
  keywords: string[];
}

export interface ResearchSession {
  id: string;
  niche: string;
  region: string;
  goal: string;
  summary: string;
  topics: TrendingTopic[];
  sources: Array<{ title: string; uri: string }>;
  createdAt: string;
}

export interface VideoIdea {
  title: string;
  hook: string;
  angle: string;
  format: string;
  rationale?: string;
  targetKeywords: string[];
  estimatedRuntimeSec: number;
}

export interface SavedIdea extends VideoIdea {
  id: string;
  niche: string;
  topic: string;
  createdAt: string;
}

export interface ScriptScene {
  sceneId?: string;
  sceneIndex: number;
  sectionLabel: string;
  narration: string;
  onScreenText: string;
  visualConcept: string;
  graphicType:
    | 'hero_stat'
    | 'comparison'
    | 'timeline'
    | 'concept_diagram'
    | 'quote_callout'
    | 'scene_illustration';
  statHighlight?: string;
  bulletPoints?: string[];
  cameraMotion: 'zoom_in' | 'zoom_out' | 'pan_left' | 'pan_right';
  accentColor?: string;
  svgArtwork?: string;
  narrativePurpose?: string;
  shotType?: ShotType;
  transitionType?: TransitionType;
  transitionDurationSec?: number;
  composition?: string;
  lighting?: string;
  colorPalette?: string;
  environment?: string;
  subjectDescription?: string;
  aspectRatio?: string;
  estimatedDurationSec?: number;
  lowerThirdText?: string;
  lowerThirdSubtext?: string;
  overlayEffect?: 'none' | 'vignette' | 'grid' | 'film_grain' | 'light_leak';
  assetSource?: string;
  assetProvider?: string;
  licenseAttribution?: string;
  audioPath?: string;
  imagePath?: string;
  durationSec?: number;
  voiceStatus?: 'pending' | 'ready' | 'failed';
  voiceError?: string;
  voiceNarrationHash?: string;
  isCustomImage?: boolean;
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
  version: number;
  visualStyle: VisualStyleId;
  totalDurationSec: number;
  narrationDurationSec: number;
  introDurationSec: number;
  outroDurationSec: number;
  sceneCount: number;
  chunkSize: number;
  chunkCount: number;
  estimatedPeakMemoryMb: number;
  chunks: Array<{ chunkIndex: number; sceneIds: string[]; startSec: number; endSec: number }>;
  segments: Array<{
    sceneId: string;
    sceneIndex: number;
    sectionLabel: string;
    startSec: number;
    endSec: number;
    durationSec: number;
    transitionType: TransitionType;
    lowerThirdWindow: { startSec: number; endSec: number; title: string; subtitle: string } | null;
    chunkIndex: number;
    assetSource: string;
  }>;
  captions: CaptionCue[];
}

export interface RenderSegmentState {
  sceneId: string;
  sceneIndex: number;
  kind?: 'intro' | 'scene' | 'outro';
  sectionLabel: string;
  status: 'pending' | 'rendering' | 'completed' | 'failed';
  segmentFilename: string;
  durationSec: number;
  error?: string;
}

export interface RenderJobView {
  id: string;
  project_id: string;
  status:
    | 'queued'
    | 'planning'
    | 'rendering'
    | 'concatenating'
    | 'finalizing'
    | 'completed'
    | 'failed'
    | 'cancelled';
  total_segments: number;
  completed_segments: number;
  failed_segment_index: number;
  current_stage: string;
  burn_captions: boolean;
  ambient_bed: boolean;
  chunk_size: number;
  completedChunks: number[];
  segmentStates: RenderSegmentState[];
  timeline: Partial<ProjectTimeline>;
  last_error: string;
  cancel_requested: boolean;
  started_at: string;
  completed_at: string;
  created_at: string;
  updated_at: string;
}

export interface ProviderStatusInfo {
  id: string;
  label: string;
  kind: 'visual' | 'audio';
  available: boolean;
  requiresPaidApproval: boolean;
  paidApproved: boolean;
  credentialsConfigured: boolean;
  estimatedCostPerUnitUsd: number;
  provenanceLabel: string;
  statusMessage: string;
}

export interface AssetProviderRunRecord {
  id: string;
  project_id: string;
  scene_id: string;
  provider: string;
  asset_kind: string;
  status: string;
  asset_path: string;
  estimated_cost_usd: number;
  actual_cost_usd: number;
  provenance: string;
  license_info: string;
  error_message: string;
  retry_count: number;
  created_at: string;
}

export interface ScriptVersionSummary {
  id: string;
  project_id: string;
  version_number: number;
  source: string;
  format: string;
  target_duration_sec: number;
  tone: string;
  sceneCount?: number;
  created_at: string;
}

export interface ThumbnailVariant {
  id: string;
  headline: string;
  sublabel: string;
  badgeText: string;
  primaryColor: string;
  backgroundColor: string;
  compositionStyle: string;
  imagePath?: string;
}

export interface SeoMetadata {
  title: string;
  description: string;
  tags: string[];
  hashtags: string[];
  categoryId: string;
  defaultLanguage: string;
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
  probe: {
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
  } | null;
  loudnessLufs: number | null;
  checks: QaCheckItem[];
}

export interface UploadJob {
  id: string;
  project_id: string;
  project_title?: string;
  project_niche?: string;
  project_thumbnail?: string;
  idempotency_key: string;
  youtube_video_id: string;
  resumable_session_uri: string;
  bytes_uploaded: number;
  total_bytes: number;
  visibility: string;
  publish_at: string;
  publish_approved: number;
  thumbnail_uploaded: number;
  status: string;
  retry_count: number;
  last_error: string;
  created_at: string;
  updated_at: string;
}

export interface VideoProject {
  id: string;
  title: string;
  niche: string;
  topic: string;
  hook: string;
  angle: string;
  format: string;
  voice_name: string;
  voice_style: string;
  visual_style?: VisualStyleId;
  productionConfig?: ProductionConfig;
  timeline?: Partial<ProjectTimeline>;
  custom_audio_path?: string;
  status: string;
  script: ScriptScene[];
  seo: Partial<SeoMetadata>;
  qa: Partial<QaReport>;
  thumbnailVariants: ThumbnailVariant[];
  selected_thumbnail_index: number;
  thumbnail_path: string;
  video_path: string;
  video_hash: string;
  duration_sec: number;
  approvedForUpload: boolean;
  approved_at: string;
  created_at: string;
  updated_at: string;
  scriptVersionCount?: number;
  latestUpload?: UploadJob | null;
}

export interface YouTubeChannelSummary {
  channel_id: string;
  channel_title: string;
  channel_handle: string;
  channel_thumbnail: string;
  subscriber_count: number;
  video_count: number;
  view_count: number;
  token_expiry: number;
  scopes: string;
  updated_at: string;
  tokenEncrypted?: boolean;
  needsReconnect?: boolean;
  tokenError?: string;
}

export interface QuotaStatus {
  dateKey: string;
  unitsUsed: number;
  dailyLimit: number;
  remaining: number;
  operations: Array<{ operation: string; units: number; at: string }>;
}

export interface YouTubeStatusResponse {
  oauthConfigured: boolean;
  tokenEncryptionConfigured?: boolean;
  callbacks: {
    activeRedirectUri: string;
    devUrl: string;
    sharedUrl: string | null;
  };
  channel: YouTubeChannelSummary | null;
  quota: QuotaStatus;
}

export interface AnalyticsResponse {
  connected: boolean;
  channel: YouTubeChannelSummary | null;
  daily: Array<{
    date: string;
    views: number;
    estimatedMinutesWatched: number;
    averageViewDuration: number;
    likes: number;
    comments: number;
    subscribersGained: number;
  }>;
  recentVideos: Array<{
    videoId: string;
    title: string;
    publishedAt: string;
    thumbnailUrl: string;
    privacyStatus: string;
    views: number;
    likes: number;
    comments: number;
  }>;
}

export interface JobLog {
  id: number;
  project_id: string;
  level: string;
  stage: string;
  message: string;
  created_at: string;
}

export interface StudioSettings {
  defaultVoiceName: string;
  defaultVoiceStyle: string;
  defaultFormat: ScriptFormat;
  defaultDurationSec: number;
  defaultTone: string;
  defaultBurnCaptions: boolean;
  defaultAmbientBed: boolean;
  defaultVisibility: 'private' | 'unlisted';
  defaultVisualStyle?: VisualStyleId;
  allowPaidImageProvider?: boolean;
  allowPaidVideoProvider?: boolean;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  authConfigured: boolean;
  authMode: 'env' | 'database' | 'unconfigured';
  token?: string;
  expiresAt?: number;
}

export interface SettingsResponse {
  settings: StudioSettings;
  providers: {
    geminiConfigured: boolean;
    youtubeOAuthConfigured: boolean;
    tokenEncryptionConfigured?: boolean;
    authConfigured?: boolean;
    authMode?: 'env' | 'database' | 'unconfigured';
    channelConnected: boolean;
    ffmpegAvailable: boolean;
    ffprobeAvailable: boolean;
    callbacks: {
      activeRedirectUri: string;
      devUrl: string;
      sharedUrl: string | null;
    };
    registry?: ProviderStatusInfo[];
  };
  visualStyles?: VisualStylePreset[];
}
