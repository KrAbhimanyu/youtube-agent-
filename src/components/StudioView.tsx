import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  FileText,
  Film,
  History,
  Image as ImageIcon,
  Loader2,
  Mic,
  Music,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { ApiError, apiRequest, downloadAuthenticatedFile, formatDuration } from '../api';
import type {
  ColorGradePreset,
  ProductionConfig,
  ProviderStatusInfo,
  RenderJobView,
  ScriptFormat,
  ScriptScene,
  ScriptVersionSummary,
  SeoMetadata,
  ShotType,
  StudioSettings,
  TransitionType,
  VideoProject,
  VisualStyleId,
} from '../types';

interface StudioViewProps {
  projects: VideoProject[];
  activeProject: VideoProject | null;
  defaultSettings: StudioSettings | null;
  onSelectProject: (project: VideoProject) => void;
  onProjectUpdated: (project: VideoProject) => void;
  onProjectCreated: (project: VideoProject) => void;
  onProjectDeleted: (id: string) => void;
  onGoToPreview: () => void;
}

const VOICES = [
  { id: 'Charon', label: 'Charon — Deep Documentary' },
  { id: 'Kore', label: 'Kore — Crisp Editorial' },
  { id: 'Puck', label: 'Puck — Energetic Host' },
  { id: 'Fenrir', label: 'Fenrir — Authoritative' },
  { id: 'Zephyr', label: 'Zephyr — Warm Explainer' },
];

const FORMATS: Array<{ id: ScriptFormat; label: string }> = [
  { id: 'educational', label: 'Educational' },
  { id: 'tutorial', label: 'Tutorial' },
  { id: 'storytelling', label: 'Storytelling' },
  { id: 'documentary', label: 'Documentary' },
  { id: 'entertainment', label: 'Entertainment' },
];

const VISUAL_STYLES: Array<{ id: VisualStyleId; label: string }> = [
  { id: 'cinematic_documentary', label: 'Cinematic Documentary' },
  { id: 'photorealistic', label: 'Photorealistic Film' },
  { id: 'anime_inspired', label: 'Anime-Inspired Stylized' },
  { id: 'educational_motion_graphics', label: 'Educational Motion Graphics' },
  { id: 'minimalist_editorial', label: 'Minimalist Editorial' },
  { id: 'historical_illustration', label: 'Historical Illustration' },
];

const COLOR_GRADES: Array<{ id: ColorGradePreset; label: string }> = [
  { id: 'auto', label: 'Auto (Match Visual Style)' },
  { id: 'none', label: 'None (Neutral Pass-Through)' },
  { id: 'cinematic_warm', label: 'Cinematic Warm Teal & Amber' },
  { id: 'cool_documentary', label: 'Cool Documentary Steel' },
  { id: 'high_contrast', label: 'High Contrast Editorial' },
  { id: 'archival_sepia', label: 'Archival Sepia' },
];

const SHOT_TYPES: ShotType[] = ['wide', 'medium', 'close_up', 'detail', 'aerial', 'isometric', 'diagram'];
const TRANSITION_TYPES: TransitionType[] = ['crossfade', 'dip_black', 'wipe_left', 'slide_up', 'cut'];
const OVERLAY_EFFECTS: Array<{ id: NonNullable<ScriptScene['overlayEffect']>; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'vignette', label: 'Vignette' },
  { id: 'grid', label: 'Editorial Grid' },
  { id: 'film_grain', label: 'Film Grain' },
  { id: 'light_leak', label: 'Warm Light Leak' },
];

const DURATION_PRESETS = [
  { value: 0, label: 'Auto (Script-Driven)' },
  { value: 60, label: '~1 min (60s)' },
  { value: 180, label: '~3 min (180s)' },
  { value: 600, label: '~10 min (600s)' },
  { value: 1800, label: '~30 min (1800s)' },
  { value: 3600, label: '~60 min (3600s)' },
  { value: 7200, label: '~2 hr (7200s)' },
  { value: 28800, label: '~8 hr (28800s)' },
];

function computeEstimatedScenePlan(durationSec: number, format: string, chunkSize: number): string {
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    const defaultScenes = format === 'documentary' ? 8 : 6;
    return `Auto (~${defaultScenes} scenes)`;
  }
  const secPerScene = format === 'documentary' || format === 'storytelling' ? 35 : 24;
  const estScenes = Math.max(2, Math.round(durationSec / secPerScene));
  const safeChunkSize = Math.max(2, chunkSize || 12);
  const estChunks = Math.max(1, Math.ceil(estScenes / safeChunkSize));
  return `Est. ~${estScenes} scenes · ${estChunks} chunk${estChunks === 1 ? '' : 's'}`;
}

function getNormalizedConfig(project: VideoProject | null): ProductionConfig {
  const style = project?.visual_style || project?.productionConfig?.visualStyle || 'cinematic_documentary';
  const cfg = project?.productionConfig;
  return {
    visualStyle: style,
    colorGrade: cfg?.colorGrade || 'auto',
    filmGrain: cfg?.filmGrain ?? true,
    grainIntensity: cfg?.grainIntensity ?? 4,
    introCard: cfg?.introCard ?? false,
    outroCard: cfg?.outroCard ?? false,
    introDurationSec: cfg?.introDurationSec ?? 2.2,
    outroDurationSec: cfg?.outroDurationSec ?? 2.8,
    captionConfig: {
      position: cfg?.captionConfig?.position || 'auto_avoid_lower_third',
      fontName: cfg?.captionConfig?.fontName || 'Noto Sans',
      fontSize: cfg?.captionConfig?.fontSize ?? 42,
      primaryColor: cfg?.captionConfig?.primaryColor || '#FFFFFF',
      highlightColor: cfg?.captionConfig?.highlightColor || '#F59E0B',
      backgroundOpacity: cfg?.captionConfig?.backgroundOpacity ?? 0.72,
      highlightKeywords: cfg?.captionConfig?.highlightKeywords ?? true,
    },
    audioMixConfig: {
      duckingEnabled: cfg?.audioMixConfig?.duckingEnabled ?? true,
      musicVolume: cfg?.audioMixConfig?.musicVolume ?? 0.16,
      transitionSfxEnabled: cfg?.audioMixConfig?.transitionSfxEnabled ?? true,
      transitionSfxGain: cfg?.audioMixConfig?.transitionSfxGain ?? 0.12,
      sentencePauseMs: cfg?.audioMixConfig?.sentencePauseMs ?? 180,
      paragraphPauseMs: cfg?.audioMixConfig?.paragraphPauseMs ?? 360,
    },
    chunkSize: cfg?.chunkSize ?? 12,
  };
}

function isRenderJobActive(job: RenderJobView | null): boolean {
  if (!job) return false;
  return ['queued', 'planning', 'rendering', 'concatenating', 'finalizing'].includes(job.status);
}

