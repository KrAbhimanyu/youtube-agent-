import crypto from 'node:crypto';
import fs from 'node:fs';
import { addLog, db, ensureScenesHaveStableIds, resolveSafeProjectFile } from './db.ts';
import { generateSpeechWav, type ScriptScene, type SeoMetadata } from './gemini.ts';
import {
  computeScenePausePadSec,
  concatenateChunksAndMaster,
  formatTimestamp,
  probeMedia,
  RenderCancelledError,
  renderIntroOrOutroSegment,
  renderSingleSceneSegment,
  resolveSceneAssetFile,
  validateVideoQuality,
  validateWavAudio,
  writeSubtitleExports,
} from './media.ts';
import { buildSceneSvg, renderSvgFileToPng } from './svgRenderer.ts';
import {
  buildProjectTimeline,
  computeBodyRangeFromTimeline,
  normalizeProductionConfig,
  type ProductionConfig,
  type ProjectTimeline,
} from './timeline.ts';

export type RenderJobStatus =
  | 'queued'
  | 'planning'
  | 'rendering'
  | 'concatenating'
  | 'finalizing'
  | 'completed'
  | 'failed'
  | 'cancelled';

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
  status: RenderJobStatus;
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

const activeProjectRenders = new Set<string>();

function mapRenderJobRow(row: Record<string, unknown>): RenderJobView {
  let completedChunks: number[] = [];
  let segmentStates: RenderSegmentState[] = [];
  let timeline: Partial<ProjectTimeline> = {};
  try {
    completedChunks = JSON.parse(String(row.completed_chunks_json || '[]'));
  } catch {
    completedChunks = [];
  }
  try {
    segmentStates = JSON.parse(String(row.segment_states_json || '[]'));
  } catch {
    segmentStates = [];
  }
  try {
    timeline = JSON.parse(String(row.timeline_json || '{}'));
  } catch {
    timeline = {};
  }
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    status: String(row.status) as RenderJobStatus,
    total_segments: Number(row.total_segments || 0),
    completed_segments: Number(row.completed_segments || 0),
    failed_segment_index: Number(row.failed_segment_index ?? -1),
    current_stage: String(row.current_stage || ''),
    burn_captions: Boolean(row.burn_captions),
    ambient_bed: Boolean(row.ambient_bed),
    chunk_size: Number(row.chunk_size || 12),
    completedChunks,
    segmentStates,
    timeline,
    last_error: String(row.last_error || ''),
    cancel_requested: Boolean(row.cancel_requested),
    started_at: String(row.started_at || ''),
    completed_at: String(row.completed_at || ''),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

export function getRenderJob(jobId: string): RenderJobView | null {
  const row = db.prepare(`SELECT * FROM render_jobs WHERE id = ?`).get(jobId) as
    | Record<string, unknown>
    | undefined;
  return row ? mapRenderJobRow(row) : null;
}

export function listProjectRenderJobs(projectId: string): RenderJobView[] {
  const rows = db
    .prepare(`SELECT * FROM render_jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 15`)
    .all(projectId) as Array<Record<string, unknown>>;
  return rows.map(mapRenderJobRow);
}

export function cancelRenderJob(jobId: string): RenderJobView | null {
  const existing = getRenderJob(jobId);
  if (!existing) return null;
  const now = new Date().toISOString();
  if (
    existing.status === 'queued' ||
    existing.status === 'planning' ||
    existing.status === 'rendering' ||
    existing.status === 'concatenating' ||
    existing.status === 'finalizing'
  ) {
    db.prepare(
      `UPDATE render_jobs SET cancel_requested = 1, current_stage = 'cancelling', updated_at = ? WHERE id = ?`
    ).run(now, jobId);
    addLog('video_render', `Cancellation requested for render job ${jobId}`, 'warn', existing.project_id);
  }
  return getRenderJob(jobId);
}

function isCancelRequested(jobId: string): boolean {
  const row = db
    .prepare(`SELECT cancel_requested FROM render_jobs WHERE id = ?`)
    .get(jobId) as { cancel_requested: number } | undefined;
  return Boolean(row?.cancel_requested);
}

export function createRenderJobRecord(params: {
  projectId: string;
  scenes: ScriptScene[];
  burnCaptions: boolean;
  ambientBed: boolean;
  productionConfig?: Partial<ProductionConfig> | null;
  visualStyle?: string;
}): RenderJobView {
  const config = normalizeProductionConfig(params.productionConfig, params.visualStyle);
  const { scenes: stableScenes } = ensureScenesHaveStableIds(params.scenes, {
    projectId: params.projectId,
  });
  const timeline = buildProjectTimeline({ scenes: stableScenes, config });

  const segmentStates: RenderSegmentState[] = [];
  if (config.introCard) {
    segmentStates.push({
      sceneId: '__intro__',
      sceneIndex: -1,
      kind: 'intro',
      sectionLabel: 'Intro Card',
      status: 'pending',
      segmentFilename: 'seg_card_intro.mp4',
      durationSec: 0,
    });
  }
  for (let idx = 0; idx < stableScenes.length; idx++) {
    const s = stableScenes[idx];
    segmentStates.push({
      sceneId: s.sceneId,
      sceneIndex: idx,
      kind: 'scene',
      sectionLabel: s.sectionLabel || `Scene ${idx + 1}`,
      status: 'pending',
      segmentFilename: `seg_${s.sceneId}.mp4`,
      durationSec: 0,
    });
  }
  if (config.outroCard) {
    segmentStates.push({
      sceneId: '__outro__',
      sceneIndex: stableScenes.length,
      kind: 'outro',
      sectionLabel: 'Outro Card',
      status: 'pending',
      segmentFilename: 'seg_card_outro.mp4',
      durationSec: 0,
    });
  }

  const jobId = `rjob_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO render_jobs (
      id, project_id, status, total_segments, completed_segments, failed_segment_index,
      current_stage, burn_captions, ambient_bed, chunk_size, completed_chunks_json,
      segment_states_json, timeline_json, last_error, cancel_requested,
      started_at, completed_at, created_at, updated_at
    ) VALUES (?, ?, 'queued', ?, 0, -1, 'queued', ?, ?, ?, '[]', ?, ?, '', 0, '', '', ?, ?)`
  ).run(
    jobId,
    params.projectId,
    segmentStates.length,
    params.burnCaptions ? 1 : 0,
    params.ambientBed ? 1 : 0,
    config.chunkSize,
    JSON.stringify(segmentStates),
    JSON.stringify(timeline),
    now,
    now
  );

  return getRenderJob(jobId)!;
}