export const StudioView: React.FC<StudioViewProps> = ({
  projects,
  activeProject,
  defaultSettings,
  onSelectProject,
  onProjectUpdated,
  onProjectCreated,
  onProjectDeleted,
  onGoToPreview,
}) => {
  const [showNewForm, setShowNewForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newNiche, setNewNiche] = useState('');
  const [newAngle, setNewAngle] = useState('');
  const [newFormat, setNewFormat] = useState<ScriptFormat>('educational');

  const [targetDuration, setTargetDuration] = useState(0);
  const [tone, setTone] = useState('Analytical, authoritative, clear YouTube storytelling');
  const [burnCaptions, setBurnCaptions] = useState(true);
  const [ambientBed, setAmbientBed] = useState(true);

  const [versions, setVersions] = useState<ScriptVersionSummary[]>([]);
  const [providers, setProviders] = useState<ProviderStatusInfo[]>([]);
  const [activeRenderJob, setActiveRenderJob] = useState<RenderJobView | null>(null);
  const [expandedSpecs, setExpandedSpecs] = useState<Record<string, boolean>>({});
  const [showAdvancedConfig, setShowAdvancedConfig] = useState(false);
  const [confirmGeminiSceneKey, setConfirmGeminiSceneKey] = useState<string | null>(null);
  const [downloadingSub, setDownloadingSub] = useState<string | null>(null);

  const [busyStage, setBusyStage] = useState<string | null>(null);
  const [busySceneAudioKey, setBusySceneAudioKey] = useState<string | null>(null);
  const [busySceneVisualKey, setBusySceneVisualKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (defaultSettings) {
      setTargetDuration(defaultSettings.defaultDurationSec);
      setTone(defaultSettings.defaultTone);
      setBurnCaptions(defaultSettings.defaultBurnCaptions);
      setAmbientBed(defaultSettings.defaultAmbientBed);
      setNewFormat(defaultSettings.defaultFormat);
    }
  }, [defaultSettings]);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiRequest<{ providers: ProviderStatusInfo[] }>('/api/providers');
        setProviders(res.providers || []);
      } catch {
        setProviders([]);
      }
    })();
  }, []);

  const loadVersions = async (projectId: string) => {
    try {
      const res = await apiRequest<{ versions: ScriptVersionSummary[] }>(
        `/api/projects/${projectId}/versions`
      );
      setVersions(res.versions);
    } catch {
      setVersions([]);
    }
  };

  const loadLatestRenderJobs = async (projectId: string) => {
    try {
      const res = await apiRequest<{ jobs: RenderJobView[] }>(
        `/api/projects/${projectId}/render-jobs`
      );
      setActiveRenderJob(res.jobs?.[0] ?? null);
    } catch {
      setActiveRenderJob(null);
    }
  };

  useEffect(() => {
    if (activeProject?.id) {
      loadVersions(activeProject.id);
      loadLatestRenderJobs(activeProject.id);
    } else {
      setVersions([]);
      setActiveRenderJob(null);
    }
  }, [activeProject?.id]);

  // Poll persisted render job ONLY while active
  useEffect(() => {
    if (!activeRenderJob || !isRenderJobActive(activeRenderJob)) return;
    const jobId = activeRenderJob.id;
    const projectId = activeRenderJob.project_id;
    const timer = window.setInterval(async () => {
      try {
        const res = await apiRequest<{ job: RenderJobView }>(`/api/render-jobs/${jobId}`);
        setActiveRenderJob(res.job);
        if (!isRenderJobActive(res.job)) {
          window.clearInterval(timer);
          if (res.job.status === 'completed') {
            const projRes = await apiRequest<{ project: VideoProject }>(`/api/projects/${projectId}`);
            onProjectUpdated(projRes.project);
            setNotice('Background chunked render finished and quality validation completed.');
          } else if (res.job.status === 'failed') {
            setError(res.job.last_error || 'Background render failed; completed segments preserved.');
          }
        }
      } catch {
        // Ignore transient poll errors; next tick retries
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [activeRenderJob?.id, activeRenderJob?.status]);

  const handleCreateCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newNiche.trim()) return;
    setError(null);
    setBusyStage('creating');
    try {
      const res = await apiRequest<{ project: VideoProject }>('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          title: newTitle.trim(),
          niche: newNiche.trim(),
          topic: newTitle.trim(),
          angle: newAngle.trim() || newTitle.trim(),
          format: newFormat,
        }),
      });
      setShowNewForm(false);
      setNewTitle('');
      setNewNiche('');
      setNewAngle('');
      onProjectCreated(res.project);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create project.');
    } finally {
      setBusyStage(null);
    }
  };

  const runAction = async (stage: string, fn: () => Promise<void>, successMessage: string) => {
    setError(null);
    setNotice(null);
    setBusyStage(stage);
    try {
      await fn();
      setNotice(successMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : `${stage} failed.`);
    } finally {
      setBusyStage(null);
    }
  };

  const handleGenerateScript = () => {
    if (!activeProject) return;
    const visualStyle = activeProject.visual_style || getNormalizedConfig(activeProject).visualStyle;
    runAction(
      'script',
      async () => {
        const res = await apiRequest<{ project: VideoProject; versionNumber?: number }>(
          `/api/projects/${activeProject.id}/script`,
          {
            method: 'POST',
            body: JSON.stringify({
              targetDurationSec: targetDuration,
              tone,
              format: activeProject.format,
              visualStyle,
            }),
          }
        );
        onProjectUpdated(res.project);
        await loadVersions(activeProject.id);
      },
      'Generated validated AI script, timeline plan, and 1920x1080 scene graphics.'
    );
  };

  const handleRestoreVersion = (versionId: string) => {
    if (!activeProject || !versionId) return;
    runAction(
      'restore',
      async () => {
        const res = await apiRequest<{ project: VideoProject }>(
          `/api/projects/${activeProject.id}/versions/${versionId}/restore`,
          { method: 'POST' }
        );
        onProjectUpdated(res.project);
      },
      'Restored previous valid script version.'
    );
  };

  const handleSaveEdits = () => {
    if (!activeProject) return;
    const cfg = getNormalizedConfig(activeProject);
    runAction(
      'save',
      async () => {
        const res = await apiRequest<{ project: VideoProject }>(
          `/api/projects/${activeProject.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              title: activeProject.title,
              hook: activeProject.hook,
              angle: activeProject.angle,
              format: activeProject.format,
              voiceName: activeProject.voice_name,
              voiceStyle: activeProject.voice_style,
              visualStyle: cfg.visualStyle,
              productionConfig: cfg,
              script: activeProject.script,
              seo: activeProject.seo,
              selectedThumbnailIndex: activeProject.selected_thumbnail_index,
              saveVersionSnapshot: true,
            }),
          }
        );
        onProjectUpdated(res.project);
        await loadVersions(activeProject.id);
      },
      'Saved script, visual production config, voice, and SEO edits.'
    );
  };

  const handleRegenerateVisuals = () => {
    if (!activeProject) return;
    const cfg = getNormalizedConfig(activeProject);
    runAction(
      'visuals',
      async () => {
        await apiRequest(`/api/projects/${activeProject.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            script: activeProject.script,
            visualStyle: cfg.visualStyle,
            productionConfig: cfg,
          }),
        });
        const res = await apiRequest<{ project: VideoProject }>(
          `/api/projects/${activeProject.id}/visuals`,
          {
            method: 'POST',
            body: JSON.stringify({
              visualStyle: cfg.visualStyle,
              provider: 'procedural_vector',
            }),
          }
        );
        onProjectUpdated(res.project);
      },
      `Regenerated 1920x1080 scene frames (${cfg.visualStyle.replace(/_/g, ' ')}).`
    );
  };

  const handleRefreshSceneVisual = async (
    idx: number,
    provider = 'procedural_vector',
    explicitPaidPermission = false
  ) => {
    if (!activeProject) return;
    const scene = activeProject.script[idx];
    if (!scene) return;
    const sceneRef = scene.sceneId || String(idx);
    const cfg = getNormalizedConfig(activeProject);
    setError(null);
    setNotice(null);
    setBusySceneVisualKey(sceneRef);
    try {
      await apiRequest(`/api/projects/${activeProject.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          script: activeProject.script,
          visualStyle: cfg.visualStyle,
          productionConfig: cfg,
        }),
      });
      const res = await apiRequest<{ project: VideoProject }>(
        `/api/projects/${activeProject.id}/scenes/${encodeURIComponent(sceneRef)}/visual`,
        {
          method: 'POST',
          body: JSON.stringify({
            visualStyle: cfg.visualStyle,
            provider,
            explicitPaidPermission,
          }),
        }
      );
      onProjectUpdated(res.project);
      setNotice(`Refreshed Scene ${idx + 1} visual frame via ${provider.replace(/_/g, ' ')}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Scene ${idx + 1} visual refresh failed.`);
    } finally {
      setBusySceneVisualKey(null);
    }
  };

  const handleRecalculateTimeline = () => {
    if (!activeProject) return;
    const cfg = getNormalizedConfig(activeProject);
    runAction(
      'timeline',
      async () => {
        await apiRequest(`/api/projects/${activeProject.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            script: activeProject.script,
            visualStyle: cfg.visualStyle,
            productionConfig: cfg,
          }),
        });
        const res = await apiRequest<{ project: VideoProject }>(
          `/api/projects/${activeProject.id}/timeline`,
          {
            method: 'POST',
            body: JSON.stringify({
              visualStyle: cfg.visualStyle,
              productionConfig: cfg,
            }),
          }
        );
        onProjectUpdated(res.project);
      },
      'Updated timeline chunks, lower-third collision windows, and caption exports.'
    );
  };

  const handleDownloadSubtitle = async (fmt: 'srt' | 'vtt' | 'ass') => {
    if (!activeProject) return;
    setError(null);
    setDownloadingSub(fmt);
    try {
      await downloadAuthenticatedFile(
        `/api/projects/${activeProject.id}/subtitles/${fmt}`,
        `subtitles_${activeProject.id}.${fmt}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to download .${fmt} subtitles.`);
    } finally {
      setDownloadingSub(null);
    }
  };

  const handleCustomAudioUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!activeProject || !e.target.files?.[0]) return;
    const file = e.target.files[0];
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      runAction(
        'custom_audio',
        async () => {
          const res = await apiRequest<{ project: VideoProject }>(
            `/api/projects/${activeProject.id}/custom-audio`,
            {
              method: 'POST',
              body: JSON.stringify({
                dataUrl: reader.result,
                licenseNote: `Uploaded track: ${file.name}`,
              }),
            }
          );
          onProjectUpdated(res.project);
        },
        `Normalized and attached licensed background audio track "${file.name}".`
      );
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleClearCustomAudio = () => {
    if (!activeProject) return;
    runAction(
      'custom_audio',
      async () => {
        const res = await apiRequest<{ project: VideoProject }>(
          `/api/projects/${activeProject.id}/custom-audio`,
          { method: 'POST', body: JSON.stringify({ clear: true }) }
        );
        onProjectUpdated(res.project);
      },
      'Removed custom background audio track; using subtle procedural ambient bed when enabled.'
    );
  };

  const runVoiceoversRequest = (onlyFailed: boolean) => {
    if (!activeProject) return;
    runAction(
      onlyFailed ? 'voiceovers_retry' : 'voiceovers',
      async () => {
        await apiRequest(`/api/projects/${activeProject.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            script: activeProject.script,
            voiceName: activeProject.voice_name,
            voiceStyle: activeProject.voice_style,
          }),
        });
        try {
          const res = await apiRequest<{ project: VideoProject }>(
            `/api/projects/${activeProject.id}/voiceovers`,
            {
              method: 'POST',
              body: JSON.stringify({
                voiceName: activeProject.voice_name,
                voiceStyle: activeProject.voice_style,
                onlyFailed,
              }),
            }
          );
          onProjectUpdated(res.project);
        } catch (err) {
          if (
            err instanceof ApiError &&
            err.data &&
            typeof err.data === 'object' &&
            'project' in err.data &&
            (err.data as { project?: VideoProject }).project
          ) {
            onProjectUpdated((err.data as { project: VideoProject }).project);
          }
          throw err;
        }
      },
      onlyFailed
        ? 'Completed remaining voiceover tracks without regenerating ready scenes.'
        : 'Synthesized and verified WAV voiceovers for all scenes.'
    );
  };

  const handleGenerateVoiceovers = () => runVoiceoversRequest(false);
  const handleRetryFailedVoiceovers = () => runVoiceoversRequest(true);

  const handleRegenerateSceneVoiceover = async (idx: number) => {
    if (!activeProject) return;
    const scene = activeProject.script[idx];
    if (!scene) return;
    const sceneRef = scene.sceneId || String(idx);
    setError(null);
    setNotice(null);
    setBusySceneAudioKey(sceneRef);
    try {
      const res = await apiRequest<{ project: VideoProject }>(
        `/api/projects/${activeProject.id}/scenes/${encodeURIComponent(sceneRef)}/voiceover`,
        {
          method: 'POST',
          body: JSON.stringify({
            narration: scene.narration,
            voiceName: activeProject.voice_name,
            voiceStyle: activeProject.voice_style,
          }),
        }
      );
      onProjectUpdated(res.project);
      setNotice(`Regenerated verified WAV voiceover for Scene ${idx + 1}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Scene ${idx + 1} voiceover failed.`);
    } finally {
      setBusySceneAudioKey(null);
    }
  };

  const handleGenerateThumbnails = () => {
    if (!activeProject) return;
    runAction(
      'thumbnails',
      async () => {
        const res = await apiRequest<{ project: VideoProject }>(
          `/api/projects/${activeProject.id}/thumbnails`,
          { method: 'POST' }
        );
        onProjectUpdated(res.project);
      },
      'Generated 3 high-CTR 1280x720 thumbnails.'
    );
  };

  const handleGenerateSeo = () => {
    if (!activeProject) return;
    runAction(
      'seo',
      async () => {
        const res = await apiRequest<{ project: VideoProject }>(
          `/api/projects/${activeProject.id}/seo`,
          { method: 'POST' }
        );
        onProjectUpdated(res.project);
      },
      'Generated YouTube SEO title, chapters, description, tags, and hashtags.'
    );
  };

  const handleRenderVideo = () => {
    if (!activeProject) return;
    const cfg = getNormalizedConfig(activeProject);
    runAction(
      'render',
      async () => {
        await apiRequest(`/api/projects/${activeProject.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            script: activeProject.script,
            seo: activeProject.seo,
            visualStyle: cfg.visualStyle,
            productionConfig: cfg,
          }),
        });
        const res = await apiRequest<{ project: VideoProject }>(
          `/api/projects/${activeProject.id}/render`,
          {
            method: 'POST',
            body: JSON.stringify({
              burnCaptions,
              ambientBed,
              visualStyle: cfg.visualStyle,
              productionConfig: cfg,
            }),
          }
        );
        onProjectUpdated(res.project);
      },
      'Rendered 1080p MP4 video and ran Stage 2 quality validation.'
    );
  };

  const handleStartChunkedRenderJob = () => {
    if (!activeProject) return;
    const cfg = getNormalizedConfig(activeProject);
    runAction(
      'render_job',
      async () => {
        await apiRequest(`/api/projects/${activeProject.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            script: activeProject.script,
            seo: activeProject.seo,
            visualStyle: cfg.visualStyle,
            productionConfig: cfg,
          }),
        });
        const res = await apiRequest<{ job: RenderJobView }>(
          `/api/projects/${activeProject.id}/render-jobs`,
          {
            method: 'POST',
            body: JSON.stringify({
              burnCaptions,
              ambientBed,
              visualStyle: cfg.visualStyle,
              productionConfig: cfg,
            }),
          }
        );
        setActiveRenderJob(res.job);
      },
      'Started persisted chunked render job. Completed segments are checkpointed on disk.'
    );
  };

  const handleResumeRenderJob = () => {
    if (!activeRenderJob) return;
    runAction(
      'resume_job',
      async () => {
        const res = await apiRequest<{ job: RenderJobView }>(
          `/api/render-jobs/${activeRenderJob.id}/resume`,
          { method: 'POST', body: JSON.stringify({}) }
        );
        setActiveRenderJob(res.job);
      },
      'Resumed render job from last persisted segment checkpoint.'
    );
  };

  const handleCancelRenderJob = () => {
    if (!activeRenderJob) return;
    runAction(
      'cancel_job',
      async () => {
        const res = await apiRequest<{ job: RenderJobView }>(
          `/api/render-jobs/${activeRenderJob.id}/cancel`,
          { method: 'POST', body: JSON.stringify({}) }
        );
        setActiveRenderJob(res.job);
      },
      'Cancellation requested; completed segments stay preserved for resume.'
    );
  };

  const handleRunFullPipeline = () => {
    if (!activeProject) return;
    const cfg = getNormalizedConfig(activeProject);
    runAction(
      'full_pipeline',
      async () => {
        let current = activeProject;
        if (!current.script.length) {
          const sRes = await apiRequest<{ project: VideoProject }>(
            `/api/projects/${current.id}/script`,
            {
              method: 'POST',
              body: JSON.stringify({
                targetDurationSec: targetDuration,
                tone,
                format: current.format,
                visualStyle: cfg.visualStyle,
              }),
            }
          );
          if (!sRes?.project?.id) {
            throw new Error('Script generation did not return a valid project.');
          }
          current = sRes.project;
          onProjectUpdated(current);
          await loadVersions(current.id);
        } else {
          const patchRes = await apiRequest<{ project: VideoProject }>(
            `/api/projects/${current.id}`,
            {
              method: 'PATCH',
              body: JSON.stringify({
                script: current.script,
                seo: current.seo,
                voiceName: current.voice_name,
                voiceStyle: current.voice_style,
                visualStyle: cfg.visualStyle,
                productionConfig: cfg,
              }),
            }
          );
          if (patchRes?.project?.id) {
            current = patchRes.project;
            onProjectUpdated(current);
          }
        }

        const vRes = await apiRequest<{ project: VideoProject }>(
          `/api/projects/${current.id}/voiceovers`,
          {
            method: 'POST',
            body: JSON.stringify({
              voiceName: current.voice_name,
              voiceStyle: current.voice_style,
            }),
          }
        );
        if (!vRes?.project?.id) {
          throw new Error('Voiceover synthesis did not return a valid project.');
        }
        current = vRes.project;
        onProjectUpdated(current);

        const tRes = await apiRequest<{ project: VideoProject }>(
          `/api/projects/${current.id}/thumbnails`,
          { method: 'POST' }
        );
        if (!tRes?.project?.id) {
          throw new Error('Thumbnail generation did not return a valid project.');
        }
        current = tRes.project;
        onProjectUpdated(current);

        if (!current.seo?.title?.trim() || !current.seo?.description?.trim()) {
          const seoRes = await apiRequest<{ project: VideoProject }>(
            `/api/projects/${current.id}/seo`,
            { method: 'POST' }
          );
          if (seoRes?.project?.id) {
            current = seoRes.project;
            onProjectUpdated(current);
          }
        }

        const rRes = await apiRequest<{ project: VideoProject }>(
          `/api/projects/${current.id}/render`,
          {
            method: 'POST',
            body: JSON.stringify({
              burnCaptions,
              ambientBed,
              visualStyle: cfg.visualStyle,
              productionConfig: cfg,
            }),
          }
        );
        if (!rRes?.project?.id) {
          throw new Error('Video render did not return a valid project.');
        }
        onProjectUpdated(rRes.project);
      },
      'Full automated production completed: script, voiceovers, thumbnails, SEO, 1080p MP4, and QA validation.'
    );
  };

  const handleCustomUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    kind: 'thumbnail' | 'scene',
    sceneIndex = 0
  ) => {
    if (!activeProject || !e.target.files?.[0]) return;
    const file = e.target.files[0];
    const sceneId = kind === 'scene' ? activeProject.script[sceneIndex]?.sceneId : undefined;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      runAction(
        'upload_asset',
        async () => {
          const res = await apiRequest<{ project: VideoProject }>(
            `/api/projects/${activeProject.id}/custom-asset`,
            {
              method: 'POST',
              body: JSON.stringify({ kind, sceneIndex, sceneId, dataUrl: reader.result }),
            }
          );
          onProjectUpdated(res.project);
        },
        kind === 'thumbnail'
          ? 'Uploaded and verified custom thumbnail.'
          : `Uploaded and normalized PNG visual for Scene ${sceneIndex + 1}.`
      );
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSelectThumbnail = async (idx: number) => {
    if (!activeProject) return;
    try {
      const res = await apiRequest<{ project: VideoProject }>(
        `/api/projects/${activeProject.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ selectedThumbnailIndex: idx }),
        }
      );
      onProjectUpdated(res.project);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to select thumbnail.');
    }
  };

  const handleDeleteProject = async () => {
    if (!activeProject) return;
    setBusyStage('deleting');
    try {
      await apiRequest(`/api/projects/${activeProject.id}`, { method: 'DELETE' });
      onProjectDeleted(activeProject.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete project.');
    } finally {
      setBusyStage(null);
    }
  };

  const updateScene = (idx: number, patch: Partial<ScriptScene>) => {
    if (!activeProject) return;
    const next = activeProject.script.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    onProjectUpdated({ ...activeProject, script: next });
  };

  const handleAddScene = () => {
    if (!activeProject) return;
    const nextIdx = activeProject.script.length;
    const clientSceneId = `sc_${(typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`)}`;
    const newScene: ScriptScene = {
      sceneId: clientSceneId,
      sceneIndex: nextIdx,
      sectionLabel: `Scene ${nextIdx + 1}`,
      narration: 'Add your voiceover narration for this scene here.',
      onScreenText: 'New Section Headline',
      visualConcept: 'Clean data visualization and editorial summary frame',
      graphicType: 'concept_diagram',
      statHighlight: 'Key Insight',
      bulletPoints: ['Supporting point'],
      cameraMotion: 'zoom_in',
      accentColor: '#EF4444',
      voiceStatus: 'pending',
    };
    onProjectUpdated({ ...activeProject, script: [...activeProject.script, newScene] });
  };

  const handleMoveScene = (idx: number, dir: -1 | 1) => {
    if (!activeProject) return;
    const target = idx + dir;
    if (target < 0 || target >= activeProject.script.length) return;
    const arr = [...activeProject.script];
    const [item] = arr.splice(idx, 1);
    arr.splice(target, 0, item);
    onProjectUpdated({
      ...activeProject,
      script: arr.map((s, i) => ({ ...s, sceneIndex: i })),
    });
  };

  const handleDeleteScene = (idx: number) => {
    if (!activeProject || activeProject.script.length <= 1) return;
    const arr = activeProject.script
      .filter((_, i) => i !== idx)
      .map((s, i) => ({ ...s, sceneIndex: i }));
    onProjectUpdated({ ...activeProject, script: arr });
  };

  const updateProductionConfig = (
    patch: Partial<ProductionConfig>,
    visualStyleOverride?: VisualStyleId
  ) => {
    if (!activeProject) return;
    const current = getNormalizedConfig(activeProject);
    const nextConfig: ProductionConfig = {
      ...current,
      ...patch,
      visualStyle: visualStyleOverride ?? patch.visualStyle ?? current.visualStyle,
      captionConfig: {
        ...current.captionConfig,
        ...(patch.captionConfig || {}),
      },
      audioMixConfig: {
        ...current.audioMixConfig,
        ...(patch.audioMixConfig || {}),
      },
    };
    onProjectUpdated({
      ...activeProject,
      visual_style: nextConfig.visualStyle,
      productionConfig: nextConfig,
    });
  };

  const updateSeo = (patch: Partial<SeoMetadata>) => {
    if (!activeProject) return;
    onProjectUpdated({ ...activeProject, seo: { ...activeProject.seo, ...patch } });
  };

  const currentProdConfig = getNormalizedConfig(activeProject);
  const isPresetDuration = DURATION_PRESETS.some((p) => p.value === targetDuration);
  const pexelsReady = Boolean(providers.find((p) => p.id === 'pexels_stock')?.available);
  const pixabayReady = Boolean(providers.find((p) => p.id === 'pixabay_stock')?.available);
  const geminiImageReady = Boolean(providers.find((p) => p.id === 'gemini_image')?.available);
  const estimatedSceneLabel = computeEstimatedScenePlan(
    targetDuration,
    activeProject?.format || 'educational',
    currentProdConfig.chunkSize
  );

  const seoTagsStr = (activeProject?.seo?.tags || []).join(', ');
  const seoHashtagsStr = (activeProject?.seo?.hashtags || []).join(' ');
  const tagsCharLen = (activeProject?.seo?.tags || []).join(',').length;

  return (
    <div className="space-y-6">
      {/* Project Switcher & New Project Bar */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="project-select" className="text-xs font-medium text-slate-600">
              Active Project
            </label>
            <select
              id="project-select"
              value={activeProject?.id ?? ''}
              onChange={(e) => {
                const found = projects.find((p) => p.id === e.target.value);
                if (found) onSelectProject(found);
              }}
              className="min-w-[260px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 focus:border-slate-900 focus:outline-none"
            >
              {projects.length === 0 && <option value="">No projects yet</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title} ({p.status.replace(/_/g, ' ')})
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setShowNewForm((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              New Project
            </button>
          </div>

          {activeProject && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleRunFullPipeline}
                disabled={Boolean(busyStage)}
                className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {busyStage === 'full_pipeline' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wand2 className="h-3.5 w-3.5" />
                )}
                Auto-Produce Full Video
              </button>

              {activeProject.video_path && (
                <button
                  type="button"
                  onClick={onGoToPreview}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5" />
                  Preview &amp; Approve
                </button>
              )}

              <button
                type="button"
                onClick={handleDeleteProject}
                disabled={Boolean(busyStage)}
                title="Delete project"
                className="inline-flex items-center justify-center rounded-lg border border-slate-200 p-2 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-700 cursor-pointer"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>

        {showNewForm && (
          <form
            onSubmit={handleCreateCustom}
            className="mt-5 grid grid-cols-1 gap-3 border-t border-slate-100 pt-5 md:grid-cols-12"
          >
            <div className="md:col-span-4">
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Video Title"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                required
              />
            </div>
            <div className="md:col-span-2">
              <input
                type="text"
                value={newNiche}
                onChange={(e) => setNewNiche(e.target.value)}
                placeholder="Niche (e.g. Tech)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                required
              />
            </div>
            <div className="md:col-span-2">
              <select
                value={newFormat}
                onChange={(e) => setNewFormat(e.target.value as ScriptFormat)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {FORMATS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-2">
              <input
                type="text"
                value={newAngle}
                onChange={(e) => setNewAngle(e.target.value)}
                placeholder="Content Angle / Thesis"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={busyStage === 'creating'}
                className="w-full rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 cursor-pointer"
              >
                Create
              </button>
            </div>
          </form>
        )}

        {error && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        )}
        {notice && (
          <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {notice}
          </div>
        )}
      </section>

      {!activeProject ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
          <Film className="mx-auto h-8 w-8 text-slate-400" />
          <h3 className="mt-3 text-base font-semibold text-slate-900">
            Create or Select a Video Project
          </h3>
          <p className="mt-1 text-sm text-slate-600 max-w-md mx-auto">
            Start from Research &amp; Ideas or click New Project above to script, voice, render, and validate a video.
          </p>
        </div>
      ) : (
        <>
          {/* Step 1 & 2: Script, Scene Storyboard & Voiceover Controls */}
          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  01. Script, Scene Visuals &amp; AI Voiceover
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                  {activeProject.script.length} scenes · Format: {activeProject.format} · Voice:{' '}
                  {activeProject.voice_name} ·{' '}
                  {activeProject.duration_sec > 0
                    ? `Rendered ${activeProject.duration_sec.toFixed(1)}s`
                    : 'Not rendered yet'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={activeProject.format}
                  onChange={(e) =>
                    onProjectUpdated({ ...activeProject, format: e.target.value })
                  }
                  aria-label="Script Format"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800"
                >
                  {FORMATS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>

                <select
                  value={isPresetDuration ? targetDuration : -1}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (val >= 0) setTargetDuration(val);
                  }}
                  aria-label="Target Duration"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800"
                >
                  {DURATION_PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                  {!isPresetDuration && <option value={-1}>Custom ({targetDuration}s)</option>}
                </select>

                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={0}
                    step={30}
                    value={targetDuration}
                    onChange={(e) => {
                      const num = Number(e.target.value);
                      if (Number.isFinite(num)) {
                        setTargetDuration(Math.max(0, Math.round(num)));
                      }
                    }}
                    title="Target runtime in seconds (0 = Auto / Script-Driven, or >= 15s unbounded)"
                    aria-label="Custom duration seconds"
                    className="w-24 rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-mono tabular-nums text-slate-800"
                  />
                  <span
                    className="text-[11px] font-mono tabular-nums text-slate-500 whitespace-nowrap hidden xl:inline"
                    title="Estimated scene & render chunk count for target duration"
                  >
                    {estimatedSceneLabel}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleGenerateScript}
                  disabled={Boolean(busyStage)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {busyStage === 'script' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {activeProject.script.length ? 'Regenerate Script' : 'Generate Script'}
                </button>

                {activeProject.script.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={handleSaveEdits}
                      disabled={Boolean(busyStage)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Save className="h-3.5 w-3.5" />
                      Save Edits
                    </button>

                    <button
                      type="button"
                      onClick={handleRegenerateVisuals}
                      disabled={Boolean(busyStage)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Refresh Frames
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Script Tone, Hook & Version Restore Row */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="lg:col-span-5">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Script Narrative Tone
                </label>
                <input
                  type="text"
                  value={tone}
                  onChange={(e) => setTone(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div className="lg:col-span-4">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Opening Hook
                </label>
                <input
                  type="text"
                  value={activeProject.hook || ''}
                  onChange={(e) =>
                    onProjectUpdated({ ...activeProject, hook: e.target.value })
                  }
                  placeholder="First 5-second viewer hook..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div className="lg:col-span-3">
                <label className="flex items-center gap-1 text-xs font-medium text-slate-700 mb-1">
                  <History className="h-3 w-3" />
                  Script Version History ({versions.length})
                </label>
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value) handleRestoreVersion(e.target.value);
                  }}
                  disabled={versions.length === 0 || Boolean(busyStage)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 disabled:opacity-50"
                >
                  <option value="">
                    {versions.length === 0 ? 'No saved versions yet' : 'Restore previous valid version...'}
                  </option>
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.version_number} ({v.source}, {v.format}) ·{' '}
                      {new Date(v.created_at).toLocaleTimeString()}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Voiceover Bar */}
            <div className="grid grid-cols-1 gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4 lg:grid-cols-12">
              <div className="lg:col-span-4">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Narrator Voice (Gemini TTS)
                </label>
                <select
                  value={activeProject.voice_name}
                  onChange={(e) =>
                    onProjectUpdated({ ...activeProject, voice_name: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                >
                  {VOICES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="lg:col-span-5">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Voice Delivery Style
                </label>
                <input
                  type="text"
                  value={activeProject.voice_style}
                  onChange={(e) =>
                    onProjectUpdated({ ...activeProject, voice_style: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                />
              </div>
              <div className="flex flex-wrap items-end gap-2 lg:col-span-3">
                <button
                  type="button"
                  onClick={handleGenerateVoiceovers}
                  disabled={Boolean(busyStage) || activeProject.script.length === 0}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {busyStage === 'voiceovers' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Mic className="h-3.5 w-3.5" />
                  )}
                  Generate All Voiceovers
                </button>
                {activeProject.script.some((s) => s.voiceStatus === 'ready') &&
                  activeProject.script.some((s) => s.voiceStatus !== 'ready') && (
                    <button
                      type="button"
                      onClick={handleRetryFailedVoiceovers}
                      disabled={Boolean(busyStage)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {busyStage === 'voiceovers_retry' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      Retry Remaining Scenes
                    </button>
                  )}
              </div>
            </div>

            {/* Cinematic Visual Direction, Captions & Audio Mix Bar */}
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
                <div className="flex items-center gap-2">
                  <Sliders className="h-4 w-4 text-slate-700" />
                  <span className="text-xs font-semibold text-slate-900">
                    Cinematic Style, Color Grade, Captions &amp; Sound Mix
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleRecalculateTimeline}
                    disabled={Boolean(busyStage)}
                    className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                  >
                    {busyStage === 'timeline' ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3 w-3" />
                    )}
                    Save Config &amp; Rebuild Timeline
                  </button>
                  {activeProject.script.length > 0 &&
                    (['srt', 'vtt', 'ass'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => handleDownloadSubtitle(fmt)}
                        disabled={Boolean(downloadingSub)}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-mono uppercase text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        <Download className="h-3 w-3" />
                        .{fmt}
                      </button>
                    ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Visual Style Preset
                  </label>
                  <select
                    value={currentProdConfig.visualStyle}
                    onChange={(e) => {
                      const st = e.target.value as VisualStyleId;
                      updateProductionConfig({ visualStyle: st }, st);
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                  >
                    {VISUAL_STYLES.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Color Grading Look
                  </label>
                  <select
                    value={currentProdConfig.colorGrade}
                    onChange={(e) =>
                      updateProductionConfig({ colorGrade: e.target.value as ColorGradePreset })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                  >
                    {COLOR_GRADES.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Caption Placement
                  </label>
                  <select
                    value={currentProdConfig.captionConfig.position}
                    onChange={(e) =>
                      updateProductionConfig({
                        captionConfig: {
                          ...currentProdConfig.captionConfig,
                          position: e.target.value as ProductionConfig['captionConfig']['position'],
                        },
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                  >
                    <option value="auto_avoid_lower_third">Auto (Avoid Lower Thirds)</option>
                    <option value="bottom_safe">Bottom Safe Margin</option>
                    <option value="top">Top Overlay</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Music Bed Level ({Math.round(currentProdConfig.audioMixConfig.musicVolume * 100)}%)
                  </label>
                  <input
                    type="range"
                    min={0.04}
                    max={0.25}
                    step={0.01}
                    value={currentProdConfig.audioMixConfig.musicVolume}
                    onChange={(e) =>
                      updateProductionConfig({
                        audioMixConfig: {
                          ...currentProdConfig.audioMixConfig,
                          musicVolume: Number(e.target.value),
                        },
                      })
                    }
                    className="w-full mt-1.5"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
                <div className="flex flex-wrap items-center gap-4">
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={currentProdConfig.filmGrain}
                      onChange={(e) => updateProductionConfig({ filmGrain: e.target.checked })}
                      className="rounded border-slate-300"
                    />
                    Subtle Film Grain
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={currentProdConfig.introCard}
                      onChange={(e) => updateProductionConfig({ introCard: e.target.checked })}
                      className="rounded border-slate-300"
                    />
                    Title Card
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={currentProdConfig.outroCard}
                      onChange={(e) => updateProductionConfig({ outroCard: e.target.checked })}
                      className="rounded border-slate-300"
                    />
                    End Card
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={currentProdConfig.audioMixConfig.duckingEnabled}
                      onChange={(e) =>
                        updateProductionConfig({
                          audioMixConfig: {
                            ...currentProdConfig.audioMixConfig,
                            duckingEnabled: e.target.checked,
                          },
                        })
                      }
                      className="rounded border-slate-300"
                    />
                    Voiceover Auto-Ducking
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={currentProdConfig.audioMixConfig.transitionSfxEnabled}
                      onChange={(e) =>
                        updateProductionConfig({
                          audioMixConfig: {
                            ...currentProdConfig.audioMixConfig,
                            transitionSfxEnabled: e.target.checked,
                          },
                        })
                      }
                      className="rounded border-slate-300"
                    />
                    Transition SFX
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedConfig((v) => !v)}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    {showAdvancedConfig
                      ? 'Hide Advanced Timing & Captions'
                      : 'Advanced Timing, Captions & Audio Mix'}
                  </button>
                  <label className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer">
                    <Music className="h-3.5 w-3.5" />
                    {activeProject.custom_audio_path ? 'Replace Music Track (MP3/WAV)' : 'Upload Licensed Music (MP3/WAV)'}
                    <input
                      type="file"
                      accept="audio/mpeg,audio/mp3,audio/wav,.mp3,.wav"
                      className="hidden"
                      onChange={handleCustomAudioUpload}
                    />
                  </label>
                  {activeProject.custom_audio_path && (
                    <button
                      type="button"
                      onClick={handleClearCustomAudio}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-600 hover:text-red-700 cursor-pointer"
                    >
                      Clear Track
                    </button>
                  )}
                </div>
              </div>

              {showAdvancedConfig && (
                <div className="grid grid-cols-1 gap-3 border-t border-slate-200 pt-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Grain Intensity (0-12)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={12}
                      value={currentProdConfig.grainIntensity}
                      onChange={(e) =>
                        updateProductionConfig({
                          grainIntensity: Math.min(12, Math.max(0, Number(e.target.value) || 0)),
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Intro Card (sec)
                    </label>
                    <input
                      type="number"
                      min={1.2}
                      max={6}
                      step={0.2}
                      disabled={!currentProdConfig.introCard}
                      value={currentProdConfig.introDurationSec}
                      onChange={(e) =>
                        updateProductionConfig({
                          introDurationSec: Math.min(6, Math.max(1.2, Number(e.target.value) || 2.2)),
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-900 disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Outro Card (sec)
                    </label>
                    <input
                      type="number"
                      min={1.5}
                      max={8}
                      step={0.2}
                      disabled={!currentProdConfig.outroCard}
                      value={currentProdConfig.outroDurationSec}
                      onChange={(e) =>
                        updateProductionConfig({
                          outroDurationSec: Math.min(8, Math.max(1.5, Number(e.target.value) || 2.8)),
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-900 disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Render Chunk Size
                    </label>
                    <input
                      type="number"
                      min={2}
                      max={30}
                      value={currentProdConfig.chunkSize}
                      onChange={(e) =>
                        updateProductionConfig({
                          chunkSize: Math.min(30, Math.max(2, Math.round(Number(e.target.value) || 12))),
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Sentence Pause (ms)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={1500}
                      step={20}
                      value={currentProdConfig.audioMixConfig.sentencePauseMs}
                      onChange={(e) =>
                        updateProductionConfig({
                          audioMixConfig: {
                            ...currentProdConfig.audioMixConfig,
                            sentencePauseMs: Math.min(1500, Math.max(0, Number(e.target.value) || 0)),
                          },
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Paragraph Pause (ms)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={2500}
                      step={20}
                      value={currentProdConfig.audioMixConfig.paragraphPauseMs}
                      onChange={(e) =>
                        updateProductionConfig({
                          audioMixConfig: {
                            ...currentProdConfig.audioMixConfig,
                            paragraphPauseMs: Math.min(2500, Math.max(0, Number(e.target.value) || 0)),
                          },
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      SFX Gain ({Math.round(currentProdConfig.audioMixConfig.transitionSfxGain * 100)}%)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={0.4}
                      step={0.01}
                      value={currentProdConfig.audioMixConfig.transitionSfxGain}
                      onChange={(e) =>
                        updateProductionConfig({
                          audioMixConfig: {
                            ...currentProdConfig.audioMixConfig,
                            transitionSfxGain: Math.min(0.4, Math.max(0, Number(e.target.value) || 0)),
                          },
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Caption Font
                    </label>
                    <input
                      type="text"
                      value={currentProdConfig.captionConfig.fontName}
                      onChange={(e) =>
                        updateProductionConfig({
                          captionConfig: {
                            ...currentProdConfig.captionConfig,
                            fontName: e.target.value,
                          },
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Caption Size (px)
                    </label>
                    <input
                      type="number"
                      min={26}
                      max={68}
                      value={currentProdConfig.captionConfig.fontSize}
                      onChange={(e) =>
                        updateProductionConfig({
                          captionConfig: {
                            ...currentProdConfig.captionConfig,
                            fontSize: Math.min(68, Math.max(26, Number(e.target.value) || 42)),
                          },
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Primary Color
                    </label>
                    <input
                      type="text"
                      value={currentProdConfig.captionConfig.primaryColor}
                      onChange={(e) =>
                        updateProductionConfig({
                          captionConfig: {
                            ...currentProdConfig.captionConfig,
                            primaryColor: e.target.value,
                          },
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Highlight Color
                    </label>
                    <input
                      type="text"
                      value={currentProdConfig.captionConfig.highlightColor}
                      onChange={(e) =>
                        updateProductionConfig({
                          captionConfig: {
                            ...currentProdConfig.captionConfig,
                            highlightColor: e.target.value,
                          },
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Box Opacity ({Math.round(currentProdConfig.captionConfig.backgroundOpacity * 100)}%)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={0.95}
                      step={0.05}
                      value={currentProdConfig.captionConfig.backgroundOpacity}
                      onChange={(e) =>
                        updateProductionConfig({
                          captionConfig: {
                            ...currentProdConfig.captionConfig,
                            backgroundOpacity: Math.min(0.95, Math.max(0, Number(e.target.value) || 0)),
                          },
                        })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono tabular-nums text-slate-900"
                    />
                  </div>
                  <div className="flex items-end pb-1 sm:col-span-2">
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={currentProdConfig.captionConfig.highlightKeywords}
                        onChange={(e) =>
                          updateProductionConfig({
                            captionConfig: {
                              ...currentProdConfig.captionConfig,
                              highlightKeywords: e.target.checked,
                            },
                          })
                        }
                        className="rounded border-slate-300"
                      />
                      Highlight Caption Keywords
                    </label>
                  </div>
                </div>
              )}

              {activeProject.timeline?.sceneCount ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2.5 text-[11px] font-mono tabular-nums text-slate-600">
                  <span>
                    Timeline: {formatDuration(activeProject.timeline.totalDurationSec || 0)} total ·{' '}
                    {activeProject.timeline.sceneCount} scenes · {activeProject.timeline.chunkCount || 1} render chunks ·{' '}
                    {activeProject.timeline.captions?.length || 0} subtitle cues
                  </span>
                  <span>
                    Est. Worker Memory: ~{activeProject.timeline.estimatedPeakMemoryMb || 240} MB (bounded chunk concat)
                  </span>
                </div>
              ) : null}
            </div>

            <div className="text-xs text-slate-500">
              Visual Engine: Renders procedural 1920x1080 vector motion-graphics frames with Ken Burns camera motion, Resvg lower-third overlays, color grading, and xfade transitions. Upload your own PNG/JPEG per scene or enable licensed Stock/Gemini providers in Settings.
            </div>

            {/* Scenes List */}
            {activeProject.script.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-500">
                Click <span className="font-medium text-slate-900">Generate Script</span> to create the scene-by-scene storyboard, visual frames, and narration.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="divide-y divide-slate-200">
                  {activeProject.script.map((scene, idx) => {
                    const sceneKey = scene.sceneId || String(idx);
                    const isBusyAudio = busySceneAudioKey === sceneKey;
                    const isBusyVisual = busySceneVisualKey === sceneKey;
                    const isSpecOpen = Boolean(expandedSpecs[sceneKey]);
                    const provenanceLabel =
                      scene.assetProvider === 'user_upload'
                        ? 'User Upload'
                        : scene.assetProvider === 'pexels_stock'
                          ? 'Pexels Stock'
                          : scene.assetProvider === 'pixabay_stock'
                            ? 'Pixabay Stock'
                            : scene.assetProvider === 'gemini_image'
                              ? 'Gemini Image'
                              : 'Procedural Vector SVG';
                    return (
                    <div key={sceneKey} className="grid grid-cols-1 gap-5 py-5 first:pt-2 last:pb-0 lg:grid-cols-12">
                      {/* Visual Preview Frame & Per-Scene Audio */}
                      <div className="lg:col-span-4 space-y-2">
                        <div className="aspect-video w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-900">
                          {scene.imagePath ? (
                            <img
                              src={scene.imagePath}
                              alt={`Scene ${idx + 1}: ${scene.onScreenText}`}
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full items-center justify-center text-xs text-slate-400">
                              Click Refresh Frames to render preview
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 font-mono tabular-nums">
                          <span>
                            Scene {String(idx + 1).padStart(2, '0')} · {scene.cameraMotion} · {provenanceLabel}
                          </span>
                          <div className="flex items-center gap-2 font-sans">
                            <button
                              type="button"
                              onClick={() => handleRefreshSceneVisual(idx, 'procedural_vector')}
                              disabled={isBusyVisual || Boolean(busyStage)}
                              title="Re-render vector frame with current style"
                              className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900 font-medium cursor-pointer disabled:opacity-50"
                            >
                              {isBusyVisual ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <RefreshCw className="h-3 w-3" />
                              )}
                              Render
                            </button>
                            {pexelsReady && (
                              <button
                                type="button"
                                onClick={() => handleRefreshSceneVisual(idx, 'pexels_stock')}
                                disabled={isBusyVisual || Boolean(busyStage)}
                                className="text-slate-700 hover:text-slate-900 font-medium cursor-pointer disabled:opacity-50"
                              >
                                Pexels
                              </button>
                            )}
                            {pixabayReady && (
                              <button
                                type="button"
                                onClick={() => handleRefreshSceneVisual(idx, 'pixabay_stock')}
                                disabled={isBusyVisual || Boolean(busyStage)}
                                className="text-slate-700 hover:text-slate-900 font-medium cursor-pointer disabled:opacity-50"
                              >
                                Pixabay
                              </button>
                            )}
                            {geminiImageReady &&
                              (confirmGeminiSceneKey === sceneKey ? (
                                <span className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px]">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmGeminiSceneKey(null);
                                      handleRefreshSceneVisual(idx, 'gemini_image', true);
                                    }}
                                    disabled={isBusyVisual || Boolean(busyStage)}
                                    className="font-semibold text-amber-900 hover:underline cursor-pointer"
                                  >
                                    Confirm Paid AI
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmGeminiSceneKey(null)}
                                    className="text-slate-600 hover:text-slate-900 cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmGeminiSceneKey(sceneKey)}
                                  disabled={isBusyVisual || Boolean(busyStage)}
                                  title="Paid Gemini Image Generation (requires confirmation click)"
                                  className="text-amber-800 hover:text-amber-950 font-medium cursor-pointer disabled:opacity-50"
                                >
                                  Gemini AI
                                </button>
                              ))}
                            <label className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900 cursor-pointer font-medium">
                              <Upload className="h-3 w-3" />
                              Upload
                              <input
                                type="file"
                                accept="image/png,image/jpeg"
                                className="hidden"
                                onChange={(e) => handleCustomUpload(e, 'scene', idx)}
                              />
                            </label>
                          </div>
                        </div>

                        {scene.licenseAttribution && (
                          <div className="text-[11px] text-slate-500 truncate" title={scene.licenseAttribution}>
                            Source: {scene.licenseAttribution}
                          </div>
                        )}

                        <div className="flex items-center gap-2">
                          {scene.audioPath ? (
                            <audio controls src={scene.audioPath} className="w-full h-8" />
                          ) : (
                            <div className="flex-1 text-[11px] text-slate-400">
                              {scene.voiceStatus === 'failed'
                                ? 'Voiceover failed'
                                : 'No voiceover generated yet'}
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRegenerateSceneVoiceover(idx)}
                            disabled={isBusyAudio || Boolean(busyStage)}
                            title="Regenerate voiceover for this scene"
                            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {isBusyAudio ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Mic className="h-3 w-3" />
                            )}
                            Voice
                          </button>
                        </div>

                        {scene.voiceStatus === 'failed' && scene.voiceError && (
                          <div className="flex items-start gap-1.5 text-[11px] text-red-700 leading-snug">
                            <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                            <span>{scene.voiceError}</span>
                          </div>
                        )}
                      </div>

                      {/* Editable Script Fields */}
                      <div className="lg:col-span-8 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5 text-xs">
                            <span className="font-semibold text-slate-700">
                              Scene {idx + 1} Controls
                            </span>
                            {scene.voiceStatus === 'ready' && (
                              <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                                <CheckCircle2 className="h-3 w-3" />
                                Audio Ready
                              </span>
                            )}
                            {scene.voiceStatus === 'failed' && (
                              <span className="inline-flex items-center gap-1 text-red-700 font-medium">
                                <AlertCircle className="h-3 w-3" />
                                Audio Failed
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedSpecs((prev) => ({ ...prev, [sceneKey]: !prev[sceneKey] }))
                              }
                              className="rounded border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50 cursor-pointer"
                            >
                              {isSpecOpen ? 'Hide Visual Spec' : 'Cinematic Spec'}
                            </button>
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleMoveScene(idx, -1)}
                              disabled={idx === 0}
                              title="Move scene up"
                              className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveScene(idx, 1)}
                              disabled={idx === activeProject.script.length - 1}
                              title="Move scene down"
                              className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteScene(idx)}
                              disabled={activeProject.script.length <= 1}
                              title="Delete scene"
                              className="rounded border border-slate-200 p-1 text-slate-500 hover:border-red-200 hover:text-red-700 disabled:opacity-30 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                          <div>
                            <label className="block text-xs font-medium text-slate-600 mb-1">
                              Section Label
                            </label>
                            <input
                              type="text"
                              value={scene.sectionLabel}
                              onChange={(e) => updateScene(idx, { sectionLabel: e.target.value })}
                              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-slate-600 mb-1">
                              On-Screen Caption
                            </label>
                            <input
                              type="text"
                              value={scene.onScreenText}
                              onChange={(e) => updateScene(idx, { onScreenText: e.target.value })}
                              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-slate-600 mb-1">
                              Stat / Callout
                            </label>
                            <input
                              type="text"
                              value={scene.statHighlight || ''}
                              onChange={(e) => updateScene(idx, { statHighlight: e.target.value })}
                              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-slate-600 mb-1">
                              Camera Motion
                            </label>
                            <select
                              value={scene.cameraMotion}
                              onChange={(e) =>
                                updateScene(idx, {
                                  cameraMotion: e.target.value as ScriptScene['cameraMotion'],
                                })
                              }
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                            >
                              <option value="zoom_in">Zoom In</option>
                              <option value="zoom_out">Zoom Out</option>
                              <option value="pan_left">Pan Left</option>
                              <option value="pan_right">Pan Right</option>
                            </select>
                          </div>
                        </div>

                        {isSpecOpen && (
                          <div className="grid grid-cols-1 gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-3">
                            <div>
                              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                Shot Framing
                              </label>
                              <select
                                value={scene.shotType || 'medium'}
                                onChange={(e) => updateScene(idx, { shotType: e.target.value as ShotType })}
                                className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                              >
                                {SHOT_TYPES.map((st) => (
                                  <option key={st} value={st}>
                                    {st.replace('_', ' ')}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                Scene Transition
                              </label>
                              <select
                                value={scene.transitionType || 'crossfade'}
                                onChange={(e) =>
                                  updateScene(idx, { transitionType: e.target.value as TransitionType })
                                }
                                className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                              >
                                {TRANSITION_TYPES.map((tr) => (
                                  <option key={tr} value={tr}>
                                    {tr.replace('_', ' ')}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                Lower-Third Headline
                              </label>
                              <input
                                type="text"
                                value={scene.lowerThirdText || ''}
                                onChange={(e) => updateScene(idx, { lowerThirdText: e.target.value })}
                                placeholder={scene.sectionLabel}
                                className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                Lighting &amp; Mood
                              </label>
                              <input
                                type="text"
                                value={scene.lighting || ''}
                                onChange={(e) => updateScene(idx, { lighting: e.target.value })}
                                placeholder="e.g. Rim-lit dark studio"
                                className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                Environment / Setting
                              </label>
                              <input
                                type="text"
                                value={scene.environment || ''}
                                onChange={(e) => updateScene(idx, { environment: e.target.value })}
                                placeholder="e.g. Data center corridor"
                                className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                Narrative Purpose
                              </label>
                              <input
                                type="text"
                                value={scene.narrativePurpose || ''}
                                onChange={(e) => updateScene(idx, { narrativePurpose: e.target.value })}
                                placeholder="Hook / Proof / Turning point"
                                className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                Overlay Effect
                              </label>
                              <select
                                value={scene.overlayEffect || 'none'}
                                onChange={(e) =>
                                  updateScene(idx, {
                                    overlayEffect: e.target.value as NonNullable<ScriptScene['overlayEffect']>,
                                  })
                                }
                                className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                              >
                                {OVERLAY_EFFECTS.map((ov) => (
                                  <option key={ov.id} value={ov.id}>
                                    {ov.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                Color Palette Hexes
                              </label>
                              <input
                                type="text"
                                value={scene.colorPalette || ''}
                                onChange={(e) => updateScene(idx, { colorPalette: e.target.value })}
                                placeholder="#F59E0B, #38BDF8"
                                className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono text-slate-900"
                              />
                            </div>
                          </div>
                        )}

                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">
                            Voiceover Narration {scene.durationSec ? `(${scene.durationSec.toFixed(1)}s)` : ''}
                          </label>
                          <textarea
                            rows={3}
                            value={scene.narration}
                            onChange={(e) => updateScene(idx, { narration: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 leading-relaxed"
                          />
                        </div>
                      </div>
                    </div>
                  );
                  })}
                </div>

                <div className="pt-2">
                  <button
                    type="button"
                    onClick={handleAddScene}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Scene
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Step 3 & 4: Thumbnails & SEO */}
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            {/* Thumbnails */}
            <section className="xl:col-span-6 rounded-xl border border-slate-200 bg-white p-6 space-y-4">
              <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    02. Thumbnail Studio (1280x720)
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Select one of 3 generated concepts or upload a custom PNG/JPG (&ge;1280x720, &le;2 MB).
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0">
                    <Upload className="h-3.5 w-3.5" />
                    Upload
                    <input
                      type="file"
                      accept="image/png,image/jpeg"
                      className="hidden"
                      onChange={(e) => handleCustomUpload(e, 'thumbnail')}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={handleGenerateThumbnails}
                    disabled={Boolean(busyStage)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {busyStage === 'thumbnails' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ImageIcon className="h-3.5 w-3.5" />
                    )}
                    Generate 3
                  </button>
                </div>
              </div>

              {activeProject.thumbnailVariants.length === 0 && !activeProject.thumbnail_path ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  No thumbnails generated yet.
                </div>
              ) : (
                <div className="space-y-4">
                  {activeProject.selected_thumbnail_index === -1 && activeProject.thumbnail_path && (
                    <div className="rounded-lg border border-red-600 bg-red-50/40 p-2 space-y-2">
                      <div className="aspect-video w-full overflow-hidden rounded bg-slate-900">
                        <img
                          src={activeProject.thumbnail_path}
                          alt="Custom uploaded thumbnail"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <div className="flex items-center justify-between text-xs font-medium text-slate-900">
                        <span>Custom Uploaded Thumbnail (Active)</span>
                        <CheckCircle2 className="h-3.5 w-3.5 text-red-600" />
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    {activeProject.thumbnailVariants.map((variant, idx) => {
                      const selected = activeProject.selected_thumbnail_index === idx;
                      return (
                        <button
                          key={variant.id || idx}
                          type="button"
                          onClick={() => handleSelectThumbnail(idx)}
                          className={`text-left rounded-lg border p-2 transition-colors cursor-pointer ${
                            selected
                              ? 'border-red-600 bg-red-50/40'
                              : 'border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          <div className="aspect-video w-full overflow-hidden rounded bg-slate-900">
                            {variant.imagePath && (
                              <img
                                src={variant.imagePath}
                                alt={variant.headline}
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover"
                              />
                            )}
                          </div>
                          <div className="mt-2 flex items-center justify-between text-xs">
                            <span className="font-medium text-slate-900 truncate">
                              {variant.headline}
                            </span>
                            {selected && <CheckCircle2 className="h-3.5 w-3.5 text-red-600 shrink-0" />}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>

            {/* SEO Metadata */}
            <section className="xl:col-span-6 rounded-xl border border-slate-200 bg-white p-6 space-y-4">
              <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    03. YouTube SEO &amp; Chapters
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Optimized title, timestamped description, tags, hashtags, and category ID.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleGenerateSeo}
                  disabled={Boolean(busyStage)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {busyStage === 'seo' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FileText className="h-3.5 w-3.5" />
                  )}
                  Generate SEO
                </button>
              </div>

              <div className="space-y-3">
                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <label className="font-medium text-slate-700">YouTube Video Title</label>
                    <span className="font-mono tabular-nums text-slate-500">
                      {(activeProject.seo?.title || '').length}/100
                    </span>
                  </div>
                  <input
                    type="text"
                    maxLength={100}
                    value={activeProject.seo?.title || ''}
                    onChange={(e) => updateSeo({ title: e.target.value })}
                    placeholder="Video title..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Description &amp; Chapters
                  </label>
                  <textarea
                    rows={5}
                    value={activeProject.seo?.description || ''}
                    onChange={(e) => updateSeo({ description: e.target.value })}
                    placeholder="Timestamped video description..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 leading-relaxed"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <div className="flex justify-between text-xs mb-1">
                      <label className="font-medium text-slate-700">Tags (comma-separated)</label>
                      <span className="font-mono tabular-nums text-slate-500">
                        {tagsCharLen}/500
                      </span>
                    </div>
                    <input
                      type="text"
                      value={seoTagsStr}
                      onChange={(e) =>
                        updateSeo({
                          tags: e.target.value
                            .split(',')
                            .map((t) => t.trim())
                            .filter(Boolean),
                        })
                      }
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Category
                    </label>
                    <select
                      value={activeProject.seo?.categoryId || '28'}
                      onChange={(e) => updateSeo({ categoryId: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                    >
                      <option value="28">Science &amp; Tech (28)</option>
                      <option value="27">Education (27)</option>
                      <option value="22">People &amp; Blogs (22)</option>
                      <option value="24">Entertainment (24)</option>
                      <option value="25">News &amp; Politics (25)</option>
                      <option value="26">Howto &amp; Style (26)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Hashtags (space-separated)
                  </label>
                  <input
                    type="text"
                    value={seoHashtagsStr}
                    onChange={(e) =>
                      updateSeo({
                        hashtags: e.target.value
                          .split(/\s+/)
                          .map((h) => h.trim())
                          .filter(Boolean)
                          .map((h) => (h.startsWith('#') ? h : `#${h}`)),
                      })
                    }
                    placeholder="#YouTube #Tech #Explained"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                  />
                </div>
              </div>
            </section>
          </div>

          {/* Step 5: Render 1080p MP4 & Chunked Background Render Jobs */}
          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  04. Render 1080p MP4 &amp; Run Quality Validation
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Renders intro/outro cards, lower-third overlays, color grade, sidechain audio ducking, synced ASS captions, and runs full ffprobe/blackdetect/freezedetect/EBU R128 QA.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={burnCaptions}
                    onChange={(e) => setBurnCaptions(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Burn Subtitles
                </label>

                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={ambientBed}
                    onChange={(e) => setAmbientBed(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Ambient Sound Bed
                </label>

                <button
                  type="button"
                  onClick={handleStartChunkedRenderJob}
                  disabled={
                    Boolean(busyStage) ||
                    activeProject.script.length === 0 ||
                    isRenderJobActive(activeRenderJob)
                  }
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {busyStage === 'render_job' || isRenderJobActive(activeRenderJob) ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Film className="h-4 w-4" />
                  )}
                  Start Chunked Render Job
                </button>

                <button
                  type="button"
                  onClick={handleRenderVideo}
                  disabled={
                    Boolean(busyStage) ||
                    activeProject.script.length === 0 ||
                    isRenderJobActive(activeRenderJob)
                  }
                  className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {busyStage === 'render' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Film className="h-4 w-4" />
                  )}
                  Render 1080p MP4 &amp; Validate
                </button>
              </div>
            </div>

            {activeRenderJob && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold text-slate-900 font-mono tabular-nums">
                      Job {activeRenderJob.id} · Status: {activeRenderJob.status.toUpperCase()} ·{' '}
                      {activeRenderJob.completed_segments}/{activeRenderJob.total_segments} segments
                    </div>
                    <div className="text-xs text-slate-600">{activeRenderJob.current_stage}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    {isRenderJobActive(activeRenderJob) && (
                      <button
                        type="button"
                        onClick={handleCancelRenderJob}
                        disabled={Boolean(busyStage)}
                        className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 cursor-pointer"
                      >
                        <Square className="h-3 w-3" />
                        Cancel Render
                      </button>
                    )}
                    {(activeRenderJob.status === 'failed' || activeRenderJob.status === 'cancelled') && (
                      <button
                        type="button"
                        onClick={handleResumeRenderJob}
                        disabled={Boolean(busyStage)}
                        className="inline-flex items-center gap-1.5 rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Resume Remaining Segments
                      </button>
                    )}
                  </div>
                </div>

                {activeRenderJob.last_error && (
                  <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                    {activeRenderJob.last_error}
                  </div>
                )}

                {activeRenderJob.segmentStates?.length > 0 && (
                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 md:grid-cols-6">
                    {activeRenderJob.segmentStates.map((seg) => {
                      const labelPrefix =
                        seg.kind === 'intro'
                          ? 'Intro'
                          : seg.kind === 'outro'
                            ? 'Outro'
                            : `S${seg.sceneIndex + 1}`;
                      return (
                        <div
                          key={seg.sceneId}
                          className={`rounded border px-2 py-1 text-[11px] font-mono tabular-nums ${
                            seg.status === 'completed'
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                              : seg.status === 'rendering'
                                ? 'border-amber-300 bg-amber-50 text-amber-900'
                                : seg.status === 'failed'
                                  ? 'border-red-300 bg-red-50 text-red-900'
                                  : 'border-slate-200 bg-white text-slate-600'
                          }`}
                        >
                          {labelPrefix}: {seg.status}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
};