export async function runRenderJobPipeline(
  jobId: string,
  options?: { ttsSynth?: typeof generateSpeechWav }
): Promise<RenderJobView> {
  const initialJob = getRenderJob(jobId);
  if (!initialJob) {
    throw new Error(`Render job ${jobId} not found.`);
  }
  const projectId = initialJob.project_id;
  if (activeProjectRenders.has(projectId)) {
    throw new Error('Another render job is already active for this project.');
  }

  activeProjectRenders.add(projectId);
  const startedAt = initialJob.started_at || new Date().toISOString();

  const updateJob = (patch: {
    status?: RenderJobStatus;
    total_segments?: number;
    completed_segments?: number;
    failed_segment_index?: number;
    current_stage?: string;
    completedChunks?: number[];
    segmentStates?: RenderSegmentState[];
    timeline?: ProjectTimeline;
    last_error?: string;
    completed_at?: string;
  }) => {
    const sets: string[] = ['updated_at = ?'];
    const vals: Array<string | number> = [new Date().toISOString()];
    if (patch.status !== undefined) {
      sets.push('status = ?');
      vals.push(patch.status);
    }
    if (patch.total_segments !== undefined) {
      sets.push('total_segments = ?');
      vals.push(patch.total_segments);
    }
    if (patch.completed_segments !== undefined) {
      sets.push('completed_segments = ?');
      vals.push(patch.completed_segments);
    }
    if (patch.failed_segment_index !== undefined) {
      sets.push('failed_segment_index = ?');
      vals.push(patch.failed_segment_index);
    }
    if (patch.current_stage !== undefined) {
      sets.push('current_stage = ?');
      vals.push(patch.current_stage);
    }
    if (patch.completedChunks !== undefined) {
      sets.push('completed_chunks_json = ?');
      vals.push(JSON.stringify(patch.completedChunks));
    }
    if (patch.segmentStates !== undefined) {
      sets.push('segment_states_json = ?');
      vals.push(JSON.stringify(patch.segmentStates));
    }
    if (patch.timeline !== undefined) {
      sets.push('timeline_json = ?');
      vals.push(JSON.stringify(patch.timeline));
    }
    if (patch.last_error !== undefined) {
      sets.push('last_error = ?');
      vals.push(patch.last_error);
    }
    if (patch.completed_at !== undefined) {
      sets.push('completed_at = ?');
      vals.push(patch.completed_at);
    }
    vals.push(jobId);
    db.prepare(`UPDATE render_jobs SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  };

  try {
    db.prepare(
      `UPDATE render_jobs SET status = 'planning', started_at = ?, last_error = '', updated_at = ? WHERE id = ?`
    ).run(startedAt, new Date().toISOString(), jobId);

    const project = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(projectId) as
      | Record<string, unknown>
      | undefined;
    if (!project) {
      throw new Error('Project not found.');
    }

    const rawScenes = JSON.parse(String(project.script_json || '[]')) as ScriptScene[];
    if (!rawScenes.length) {
      throw new Error('Project has no script scenes to render.');
    }

    const { scenes: stableScenes } = ensureScenesHaveStableIds(rawScenes, { projectId });
    let prodConfigRaw: Partial<ProductionConfig> = {};
    try {
      prodConfigRaw = JSON.parse(String(project.production_config_json || '{}'));
    } catch {
      prodConfigRaw = {};
    }
    const config = normalizeProductionConfig(
      prodConfigRaw,
      String(project.visual_style || 'cinematic_documentary')
    );

    const voiceName = String(project.voice_name || 'Kore');
    const voiceStyle = String(project.voice_style || 'authoritative documentary');
    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    const canSynthesizeTts =
      Boolean(options?.ttsSynth) || Boolean(geminiKey && geminiKey !== 'MY_GEMINI_API_KEY');
    const ttsSynth = options?.ttsSynth ?? generateSpeechWav;

    const measuredAudioDurationsSec: Record<string, number> = {};
    for (let i = 0; i < stableScenes.length; i++) {
      if (isCancelRequested(jobId)) {
        throw new RenderCancelledError('Render cancelled before audio planning.');
      }
      const scene = stableScenes[i];
      const { filePath: wavPath } = resolveSceneAssetFile(projectId, scene, 'wav');
      if (!fs.existsSync(wavPath) && canSynthesizeTts) {
        addLog('voiceover', `Synthesizing missing voiceover for scene ${i + 1}`, 'info', projectId);
        const wav = await ttsSynth(scene.narration, voiceName, voiceStyle);
        fs.writeFileSync(wavPath, wav);
      }

      const check = await validateWavAudio(wavPath);
      if (!check.valid) {
        throw new Error(
          `Scene ${i + 1} audio invalid: ${check.reason || 'Generate voiceovers before rendering.'}`
        );
      }

      const { filePath: pngPath } = resolveSceneAssetFile(projectId, scene, 'png');
      if (!fs.existsSync(pngPath)) {
        const svg = buildSceneSvg(
          { ...scene, sceneIndex: i, visualStyle: config.visualStyle },
          String(project.title),
          stableScenes.length
        );
        renderSvgFileToPng(svg, pngPath, 1920);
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

    // Reconcile existing persisted segment states so resume skips verified completed segments
    const priorStatesMap = new Map<string, RenderSegmentState>(
      (initialJob.segmentStates || []).map((st) => [st.sceneId, st])
    );

    const introState: RenderSegmentState | null = config.introCard
      ? {
          sceneId: '__intro__',
          sceneIndex: -1,
          kind: 'intro',
          sectionLabel: 'Intro Card',
          status: priorStatesMap.get('__intro__')?.status === 'completed' ? 'completed' : 'pending',
          segmentFilename: 'seg_card_intro.mp4',
          durationSec: priorStatesMap.get('__intro__')?.durationSec || 0,
        }
      : null;

    const sceneSegmentStates: RenderSegmentState[] = stableScenes.map((s, idx) => {
      const prev = priorStatesMap.get(s.sceneId);
      return {
        sceneId: s.sceneId,
        sceneIndex: idx,
        kind: 'scene',
        sectionLabel: s.sectionLabel || `Scene ${idx + 1}`,
        status: prev?.status === 'completed' ? 'completed' : 'pending',
        segmentFilename: `seg_${s.sceneId}.mp4`,
        durationSec: prev?.durationSec || 0,
      };
    });

    const outroState: RenderSegmentState | null = config.outroCard
      ? {
          sceneId: '__outro__',
          sceneIndex: stableScenes.length,
          kind: 'outro',
          sectionLabel: 'Outro Card',
          status: priorStatesMap.get('__outro__')?.status === 'completed' ? 'completed' : 'pending',
          segmentFilename: 'seg_card_outro.mp4',
          durationSec: priorStatesMap.get('__outro__')?.durationSec || 0,
        }
      : null;

    const segmentStates: RenderSegmentState[] = [
      ...(introState ? [introState] : []),
      ...sceneSegmentStates,
      ...(outroState ? [outroState] : []),
    ];

    updateJob({
      status: 'rendering',
      total_segments: segmentStates.length,
      current_stage: 'rendering_segments',
      segmentStates,
      timeline,
    });

    const channelRow = db
      .prepare(`SELECT channel_title FROM youtube_accounts LIMIT 1`)
      .get() as { channel_title?: string } | undefined;

    let completedCount = 0;
    let introSegmentFilename: string | undefined;

    if (introState) {
      if (isCancelRequested(jobId)) {
        throw new RenderCancelledError();
      }
      introState.status = 'rendering';
      updateJob({ current_stage: 'rendering_intro_card', segmentStates });
      const introRes = await renderIntroOrOutroSegment({
        projectId,
        mode: 'intro',
        title: String(project.title),
        subtitle: stableScenes[0]?.sectionLabel || 'Feature Presentation',
        channelTitle: channelRow?.channel_title,
        durationSec: config.introDurationSec,
        config,
      });
      introSegmentFilename = introRes.filename;
      introState.status = 'completed';
      introState.durationSec = introRes.durationSec;
      completedCount++;
      updateJob({
        completed_segments: completedCount,
        current_stage: introRes.skipped ? 'verified_intro_card' : 'rendered_intro_card',
        segmentStates,
      });
    }

    const sceneSegmentFilenames: string[] = [];
    const assetStamp = Date.now();
    const updatedScenes: ScriptScene[] = [...stableScenes];

    for (let i = 0; i < stableScenes.length; i++) {
      if (isCancelRequested(jobId)) {
        updateJob({
          status: 'cancelled',
          current_stage: 'cancelled',
          completed_segments: completedCount,
          segmentStates,
          last_error: 'Render cancelled by user. Completed segments remain saved on disk.',
        });
        return getRenderJob(jobId)!;
      }

      const scene = stableScenes[i];
      const segState = sceneSegmentStates[i];
      const segFile = resolveSafeProjectFile(projectId, segState.segmentFilename);

      let alreadyValid = false;
      if (segState.status === 'completed' && fs.existsSync(segFile)) {
        try {
          const segProbe = await probeMedia(segFile);
          if (segProbe.durationSec > 1 && segProbe.videoCodec) {
            alreadyValid = true;
            segState.durationSec = segProbe.durationSec;
          }
        } catch {
          alreadyValid = false;
        }
      }

      if (alreadyValid) {
        completedCount++;
        const { filename: audioFilename } = resolveSceneAssetFile(projectId, scene, 'wav');
        const { filename: imageFilename } = resolveSceneAssetFile(projectId, scene, 'png');
        updatedScenes[i] = {
          ...scene,
          sceneIndex: i,
          audioPath: `/api/projects/${projectId}/assets/${audioFilename}?v=${assetStamp}`,
          imagePath: `/api/projects/${projectId}/assets/${imageFilename}?v=${assetStamp}`,
          durationSec: segState.durationSec,
          voiceStatus: 'ready',
        };
        sceneSegmentFilenames.push(segState.segmentFilename);
        updateJob({
          completed_segments: completedCount,
          current_stage: `verified_segment_${i + 1}_of_${stableScenes.length}`,
          segmentStates,
        });
        continue;
      }

      segState.status = 'rendering';
      segState.error = undefined;
      updateJob({
        current_stage: `rendering_scene_${i + 1}_of_${stableScenes.length}`,
        segmentStates,
      });

      try {
        const rendered = await renderSingleSceneSegment({
          projectId,
          videoTitle: String(project.title),
          totalScenes: stableScenes.length,
          scene,
          segmentPlan: timeline.segments[i],
          config,
        });
        segState.status = 'completed';
        segState.durationSec = rendered.durationSec;
        completedCount++;
        sceneSegmentFilenames.push(rendered.segmentFilename);

        updatedScenes[i] = {
          ...scene,
          sceneIndex: i,
          audioPath: `/api/projects/${projectId}/assets/${rendered.audioFilename}?v=${assetStamp}`,
          imagePath: `/api/projects/${projectId}/assets/${rendered.imageFilename}?v=${assetStamp}`,
          durationSec: rendered.durationSec,
          voiceStatus: 'ready',
          voiceError: undefined,
        };

        updateJob({
          completed_segments: completedCount,
          segmentStates,
        });
      } catch (segErr) {
        const msg = segErr instanceof Error ? segErr.message : String(segErr);
        segState.status = 'failed';
        segState.error = msg;
        updateJob({
          status: 'failed',
          failed_segment_index: i,
          completed_segments: completedCount,
          current_stage: `failed_at_scene_${i + 1}`,
          segmentStates,
          last_error: msg,
        });
        addLog('video_render', `Render job ${jobId} failed on scene ${i + 1}: ${msg}`, 'error', projectId);
        return getRenderJob(jobId)!;
      }
    }

    if (isCancelRequested(jobId)) {
      throw new RenderCancelledError('Render cancelled before outro & master concatenation.');
    }

    let outroSegmentFilename: string | undefined;
    if (outroState) {
      outroState.status = 'rendering';
      updateJob({ current_stage: 'rendering_outro_card', segmentStates });
      const outroRes = await renderIntroOrOutroSegment({
        projectId,
        mode: 'outro',
        title: 'Thanks for Watching',
        subtitle: String(project.title),
        channelTitle: channelRow?.channel_title,
        durationSec: config.outroDurationSec,
        config,
      });
      outroSegmentFilename = outroRes.filename;
      outroState.status = 'completed';
      outroState.durationSec = outroRes.durationSec;
      completedCount++;
      updateJob({
        completed_segments: completedCount,
        current_stage: outroRes.skipped ? 'verified_outro_card' : 'rendered_outro_card',
        segmentStates,
      });
    }

    updateJob({
      status: 'concatenating',
      current_stage: 'chunked_concat_and_audio_mix',
    });

    const completedChunksSet = new Set<number>(initialJob.completedChunks || []);
    const customAudioPath = String(project.custom_audio_path || '').trim();
    const customAudioFilename = customAudioPath
      ? customAudioPath.split(/[?#]/)[0].split('/').pop()
      : undefined;

    const master = await concatenateChunksAndMaster({
      projectId,
      segmentFilenames: sceneSegmentFilenames,
      segmentPlans: timeline.segments,
      introSegmentFilename,
      outroSegmentFilename,
      chunkSize: config.chunkSize,
      burnCaptions: initialJob.burn_captions,
      ambientBed: initialJob.ambient_bed,
      customAudioFilename,
      config,
      totalDurationEstimateSec: timeline.totalDurationSec,
      completedChunks: Array.from(completedChunksSet),
      onChunkCompleted: (chunkIdx) => {
        completedChunksSet.add(chunkIdx);
        updateJob({
          completedChunks: Array.from(completedChunksSet).sort((a, b) => a - b),
          current_stage: `assembled_chunk_${chunkIdx + 1}_of_${timeline.chunkCount}`,
        });
      },
      shouldCancel: () => isCancelRequested(jobId),
    });

    updateJob({
      status: 'finalizing',
      current_stage: 'running_quality_assurance',
      completedChunks: timeline.chunks.map((c) => c.chunkIndex),
    });

    let seo: Partial<SeoMetadata> = {};
    try {
      seo = JSON.parse(String(project.seo_json || '{}'));
    } catch {
      seo = {};
    }

    const thumbPath = String(project.thumbnail_path || '');
    const thumbFilename = thumbPath ? thumbPath.split(/[?#]/)[0].split('/').pop() || '' : '';
    const qa = await validateVideoQuality({
      projectId,
      seo,
      thumbnailFilename: thumbFilename,
      sceneCount: updatedScenes.length,
      scenes: updatedScenes,
      expectedTimelineDurationSec: timeline.totalDurationSec,
      expectedBodyRange: computeBodyRangeFromTimeline(timeline),
    });

    const nextStatus = qa.passed ? 'ready_for_approval' : 'qa_attention';
    const chapters = timeline.segments.map((seg, idx) => ({
      timestamp: formatTimestamp(seg.startSec),
      label: updatedScenes[idx]?.sectionLabel || `Part ${idx + 1}`,
    }));

    if (seo.description && !seo.description.includes('00:00') && chapters.length > 0) {
      const chapterBlock = chapters.map((c) => `${c.timestamp} ${c.label}`).join('\n');
      seo.description = `${seo.description.trim()}\n\nChapters:\n${chapterBlock}`;
    }

    db.prepare(
      `UPDATE projects
       SET script_json = ?, seo_json = ?, timeline_json = ?, video_path = ?, video_hash = ?,
           duration_sec = ?, qa_json = ?, status = ?, approved_for_upload = 0, approved_at = '', updated_at = ?
       WHERE id = ?`
    ).run(
      JSON.stringify(updatedScenes),
      JSON.stringify(seo),
      JSON.stringify(timeline),
      `/api/projects/${projectId}/video`,
      master.hash,
      master.durationSec,
      JSON.stringify(qa),
      nextStatus,
      new Date().toISOString(),
      projectId
    );

    updateJob({
      status: 'completed',
      total_segments: segmentStates.length,
      completed_segments: segmentStates.length,
      failed_segment_index: -1,
      current_stage: 'completed',
      segmentStates,
      timeline,
      last_error: '',
      completed_at: new Date().toISOString(),
    });

    addLog(
      'video_render',
      `Render job ${jobId} completed (${master.durationSec.toFixed(1)}s, QA: ${qa.passed ? 'PASS' : 'NEEDS REVIEW'})`,
      qa.passed ? 'success' : 'warn',
      projectId
    );

    return getRenderJob(jobId)!;
  } catch (err) {
    if (err instanceof RenderCancelledError) {
      updateJob({
        status: 'cancelled',
        current_stage: 'cancelled',
        last_error: err.message,
      });
      addLog('video_render', `Render job ${jobId} cancelled cleanly with checkpoints preserved.`, 'warn', projectId);
      return getRenderJob(jobId)!;
    }
    const msg = err instanceof Error ? err.message : String(err);
    updateJob({
      status: 'failed',
      current_stage: 'failed',
      last_error: msg,
    });
    addLog('video_render', `Render job ${jobId} failed: ${msg}`, 'error', projectId);
    return getRenderJob(jobId)!;
  } finally {
    activeProjectRenders.delete(projectId);
  }
}

export function startBackgroundRenderJob(
  jobId: string,
  options?: { ttsSynth?: typeof generateSpeechWav }
): void {
  setImmediate(() => {
    void runRenderJobPipeline(jobId, options).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      addLog('video_render', `Background render job ${jobId} crashed: ${msg}`, 'error');
    });
  });
}
