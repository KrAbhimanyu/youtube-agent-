import './server/env.ts';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import {
  AuthConflictError,
  authenticateRequest,
  createRateLimiter,
  createSession,
  csrfProtection,
  getAuthMode,
  invalidateSession,
  isAuthConfigured,
  requireAuth,
  setupInitialAdminPassword,
  verifyAdminPassword,
} from './server/auth.ts';
import { isTokenEncryptionConfigured } from './server/crypto.ts';
import {
  addLog,
  assertSafeId,
  db,
  ensureScenesHaveStableIds,
  getAppSettings,
  getProjectDir,
  getQuotaStatus,
  reconcileInterruptedJobs,
  resolveSafeProjectFile,
  saveScriptVersion,
  updateAppSettings,
  validateTargetDurationInput,
  withTransaction,
} from './server/db.ts';
import {
  generateSeoMetadata,
  generateSpeechWav,
  generateThumbnailConcepts,
  generateVideoIdeas,
  generateVideoScript,
  researchTrendingTopics,
  type ScriptScene,
  type SeoMetadata,
} from './server/gemini.ts';
import {
  computeNarrationHash,
  formatTimestamp,
  probeMedia,
  resolveSceneAssetFile,
  synthesizeProjectVideo,
  validateUploadedAudioAsset,
  validateUploadedImageAsset,
  validateVideoQuality,
  validateWavAudio,
  writeSubtitleExports,
} from './server/media.ts';
import {
  generateSceneVisualWithProvider,
  getProjectProviderRuns,
  getProviderRegistryStatus,
  recordProviderRun,
  type VisualProviderId,
} from './server/providers.ts';
import {
  cancelRenderJob,
  createRenderJobRecord,
  getRenderJob,
  listProjectRenderJobs,
  runRenderJobPipeline,
  startBackgroundRenderJob,
} from './server/renderJobs.ts';
import { buildSceneSvg, buildThumbnailSvg, renderSvgFileToPng } from './server/svgRenderer.ts';
import {
  buildAssSubtitlesFromTimeline,
  buildProjectTimeline,
  buildSrtSubtitlesFromTimeline,
  buildVttSubtitlesFromTimeline,
  computeBodyRangeFromTimeline,
  normalizeProductionConfig,
  VISUAL_STYLE_PRESETS,
  type ProductionConfig,
} from './server/timeline.ts';
import {
  consumeOAuthStateOrigin,
  createYouTubeAuthUrl,
  disconnectYouTubeChannel,
  fetchYouTubeAnalytics,
  getConnectedChannelSummary,
  getOAuthCallbackUrls,
  handleYouTubeOAuthCallback,
  isUploadActive,
  isYouTubeOAuthConfigured,
  publishOrScheduleYouTubeVideo,
  refreshChannelStats,
  runResumableUpload,
  startBackgroundScheduler,
} from './server/youtube.ts';

export const app = express();
const PORT = 3000;

app.set('trust proxy', true);
app.use(express.json({ limit: '12mb' }));

const authRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Math.max(1, Number(process.env.AUTH_RATE_LIMIT_MAX || 20)),
  keyPrefix: 'auth',
});

const apiRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Math.max(1, Number(process.env.API_RATE_LIMIT_MAX || 240)),
  keyPrefix: 'api',
});

app.use('/api', apiRateLimiter);

function checkBinaryAvailable(bin: string): boolean {
  try {
    execFileSync(bin, ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function getRequestOrigin(req: Request): string {
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || `localhost:${PORT}`;
  return `${proto.split(',')[0].trim()}://${host.split(',')[0].trim()}`;
}

function parseProjectRow(row: Record<string, unknown>) {
  const rawScript = JSON.parse((row.script_json as string) || '[]') as ScriptScene[];
  const { scenes } = ensureScenesHaveStableIds(Array.isArray(rawScript) ? rawScript : []);
  const visualStyle = String(row.visual_style || 'cinematic_documentary');
  let rawProdConfig: Partial<ProductionConfig> = {};
  try {
    rawProdConfig = JSON.parse((row.production_config_json as string) || '{}');
  } catch {
    rawProdConfig = {};
  }
  let timeline: Record<string, unknown> = {};
  try {
    timeline = JSON.parse((row.timeline_json as string) || '{}');
  } catch {
    timeline = {};
  }
  return {
    ...row,
    visual_style: visualStyle,
    productionConfig: normalizeProductionConfig(rawProdConfig, visualStyle),
    timeline,
    custom_audio_path: String(row.custom_audio_path || ''),
    script: scenes,
    seo: JSON.parse((row.seo_json as string) || '{}'),
    qa: JSON.parse((row.qa_json as string) || '{}'),
    thumbnailVariants: JSON.parse((row.thumbnail_variants_json as string) || '[]'),
    approvedForUpload: row.approved_for_upload === 1,
  };
}

// ==========================================
// PUBLIC HEALTH & AUTH ENDPOINTS
// ==========================================
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    ffmpegAvailable: checkBinaryAvailable('ffmpeg'),
    ffprobeAvailable: checkBinaryAvailable('ffprobe'),
    authConfigured: isAuthConfigured(),
  });
});

app.get('/api/auth/status', (req: Request, res: Response) => {
  const auth = authenticateRequest(req);
  res.json({
    authenticated: auth.authenticated,
    authConfigured: isAuthConfigured(),
    authMode: getAuthMode(),
  });
});

app.post('/api/auth/setup', authRateLimiter, (req: Request, res: Response) => {
  try {
    const password = String(req.body?.password ?? '');
    setupInitialAdminPassword(password);
    const session = createSession(req, res);
    addLog('auth', 'Initial workspace admin password configured', 'info');
    res.status(201).json({
      authenticated: true,
      authConfigured: true,
      authMode: getAuthMode(),
      token: session.token,
      expiresAt: session.expiresAt,
    });
  } catch (err) {
    if (err instanceof AuthConflictError) {
      res.status(403).json({ error: err.message });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/auth/login', authRateLimiter, (req: Request, res: Response) => {
  if (!isAuthConfigured()) {
    res.status(400).json({ error: 'Workspace password is not configured yet. Complete initial setup first.' });
    return;
  }
  const password = String(req.body?.password ?? '');
  if (!verifyAdminPassword(password)) {
    res.status(401).json({ error: 'Invalid workspace password.' });
    return;
  }
  const session = createSession(req, res);
  res.json({
    authenticated: true,
    authConfigured: true,
    authMode: getAuthMode(),
    token: session.token,
    expiresAt: session.expiresAt,
  });
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  invalidateSession(req, res);
  res.json({ authenticated: false });
});

// Protect all workspace /api/* routes below this line
app.use('/api', requireAuth, csrfProtection);

app.get('/api/settings', (req: Request, res: Response) => {
  const origin = getRequestOrigin(req);
  const geminiConfigured = Boolean(
    process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
  );
  res.json({
    settings: getAppSettings(),
    providers: {
      geminiConfigured,
      youtubeOAuthConfigured: isYouTubeOAuthConfigured(),
      tokenEncryptionConfigured: isTokenEncryptionConfigured(),
      authConfigured: isAuthConfigured(),
      authMode: getAuthMode(),
      channelConnected: Boolean(getConnectedChannelSummary()),
      ffmpegAvailable: checkBinaryAvailable('ffmpeg'),
      ffprobeAvailable: checkBinaryAvailable('ffprobe'),
      callbacks: getOAuthCallbackUrls(origin),
      registry: getProviderRegistryStatus(),
    },
    visualStyles: Object.values(VISUAL_STYLE_PRESETS),
  });
});

app.get('/api/providers', (_req: Request, res: Response) => {
  res.json({
    providers: getProviderRegistryStatus(),
    visualStyles: Object.values(VISUAL_STYLE_PRESETS),
  });
});

app.patch('/api/settings', (req: Request, res: Response) => {
  try {
    const body = req.body ?? {};
    const updated = updateAppSettings({
      defaultVoiceName:
        typeof body.defaultVoiceName === 'string' ? body.defaultVoiceName : undefined,
      defaultVoiceStyle:
        typeof body.defaultVoiceStyle === 'string' ? body.defaultVoiceStyle : undefined,
      defaultFormat:
        typeof body.defaultFormat === 'string'
          ? (body.defaultFormat as ReturnType<typeof getAppSettings>['defaultFormat'])
          : undefined,
      defaultDurationSec:
        body.defaultDurationSec !== undefined
          ? validateTargetDurationInput(body.defaultDurationSec, 'defaultDurationSec')
          : undefined,
      defaultTone: typeof body.defaultTone === 'string' ? body.defaultTone : undefined,
      defaultBurnCaptions:
        typeof body.defaultBurnCaptions === 'boolean' ? body.defaultBurnCaptions : undefined,
      defaultAmbientBed:
        typeof body.defaultAmbientBed === 'boolean' ? body.defaultAmbientBed : undefined,
      defaultVisibility:
        body.defaultVisibility === 'private' || body.defaultVisibility === 'unlisted'
          ? body.defaultVisibility
          : undefined,
      defaultVisualStyle:
        typeof body.defaultVisualStyle === 'string' ? body.defaultVisualStyle : undefined,
      allowPaidImageProvider:
        typeof body.allowPaidImageProvider === 'boolean'
          ? body.allowPaidImageProvider
          : undefined,
      allowPaidVideoProvider:
        typeof body.allowPaidVideoProvider === 'boolean'
          ? body.allowPaidVideoProvider
          : undefined,
    });
    addLog('settings', 'Updated studio production default settings', 'info');
    res.json({ settings: updated, providers: getProviderRegistryStatus() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/logs', (req: Request, res: Response) => {
  const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
  const rows = projectId
    ? db
        .prepare(`SELECT * FROM job_logs WHERE project_id = ? ORDER BY id DESC LIMIT 60`)
        .all(projectId)
    : db.prepare(`SELECT * FROM job_logs ORDER BY id DESC LIMIT 100`).all();
  res.json({ logs: rows });
});

app.get('/api/history', (_req: Request, res: Response) => {
  const projects = db
    .prepare(`SELECT * FROM projects ORDER BY updated_at DESC`)
    .all() as Array<Record<string, unknown>>;

  const projectSummaries = projects.map((row) => {
    const verCountRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM script_versions WHERE project_id = ?`)
      .get(row.id as string) as { cnt: number };
    const latestUpload = db
      .prepare(`SELECT * FROM upload_jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(row.id as string);
    return {
      ...parseProjectRow(row),
      scriptVersionCount: Number(verCountRow?.cnt ?? 0),
      latestUpload: latestUpload ?? null,
    };
  });

  const uploads = db
    .prepare(
      `SELECT u.*, p.title as project_title, p.niche as project_niche
       FROM upload_jobs u
       LEFT JOIN projects p ON u.project_id = p.id
       ORDER BY u.updated_at DESC`
    )
    .all();

  const logs = db.prepare(`SELECT * FROM job_logs ORDER BY id DESC LIMIT 80`).all();

  res.json({
    projects: projectSummaries,
    uploads,
    logs,
  });
});

// ==========================================
// RESEARCH & SAVED IDEAS
// ==========================================
app.get('/api/research', (_req: Request, res: Response) => {
  const rows = db
    .prepare(`SELECT * FROM research_sessions ORDER BY created_at DESC LIMIT 20`)
    .all() as Array<Record<string, unknown>>;

  res.json({
    sessions: rows.map((r) => ({
      id: r.id,
      niche: r.niche,
      region: r.region,
      goal: r.goal,
      summary: r.summary,
      topics: JSON.parse((r.topics_json as string) || '[]'),
      sources: JSON.parse((r.sources_json as string) || '[]'),
      createdAt: r.created_at,
    })),
  });
});

app.post('/api/research', async (req: Request, res: Response) => {
  try {
    const niche = String(req.body?.niche ?? '').trim();
    const region = String(req.body?.region ?? 'US').trim();
    const goal = String(req.body?.goal ?? 'high-retention educational growth').trim();
    if (!niche || niche.length < 2) {
      res.status(400).json({ error: 'Please enter a valid niche or subject.' });
      return;
    }

    addLog('research', `Running Google Search-grounded niche research for "${niche}"`, 'info');
    const result = await researchTrendingTopics(niche, region, goal);
    const id = `res_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO research_sessions (id, niche, region, goal, summary, topics_json, sources_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      niche,
      region,
      goal,
      result.summary,
      JSON.stringify(result.topics),
      JSON.stringify(result.sources),
      now
    );

    addLog(
      'research',
      `Discovered ${result.topics.length} trending topics with ${result.sources.length} web sources`,
      'success'
    );
    res.json({
      session: {
        id,
        niche,
        region,
        goal,
        summary: result.summary,
        topics: result.topics,
        sources: result.sources,
        createdAt: now,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog('research', `Research failed: ${msg}`, 'error');
    res.status(500).json({ error: msg });
  }
});

app.post('/api/ideas', async (req: Request, res: Response) => {
  try {
    const niche = String(req.body?.niche ?? '').trim();
    const topicContext = String(req.body?.topicContext ?? '').trim();
    const count = Math.min(6, Math.max(2, Number(req.body?.count ?? 4)));
    if (!niche || !topicContext) {
      res.status(400).json({ error: 'Both niche and topicContext are required.' });
      return;
    }
    const ideas = await generateVideoIdeas(niche, topicContext, count);
    res.json({ ideas });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

app.get('/api/saved-ideas', (_req: Request, res: Response) => {
  const rows = db
    .prepare(`SELECT * FROM saved_ideas ORDER BY created_at DESC LIMIT 100`)
    .all() as Array<Record<string, unknown>>;

  res.json({
    savedIdeas: rows.map((r) => ({
      id: r.id,
      niche: r.niche,
      topic: r.topic,
      title: r.title,
      hook: r.hook,
      angle: r.angle,
      format: r.format,
      rationale: r.rationale,
      targetKeywords: JSON.parse((r.target_keywords_json as string) || '[]'),
      estimatedRuntimeSec: Number(r.estimated_runtime_sec ?? 60),
      createdAt: r.created_at,
    })),
  });
});

app.post('/api/saved-ideas', (req: Request, res: Response) => {
  try {
    const title = String(req.body?.title ?? '').trim();
    const niche = String(req.body?.niche ?? '').trim();
    if (!title || !niche) {
      res.status(400).json({ error: 'Title and niche are required to save an idea.' });
      return;
    }
    const id = `idea_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    const topic = String(req.body?.topic ?? title).trim();
    const hook = String(req.body?.hook ?? '').trim();
    const angle = String(req.body?.angle ?? '').trim();
    const format = String(req.body?.format ?? 'educational').trim();
    const rationale = String(req.body?.rationale ?? '').trim();
    const keywords = Array.isArray(req.body?.targetKeywords) ? req.body.targetKeywords : [];
    const validatedRuntime = validateTargetDurationInput(
      req.body?.estimatedRuntimeSec ?? 60,
      'estimatedRuntimeSec'
    );
    const runtime = validatedRuntime === 0 ? 60 : validatedRuntime;

    db.prepare(
      `INSERT INTO saved_ideas (id, niche, topic, title, hook, angle, format, rationale, target_keywords_json, estimated_runtime_sec, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, niche, topic, title, hook, angle, format, rationale, JSON.stringify(keywords), runtime, now);

    addLog('research', `Saved video idea "${title}"`, 'info');
    res.status(201).json({
      idea: {
        id,
        niche,
        topic,
        title,
        hook,
        angle,
        format,
        rationale,
        targetKeywords: keywords,
        estimatedRuntimeSec: runtime,
        createdAt: now,
      },
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/saved-ideas/:id', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    db.prepare(`DELETE FROM saved_ideas WHERE id = ?`).run(id);
    res.json({ deleted: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ==========================================
// PROJECTS & PRODUCTION PIPELINE
// ==========================================
app.get('/api/projects', (_req: Request, res: Response) => {
  const rows = db
    .prepare(`SELECT * FROM projects ORDER BY updated_at DESC`)
    .all() as Array<Record<string, unknown>>;

  const projects = rows.map((row) => {
    const latestUpload = db
      .prepare(`SELECT * FROM upload_jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(row.id as string);
    return {
      ...parseProjectRow(row),
      latestUpload: latestUpload ?? null,
    };
  });

  res.json({ projects });
});

app.post('/api/projects', (req: Request, res: Response) => {
  try {
    const defaults = getAppSettings();
    const title = String(req.body?.title ?? '').trim();
    const niche = String(req.body?.niche ?? '').trim();
    const topic = String(req.body?.topic ?? title).trim();
    const hook = String(req.body?.hook ?? '').trim();
    const angle = String(req.body?.angle ?? '').trim();
    const format = String(req.body?.format ?? defaults.defaultFormat).trim();
    const voiceName = String(req.body?.voiceName ?? defaults.defaultVoiceName).trim();
    const voiceStyle = String(req.body?.voiceStyle ?? defaults.defaultVoiceStyle).trim();
    const visualStyle = String(req.body?.visualStyle ?? defaults.defaultVisualStyle ?? 'cinematic_documentary').trim();
    const prodConfig = normalizeProductionConfig(req.body?.productionConfig, visualStyle);

    if (!title || !niche) {
      res.status(400).json({ error: 'Project title and niche are required.' });
      return;
    }

    const id = `proj_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    getProjectDir(id);

    db.prepare(
      `INSERT INTO projects (
        id, title, niche, topic, hook, angle, format, voice_name, voice_style,
        visual_style, production_config_json, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`
    ).run(
      id,
      title,
      niche,
      topic,
      hook,
      angle,
      format,
      voiceName,
      voiceStyle,
      prodConfig.visualStyle,
      JSON.stringify(prodConfig),
      now,
      now
    );

    addLog('project', `Created video project "${title}" (${prodConfig.visualStyle})`, 'info', id);
    const created = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.status(201).json({ project: parseProjectRow(created) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/projects/:id', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const uploads = db
      .prepare(`SELECT * FROM upload_jobs WHERE project_id = ? ORDER BY created_at DESC`)
      .all(id);
    const logs = db
      .prepare(`SELECT * FROM job_logs WHERE project_id = ? ORDER BY id DESC LIMIT 40`)
      .all(id);
    const versions = db
      .prepare(
        `SELECT id, version_number, source, format, target_duration_sec, tone, created_at
         FROM script_versions WHERE project_id = ? ORDER BY version_number DESC LIMIT 20`
      )
      .all(id);
    const renderJobs = listProjectRenderJobs(id);
    const providerLedger = getProjectProviderRuns(id);

    res.json({
      project: parseProjectRow(row),
      uploads,
      logs,
      versions,
      renderJobs,
      providerRuns: providerLedger.runs,
      costSummary: {
        totalEstimatedCostUsd: providerLedger.totalEstimatedCostUsd,
        totalActualCostUsd: providerLedger.totalActualCostUsd,
      },
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/projects/:id/versions', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const versions = db
      .prepare(
        `SELECT id, project_id, version_number, source, format, target_duration_sec, tone, script_json, created_at
         FROM script_versions WHERE project_id = ? ORDER BY version_number DESC LIMIT 20`
      )
      .all(id) as Array<Record<string, unknown>>;
    res.json({
      versions: versions.map((v) => ({
        ...v,
        sceneCount: (() => {
          try {
            return (JSON.parse(String(v.script_json || '[]')) as unknown[]).length;
          } catch {
            return 0;
          }
        })(),
      })),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/projects/:id/versions/:versionId/restore', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const versionId = assertSafeId(String(req.params.versionId));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const ver = db
      .prepare(`SELECT * FROM script_versions WHERE id = ? AND project_id = ?`)
      .get(versionId, id) as Record<string, unknown> | undefined;
    if (!ver) {
      res.status(404).json({ error: 'Script version not found' });
      return;
    }

    const parsedScenes = JSON.parse(String(ver.script_json || '[]')) as ScriptScene[];
    if (!Array.isArray(parsedScenes) || parsedScenes.length === 0) {
      res.status(400).json({ error: 'Stored script version contains no valid scenes.' });
      return;
    }

    const { scenes: stableScenes } = ensureScenesHaveStableIds(parsedScenes, { projectId: id });
    const stamp = Date.now();
    const restoredScenes = stableScenes.map((scene, idx) => {
      const { filename: imgName, filePath: imgPath } = resolveSceneAssetFile(id, scene, 'png');
      const isCustom = Boolean((scene as ScriptScene & { isCustomImage?: boolean }).isCustomImage);
      if (!isCustom || !fs.existsSync(imgPath)) {
        renderSvgFileToPng(buildSceneSvg({ ...scene, sceneIndex: idx }, row.title as string, stableScenes.length), imgPath, 1920);
      }

      const { filename: wavName, filePath: wavPath } = resolveSceneAssetFile(id, scene, 'wav');
      const hasWav = fs.existsSync(wavPath);
      return {
        ...scene,
        sceneIndex: idx,
        imagePath: `/api/projects/${id}/assets/${imgName}?v=${stamp}`,
        audioPath: hasWav ? `/api/projects/${id}/assets/${wavName}?v=${stamp}` : undefined,
        voiceStatus: hasWav ? (scene.voiceStatus === 'failed' ? 'failed' : 'ready') : 'pending',
      };
    });

    db.prepare(
      `UPDATE projects SET script_json = ?, format = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`
    ).run(
      JSON.stringify(restoredScenes),
      String(ver.format || row.format || 'educational'),
      new Date().toISOString(),
      id
    );

    addLog('script', `Restored script version #${ver.version_number}`, 'info', id);
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.patch('/api/projects/:id', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const existing = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const body = req.body ?? {};
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : (existing.title as string);
    const hook = typeof body.hook === 'string' ? body.hook.trim() : (existing.hook as string);
    const angle = typeof body.angle === 'string' ? body.angle.trim() : (existing.angle as string);
    const format = typeof body.format === 'string' && body.format.trim() ? body.format.trim() : (existing.format as string);
    const voiceName =
      typeof body.voiceName === 'string' ? body.voiceName : (existing.voice_name as string);
    const voiceStyle =
      typeof body.voiceStyle === 'string' ? body.voiceStyle : (existing.voice_style as string);

    let scriptJson = existing.script_json as string;
    if (Array.isArray(body.script)) {
      const { scenes: stableInput } = ensureScenesHaveStableIds(body.script as ScriptScene[], {
        projectId: id,
      });
      const normalized = stableInput.map((s, idx) => {
        const expectedHash = computeNarrationHash(s.narration, voiceName, voiceStyle);
        const { filename: wavName, filePath: wavPath } = resolveSceneAssetFile(id, s, 'wav');
        const { filename: imgName, filePath: imgPath } = resolveSceneAssetFile(id, s, 'png');
        const hasWav = fs.existsSync(wavPath);
        const isStaleVoice = Boolean(s.voiceNarrationHash && s.voiceNarrationHash !== expectedHash);

        return {
          ...s,
          sceneIndex: idx,
          imagePath: fs.existsSync(imgPath)
            ? s.imagePath?.includes(imgName)
              ? s.imagePath
              : `/api/projects/${id}/assets/${imgName}?v=${Date.now()}`
            : s.imagePath,
          audioPath: hasWav
            ? s.audioPath?.includes(wavName)
              ? s.audioPath
              : `/api/projects/${id}/assets/${wavName}?v=${Date.now()}`
            : undefined,
          voiceStatus: !hasWav
            ? ('pending' as const)
            : isStaleVoice
              ? ('pending' as const)
              : (s.voiceStatus ?? ('ready' as const)),
        };
      });
      scriptJson = JSON.stringify(normalized);
    }

    const seoJson =
      body.seo && typeof body.seo === 'object'
        ? JSON.stringify(body.seo)
        : (existing.seo_json as string);

    let selectedThumbIdx = Number(existing.selected_thumbnail_index ?? 0);
    let thumbnailPath = existing.thumbnail_path as string;
    if (typeof body.selectedThumbnailIndex === 'number') {
      selectedThumbIdx = body.selectedThumbnailIndex;
      const variants = JSON.parse((existing.thumbnail_variants_json as string) || '[]') as Array<{
        imagePath?: string;
      }>;
      if (variants[selectedThumbIdx]?.imagePath) {
        thumbnailPath = variants[selectedThumbIdx].imagePath!;
      }
    }

    const resetApproval =
      Array.isArray(body.script) ||
      (body.seo && typeof body.seo === 'object') ||
      typeof body.visualStyle === 'string' ||
      (body.productionConfig && typeof body.productionConfig === 'object')
        ? 0
        : (existing.approved_for_upload as number);

    let existingProdConfig: Partial<ProductionConfig> = {};
    try {
      existingProdConfig = JSON.parse(String(existing.production_config_json || '{}'));
    } catch {
      existingProdConfig = {};
    }
    const nextVisualStyle =
      typeof body.visualStyle === 'string' && body.visualStyle.trim()
        ? body.visualStyle.trim()
        : String(existing.visual_style || 'cinematic_documentary');
    const mergedProdConfig = normalizeProductionConfig(
      {
        ...existingProdConfig,
        ...(body.productionConfig && typeof body.productionConfig === 'object' ? body.productionConfig : {}),
      },
      nextVisualStyle
    );

    const parsedUpdatedScript = JSON.parse(scriptJson) as ScriptScene[];
    const nextTimeline = buildProjectTimeline({
      scenes: parsedUpdatedScript,
      config: mergedProdConfig,
    });

    if (Array.isArray(body.script) && parsedUpdatedScript.length > 0 && body.saveVersionSnapshot === true) {
      saveScriptVersion({
        projectId: id,
        scriptJson,
        source: 'manual_edit',
        format,
        targetDurationSec: Math.round(nextTimeline.totalDurationSec) || 60,
        tone: voiceStyle,
      });
    }

    db.prepare(
      `UPDATE projects SET
        title = ?, hook = ?, angle = ?, format = ?, voice_name = ?, voice_style = ?,
        visual_style = ?, production_config_json = ?, timeline_json = ?,
        script_json = ?, seo_json = ?, selected_thumbnail_index = ?, thumbnail_path = ?,
        approved_for_upload = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      title,
      hook,
      angle,
      format,
      voiceName,
      voiceStyle,
      mergedProdConfig.visualStyle,
      JSON.stringify(mergedProdConfig),
      JSON.stringify(nextTimeline),
      scriptJson,
      seoJson,
      selectedThumbIdx,
      thumbnailPath,
      resetApproval,
      new Date().toISOString(),
      id
    );

    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/projects/:id', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const dir = getProjectDir(id);
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(id);
    fs.rmSync(dir, { recursive: true, force: true });
    res.json({ deleted: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 1) Generate AI Script (never overwrites prior valid version on error)
app.post('/api/projects/:id/script', async (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const defaults = getAppSettings();
    let targetDurationSec: number;
    try {
      targetDurationSec =
        req.body?.targetDurationSec !== undefined
          ? validateTargetDurationInput(req.body.targetDurationSec, 'targetDurationSec')
          : validateTargetDurationInput(defaults.defaultDurationSec ?? 0, 'defaultDurationSec');
    } catch (validationErr) {
      res.status(400).json({
        error: validationErr instanceof Error ? validationErr.message : String(validationErr),
      });
      return;
    }
    const tone = String(req.body?.tone ?? defaults.defaultTone);
    const format = String(req.body?.format ?? row.format ?? defaults.defaultFormat);
    const visualStyle = String(req.body?.visualStyle ?? row.visual_style ?? defaults.defaultVisualStyle ?? 'cinematic_documentary');

    addLog(
      'script',
      `Generating ${format} script (${targetDurationSec > 0 ? `~${targetDurationSec}s` : 'script-driven pacing'}, style: ${visualStyle}) with Gemini`,
      'info',
      id
    );
    const scenes = await generateVideoScript({
      title: row.title as string,
      niche: row.niche as string,
      topic: row.topic as string,
      angle: (row.angle as string) || (row.hook as string) || (row.topic as string),
      format,
      targetDurationSec,
      tone,
      visualStyle,
    });

    // Preserve previous valid script version if one existed and wasn't saved yet
    const prevScriptStr = (row.script_json as string) || '[]';
    const prevParsed = JSON.parse(prevScriptStr) as unknown[];
    const existingVersions = db
      .prepare(`SELECT COUNT(*) AS cnt FROM script_versions WHERE project_id = ?`)
      .get(id) as { cnt: number };
    if (Array.isArray(prevParsed) && prevParsed.length > 0 && Number(existingVersions?.cnt ?? 0) === 0) {
      saveScriptVersion({
        projectId: id,
        scriptJson: prevScriptStr,
        source: 'manual_edit',
        format: String(row.format || 'educational'),
        targetDurationSec,
        tone,
      });
    }

    // Render initial 1920x1080 scene frames using stable sceneId and project visualStyle
    const stamp = Date.now();
    const { scenes: stableGenerated } = ensureScenesHaveStableIds(scenes, { projectId: id });
    const renderedScenes: ScriptScene[] = stableGenerated.map((scene, idx) => {
      const { filename, filePath } = resolveSceneAssetFile(id, scene, 'png');
      const svg = buildSceneSvg(
        { ...scene, sceneIndex: idx, visualStyle },
        row.title as string,
        stableGenerated.length
      );
      renderSvgFileToPng(svg, filePath, 1920);
      return {
        ...scene,
        sceneIndex: idx,
        assetSource: 'procedural_vector',
        assetProvider: 'procedural_vector',
        imagePath: `/api/projects/${id}/assets/${filename}?v=${stamp}`,
        voiceStatus: 'pending' as const,
      };
    });

    let prodConfigRaw: Partial<ProductionConfig> = {};
    try {
      prodConfigRaw = JSON.parse(String(row.production_config_json || '{}'));
    } catch {
      prodConfigRaw = {};
    }
    const prodConfig = normalizeProductionConfig(prodConfigRaw, visualStyle);
    const timeline = buildProjectTimeline({ scenes: renderedScenes, config: prodConfig });

    const newScriptJson = JSON.stringify(renderedScenes);
    const verNum = saveScriptVersion({
      projectId: id,
      scriptJson: newScriptJson,
      source: 'ai_generate',
      format,
      targetDurationSec,
      tone,
    });

    db.prepare(
      `UPDATE projects SET script_json = ?, format = ?, visual_style = ?, timeline_json = ?, status = 'scripted', approved_for_upload = 0, updated_at = ? WHERE id = ?`
    ).run(newScriptJson, format, prodConfig.visualStyle, JSON.stringify(timeline), new Date().toISOString(), id);

    addLog(
      'script',
      `Saved script v${verNum} (${renderedScenes.length} scenes, ${format}, ~${timeline.totalDurationSec.toFixed(0)}s estimated)`,
      'success',
      id
    );
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated), versionNumber: verNum });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog('script', `Script generation failed (previous script preserved): ${msg}`, 'error', String(req.params.id));
    res.status(500).json({ error: msg });
  }
});

// 2) Regenerate Scene Visuals (1920x1080 PNGs keyed by sceneId, with explicit provider provenance)
app.post('/api/projects/:id/visuals', async (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const rawScenes = JSON.parse((row.script_json as string) || '[]') as ScriptScene[];
    if (!rawScenes.length) {
      res.status(400).json({ error: 'Generate or add script scenes first.' });
      return;
    }

    const visualStyle = String(
      req.body?.visualStyle ?? row.visual_style ?? 'cinematic_documentary'
    );
    const prodConfig = normalizeProductionConfig(undefined, visualStyle);
    const requestedProvider = (req.body?.provider || 'procedural_vector') as VisualProviderId;
    const explicitPaidPermission = Boolean(req.body?.explicitPaidPermission);
    const allowFallbackToProcedural = req.body?.allowFallbackToProcedural !== false;

    const { scenes: stableScenes } = ensureScenesHaveStableIds(rawScenes, { projectId: id });
    const updatedScenes: ScriptScene[] = [];

    for (let idx = 0; idx < stableScenes.length; idx++) {
      const scene = stableScenes[idx];
      if (scene.isCustomImage && !req.body?.overwriteCustom) {
        updatedScenes.push({ ...scene, sceneIndex: idx });
        continue;
      }
      const result = await generateSceneVisualWithProvider({
        projectId: id,
        projectTitle: row.title as string,
        totalScenes: stableScenes.length,
        scene: { ...scene, sceneIndex: idx },
        visualStyle: prodConfig.visualStyle,
        requestedProvider,
        explicitPaidPermission,
        allowFallbackToProcedural,
      });

      if (!result.ok) {
        res.status(400).json({ error: result.error || 'Visual provider unavailable', result });
        return;
      }

      updatedScenes.push({
        ...scene,
        sceneIndex: idx,
        imagePath: result.publicUrl,
        assetSource: result.usedFallback ? 'procedural_vector' : result.providerUsed,
        assetProvider: result.providerUsed,
        licenseAttribution: result.licenseInfo,
      });
    }

    db.prepare(`UPDATE projects SET script_json = ?, visual_style = ?, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(updatedScenes),
      prodConfig.visualStyle,
      new Date().toISOString(),
      id
    );

    addLog('visuals', `Rendered ${updatedScenes.length} 1920x1080 scene graphics (${prodConfig.visualStyle})`, 'success', id);
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 2B) Regenerate Single Scene Visual with Provider & Honest Status Reporting
app.post('/api/projects/:id/scenes/:sceneRef/visual', async (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const sceneRef = String(req.params.sceneRef ?? '').trim();
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const rawScenes = JSON.parse((row.script_json as string) || '[]') as ScriptScene[];
    const { scenes } = ensureScenesHaveStableIds(rawScenes, { projectId: id });
    let sceneIndex = scenes.findIndex((s) => s.sceneId === sceneRef);
    if (sceneIndex === -1 && /^\d+$/.test(sceneRef)) {
      sceneIndex = Number(sceneRef);
    }
    const scene = scenes[sceneIndex];
    if (!scene) {
      res.status(404).json({ error: `Scene ${sceneRef} not found.` });
      return;
    }

    const visualStyle = String(req.body?.visualStyle ?? row.visual_style ?? 'cinematic_documentary');
    const prodConfig = normalizeProductionConfig(undefined, visualStyle);
    const requestedProvider = (req.body?.provider || 'procedural_vector') as VisualProviderId;
    const explicitPaidPermission = Boolean(req.body?.explicitPaidPermission);
    const allowFallbackToProcedural = Boolean(req.body?.allowFallbackToProcedural);

    const result = await generateSceneVisualWithProvider({
      projectId: id,
      projectTitle: row.title as string,
      totalScenes: scenes.length,
      scene: { ...scene, sceneIndex },
      visualStyle: prodConfig.visualStyle,
      requestedProvider,
      explicitPaidPermission,
      allowFallbackToProcedural,
    });

    if (!result.ok) {
      res.status(400).json({ error: result.error, result });
      return;
    }

    scenes[sceneIndex] = {
      ...scene,
      sceneIndex,
      isCustomImage: result.providerUsed === 'user_upload',
      imagePath: result.publicUrl,
      assetSource: result.usedFallback ? 'procedural_vector' : result.providerUsed,
      assetProvider: result.providerUsed,
      licenseAttribution: result.licenseInfo,
    };

    db.prepare(`UPDATE projects SET script_json = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(scenes),
      new Date().toISOString(),
      id
    );

    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated), result });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 3A) Generate AI Voiceovers (WAV) with per-scene immediate SQLite persistence + partial retry
app.post('/api/projects/:id/voiceovers', async (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const rawScenes = JSON.parse((row.script_json as string) || '[]') as ScriptScene[];
    if (!rawScenes.length) {
      res.status(400).json({ error: 'Generate script scenes first before creating voiceovers.' });
      return;
    }

    const { scenes: stableScenes } = ensureScenesHaveStableIds(rawScenes, { projectId: id });
    const voiceName = String(req.body?.voiceName ?? row.voice_name ?? 'Charon');
    const voiceStyle = String(
      req.body?.voiceStyle ?? row.voice_style ?? 'Clear, engaging YouTube documentary narrator'
    );
    const onlyFailed = Boolean(req.body?.onlyFailed);
    const force = Boolean(req.body?.force);
    const ttsSynth =
      (app.locals.generateSpeechWav as typeof generateSpeechWav | undefined) ?? generateSpeechWav;

    addLog(
      'voiceover',
      `${onlyFailed ? 'Retrying remaining/failed' : 'Synthesizing'} AI voiceovers (${voiceName}) for ${stableScenes.length} scenes`,
      'info',
      id
    );

    const workingScenes: ScriptScene[] = stableScenes.map((s, idx) => ({ ...s, sceneIndex: idx }));
    let generatedCount = 0;

    for (let i = 0; i < workingScenes.length; i++) {
      const scene = workingScenes[i];
      const expectedHash = computeNarrationHash(scene.narration, voiceName, voiceStyle);
      const { filename: audioName, filePath: audioFile } = resolveSceneAssetFile(id, scene, 'wav');
      const { filename: imgName, filePath: imgFile } = resolveSceneAssetFile(id, scene, 'png');

      // Skip already-completed scene during retry/incremental run if valid WAV & matching narration hash exist
      if (
        onlyFailed &&
        !force &&
        scene.voiceStatus === 'ready' &&
        scene.voiceNarrationHash === expectedHash &&
        fs.existsSync(audioFile)
      ) {
        const existingCheck = await validateWavAudio(audioFile);
        if (existingCheck.valid) {
          continue;
        }
      }

      try {
        const wavBuffer = await ttsSynth(scene.narration, voiceName, voiceStyle);
        fs.writeFileSync(audioFile, wavBuffer);

        const audioCheck = await validateWavAudio(audioFile);
        if (!audioCheck.valid) {
          throw new Error(`Scene ${i + 1} voiceover failed audio verification: ${audioCheck.reason}`);
        }

        if (!fs.existsSync(imgFile)) {
          const svg = buildSceneSvg({ ...scene, sceneIndex: i }, row.title as string, workingScenes.length);
          renderSvgFileToPng(svg, imgFile, 1920);
        }

        const sceneStamp = Date.now();
        workingScenes[i] = {
          ...scene,
          sceneIndex: i,
          audioPath: `/api/projects/${id}/assets/${audioName}?v=${sceneStamp}`,
          imagePath: scene.imagePath || `/api/projects/${id}/assets/${imgName}?v=${sceneStamp}`,
          durationSec: Number((audioCheck.durationSec + 0.45).toFixed(2)),
          voiceStatus: 'ready',
          voiceError: undefined,
          voiceNarrationHash: expectedHash,
        };
        generatedCount++;

        // Persist immediately after each successful scene so partial failures never lose progress
        db.prepare(
          `UPDATE projects SET voice_name = ?, voice_style = ?, script_json = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`
        ).run(voiceName, voiceStyle, JSON.stringify(workingScenes), new Date().toISOString(), id);
      } catch (sceneErr) {
        const sceneMsg = sceneErr instanceof Error ? sceneErr.message : String(sceneErr);
        workingScenes[i] = {
          ...scene,
          sceneIndex: i,
          voiceStatus: 'failed',
          voiceError: sceneMsg,
        };

        db.prepare(
          `UPDATE projects SET voice_name = ?, voice_style = ?, script_json = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`
        ).run(voiceName, voiceStyle, JSON.stringify(workingScenes), new Date().toISOString(), id);

        addLog(
          'voiceover',
          `Scene ${i + 1} (${scene.sceneId}) voiceover failed (completed scenes preserved): ${sceneMsg}`,
          'error',
          id
        );
        const partialRow = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
          string,
          unknown
        >;
        res.status(500).json({
          error: `Scene ${i + 1} failed: ${sceneMsg}`,
          failedSceneIndex: i,
          failedSceneId: scene.sceneId,
          completedCount: workingScenes.filter((s) => s.voiceStatus === 'ready').length,
          project: parseProjectRow(partialRow),
        });
        return;
      }
    }

    db.prepare(
      `UPDATE projects SET voice_name = ?, voice_style = ?, script_json = ?, status = 'voiced', approved_for_upload = 0, updated_at = ? WHERE id = ?`
    ).run(voiceName, voiceStyle, JSON.stringify(workingScenes), new Date().toISOString(), id);

    addLog(
      'voiceover',
      `Verified WAV voiceovers across ${workingScenes.length} scenes (${generatedCount} newly synthesized)`,
      'success',
      id
    );
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog('voiceover', `Voiceover generation failed: ${msg}`, 'error', String(req.params.id));
    res.status(500).json({ error: msg });
  }
});

// 3B) Regenerate Single Scene Voiceover (accepts stable sceneId or numeric sceneIndex)
app.post('/api/projects/:id/scenes/:sceneRef/voiceover', async (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const sceneRef = String(req.params.sceneRef ?? '').trim();

    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const rawScenes = JSON.parse((row.script_json as string) || '[]') as ScriptScene[];
    const { scenes } = ensureScenesHaveStableIds(rawScenes, { projectId: id });

    let sceneIndex = scenes.findIndex((s) => s.sceneId === sceneRef);
    if (sceneIndex === -1 && /^\d+$/.test(sceneRef)) {
      sceneIndex = Number(sceneRef);
    }

    const scene = scenes[sceneIndex];
    if (!scene) {
      res.status(404).json({ error: `Scene ${sceneRef} not found.` });
      return;
    }

    const narration =
      typeof req.body?.narration === 'string' && req.body.narration.trim()
        ? req.body.narration.trim()
        : scene.narration;
    const voiceName = String(req.body?.voiceName ?? row.voice_name ?? 'Charon');
    const voiceStyle = String(
      req.body?.voiceStyle ?? row.voice_style ?? 'Clear, engaging YouTube documentary narrator'
    );
    const ttsSynth =
      (app.locals.generateSpeechWav as typeof generateSpeechWav | undefined) ?? generateSpeechWav;

    try {
      const wavBuffer = await ttsSynth(narration, voiceName, voiceStyle);
      const { filename: audioName, filePath: audioFile } = resolveSceneAssetFile(id, scene, 'wav');
      fs.writeFileSync(audioFile, wavBuffer);

      const audioCheck = await validateWavAudio(audioFile);
      if (!audioCheck.valid) {
        throw new Error(`Regenerated scene ${sceneIndex + 1} audio failed check: ${audioCheck.reason}`);
      }

      const stamp = Date.now();
      scenes[sceneIndex] = {
        ...scene,
        sceneIndex,
        narration,
        audioPath: `/api/projects/${id}/assets/${audioName}?v=${stamp}`,
        durationSec: Number((audioCheck.durationSec + 0.45).toFixed(2)),
        voiceStatus: 'ready',
        voiceError: undefined,
        voiceNarrationHash: computeNarrationHash(narration, voiceName, voiceStyle),
      };

      db.prepare(
        `UPDATE projects SET voice_name = ?, voice_style = ?, script_json = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`
      ).run(voiceName, voiceStyle, JSON.stringify(scenes), new Date().toISOString(), id);

      addLog(
        'voiceover',
        `Regenerated WAV voiceover for Scene ${sceneIndex + 1} (${audioCheck.durationSec.toFixed(1)}s)`,
        'success',
        id
      );
      const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
        string,
        unknown
      >;
      res.json({ project: parseProjectRow(updated) });
    } catch (sceneErr) {
      const msg = sceneErr instanceof Error ? sceneErr.message : String(sceneErr);
      scenes[sceneIndex] = {
        ...scene,
        sceneIndex,
        narration,
        voiceStatus: 'failed',
        voiceError: msg,
      };
      db.prepare(
        `UPDATE projects SET voice_name = ?, voice_style = ?, script_json = ?, updated_at = ? WHERE id = ?`
      ).run(voiceName, voiceStyle, JSON.stringify(scenes), new Date().toISOString(), id);
      throw sceneErr;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog('voiceover', `Scene voiceover failed: ${msg}`, 'error', String(req.params.id));
    res.status(500).json({ error: msg });
  }
});

// 4) Generate 3 High-CTR Thumbnails (1280x720 PNG)
app.post('/api/projects/:id/thumbnails', async (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    addLog('thumbnail', 'Generating 3 high-CTR 1280x720 thumbnail concepts', 'info', id);
    const visualStyle = String(row.visual_style || 'cinematic_documentary');
    const channelSummary = getConnectedChannelSummary();
    const concepts = await generateThumbnailConcepts({
      title: row.title as string,
      niche: row.niche as string,
      topic: row.topic as string,
      visualStyle,
    });

    const stamp = Date.now();
    const variants = [];
    for (let idx = 0; idx < Math.min(3, concepts.length); idx++) {
      const spec = concepts[idx];
      const filename = `thumb_${idx}.png`;
      const outPath = resolveSafeProjectFile(id, filename);
      const svg = buildThumbnailSvg({
        ...spec,
        visualStyle,
        channelTitle: channelSummary?.channel_title,
      });
      renderSvgFileToPng(svg, outPath, 1280);
      const probe = await probeMedia(outPath);
      if (probe.width !== 1280 || probe.height !== 720) {
        throw new Error(`Thumbnail ${idx + 1} rendered with invalid dimensions ${probe.width}x${probe.height}.`);
      }
      variants.push({
        ...spec,
        imagePath: `/api/projects/${id}/assets/${filename}?v=${stamp}`,
      });
    }

    const selectedIdx = 0;
    const activePath = variants[0]?.imagePath ?? '';

    db.prepare(
      `UPDATE projects SET thumbnail_variants_json = ?, selected_thumbnail_index = ?, thumbnail_path = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`
    ).run(JSON.stringify(variants), selectedIdx, activePath, new Date().toISOString(), id);

    addLog('thumbnail', `Created and verified ${variants.length} 1280x720 thumbnail variants`, 'success', id);
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog('thumbnail', `Thumbnail generation failed: ${msg}`, 'error', String(req.params.id));
    res.status(500).json({ error: msg });
  }
});

// 5) Generate SEO Metadata
app.post('/api/projects/:id/seo', async (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const scenes = JSON.parse((row.script_json as string) || '[]') as ScriptScene[];
    let cursor = 0;
    const chapters = scenes.map((s, idx) => {
      const ch = { timestamp: formatTimestamp(cursor), label: s.sectionLabel || `Part ${idx + 1}` };
      cursor += s.durationSec ?? 12;
      return ch;
    });

    const scriptSummary = scenes.map((s) => s.narration).join(' ').slice(0, 1200);
    const seo = await generateSeoMetadata({
      title: row.title as string,
      niche: row.niche as string,
      topic: row.topic as string,
      chapters: chapters.length ? chapters : [{ timestamp: '00:00', label: 'Introduction' }],
      scriptSummary,
    });

    db.prepare(
      `UPDATE projects SET seo_json = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`
    ).run(JSON.stringify(seo), new Date().toISOString(), id);

    addLog('seo', 'Generated SEO title, timestamped description, tags, and hashtags', 'success', id);
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 5B) Timeline Calculation & Export Subtitles (.srt, .vtt, .ass)
app.get('/api/projects/:id/timeline', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const scenes = JSON.parse((row.script_json as string) || '[]') as ScriptScene[];
    const { scenes: stableScenes } = ensureScenesHaveStableIds(scenes, { projectId: id });
    let prodRaw: Partial<ProductionConfig> = {};
    try {
      prodRaw = JSON.parse((row.production_config_json as string) || '{}');
    } catch {
      prodRaw = {};
    }
    const config = normalizeProductionConfig(prodRaw, String(row.visual_style || 'cinematic_documentary'));
    const timeline = buildProjectTimeline({ scenes: stableScenes, config });
    res.json({ timeline, productionConfig: config });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/projects/:id/timeline', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const scenes = JSON.parse((row.script_json as string) || '[]') as ScriptScene[];
    const { scenes: stableScenes } = ensureScenesHaveStableIds(scenes, { projectId: id });
    let prodRaw: Partial<ProductionConfig> = {};
    try {
      prodRaw = JSON.parse((row.production_config_json as string) || '{}');
    } catch {
      prodRaw = {};
    }
    const visualStyle = String(req.body?.visualStyle ?? row.visual_style ?? 'cinematic_documentary');
    const config = normalizeProductionConfig(
      { ...prodRaw, ...(req.body?.productionConfig || {}) },
      visualStyle
    );
    const timeline = buildProjectTimeline({ scenes: stableScenes, config });
    writeSubtitleExports(id, timeline, config);

    db.prepare(
      `UPDATE projects SET visual_style = ?, production_config_json = ?, timeline_json = ?, updated_at = ? WHERE id = ?`
    ).run(config.visualStyle, JSON.stringify(config), JSON.stringify(timeline), new Date().toISOString(), id);

    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated), timeline });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/projects/:id/subtitles/:format', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const fmt = String(req.params.format || '').toLowerCase();
    if (fmt !== 'srt' && fmt !== 'vtt' && fmt !== 'ass') {
      res.status(400).json({ error: 'Supported subtitle formats are srt, vtt, ass.' });
      return;
    }
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const scenes = JSON.parse((row.script_json as string) || '[]') as ScriptScene[];
    const { scenes: stableScenes } = ensureScenesHaveStableIds(scenes, { projectId: id });
    let prodRaw: Partial<ProductionConfig> = {};
    try {
      prodRaw = JSON.parse((row.production_config_json as string) || '{}');
    } catch {
      prodRaw = {};
    }
    const config = normalizeProductionConfig(prodRaw, String(row.visual_style || 'cinematic_documentary'));
    const timeline = buildProjectTimeline({ scenes: stableScenes, config });

    const content =
      fmt === 'srt'
        ? buildSrtSubtitlesFromTimeline(timeline)
        : fmt === 'vtt'
          ? buildVttSubtitlesFromTimeline(timeline)
          : buildAssSubtitlesFromTimeline(timeline, config.captionConfig);

    const mime =
      fmt === 'vtt' ? 'text/vtt; charset=utf-8' : fmt === 'srt' ? 'application/x-subrip; charset=utf-8' : 'text/plain; charset=utf-8';
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Disposition', `attachment; filename="subtitles_${id}.${fmt}"`);
    res.send(content);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/projects/:id/providers', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const ledger = getProjectProviderRuns(id);
    res.json({
      providers: getProviderRegistryStatus(),
      ...ledger,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 6) Synchronous Render Endpoint (preserved for existing workflows & upgraded to Stage 2 cinematic pipeline)
app.post('/api/projects/:id/render', async (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const rawScenes = JSON.parse((row.script_json as string) || '[]') as ScriptScene[];
    if (!rawScenes.length) {
      res.status(400).json({ error: 'Script scenes are required before rendering.' });
      return;
    }

    const { scenes } = ensureScenesHaveStableIds(rawScenes, { projectId: id });
    const defaults = getAppSettings();
    const burnCaptions =
      req.body?.burnCaptions !== undefined ? Boolean(req.body.burnCaptions) : defaults.defaultBurnCaptions;
    const ambientBed =
      req.body?.ambientBed !== undefined ? Boolean(req.body.ambientBed) : defaults.defaultAmbientBed;

    let prodRaw: Partial<ProductionConfig> = {};
    try {
      prodRaw = JSON.parse((row.production_config_json as string) || '{}');
    } catch {
      prodRaw = {};
    }
    const visualStyle = String(req.body?.visualStyle ?? row.visual_style ?? 'cinematic_documentary');
    const prodConfig = normalizeProductionConfig(
      { ...prodRaw, ...(req.body?.productionConfig || {}) },
      visualStyle
    );

    const voiceName = String(row.voice_name || defaults.defaultVoiceName);
    const voiceStyle = String(row.voice_style || defaults.defaultVoiceStyle);
    const ttsSynth =
      (app.locals.generateSpeechWav as typeof generateSpeechWav | undefined) ?? generateSpeechWav;
    const stamp = Date.now();
    for (let i = 0; i < scenes.length; i++) {
      const { filePath: audioFile } = resolveSceneAssetFile(id, scenes[i], 'wav');
      if (!fs.existsSync(audioFile)) {
        addLog('voiceover', `Auto-generating missing voiceover for scene ${i + 1}`, 'info', id);
        const wav = await ttsSynth(scenes[i].narration, voiceName, voiceStyle);
        fs.writeFileSync(audioFile, wav);
      }
      const { filePath: imgFile } = resolveSceneAssetFile(id, scenes[i], 'png');
      if (!fs.existsSync(imgFile)) {
        const svg = buildSceneSvg(
          { ...scenes[i], sceneIndex: i, visualStyle: prodConfig.visualStyle },
          row.title as string,
          scenes.length
        );
        renderSvgFileToPng(svg, imgFile, 1920);
      }
    }

    const channelSummary = getConnectedChannelSummary();
    const customAudioPath = String(row.custom_audio_path || '').trim();
    const customAudioFilename = customAudioPath
      ? customAudioPath.split(/[?#]/)[0].split('/').pop()
      : undefined;

    const build = await synthesizeProjectVideo({
      projectId: id,
      videoTitle: row.title as string,
      scenes,
      burnCaptions,
      ambientBed,
      productionConfig: prodConfig,
      visualStyle: prodConfig.visualStyle,
      channelTitle: channelSummary?.channel_title,
      customAudioFilename,
    });

    let thumbVariants = JSON.parse((row.thumbnail_variants_json as string) || '[]') as Array<{
      imagePath?: string;
    }>;
    let thumbPath = (row.thumbnail_path as string) || '';
    let selectedThumbIdx = Number(row.selected_thumbnail_index ?? 0);

    if (!thumbVariants.length || !thumbPath) {
      const concepts = await generateThumbnailConcepts({
        title: row.title as string,
        niche: row.niche as string,
        topic: row.topic as string,
        visualStyle: prodConfig.visualStyle,
      });
      thumbVariants = concepts.slice(0, 3).map((spec, idx) => {
        const filename = `thumb_${idx}.png`;
        const outPath = resolveSafeProjectFile(id, filename);
        renderSvgFileToPng(
          buildThumbnailSvg({
            ...spec,
            visualStyle: prodConfig.visualStyle,
            channelTitle: channelSummary?.channel_title,
          }),
          outPath,
          1280
        );
        return { ...spec, imagePath: `/api/projects/${id}/assets/${filename}?v=${stamp}` };
      });
      selectedThumbIdx = 0;
      thumbPath = thumbVariants[0]?.imagePath ?? '';
    }

    let seo = JSON.parse((row.seo_json as string) || '{}') as Partial<SeoMetadata>;
    if (!seo.title || !seo.description) {
      seo = await generateSeoMetadata({
        title: row.title as string,
        niche: row.niche as string,
        topic: row.topic as string,
        chapters: build.chapters,
        scriptSummary: build.scenes.map((s) => s.narration).join(' ').slice(0, 1200),
      });
    }

    const thumbFilename = (thumbPath.split(/[?#]/)[0].split('/').pop() || 'thumb_0.png').trim();
    const qa = await validateVideoQuality({
      projectId: id,
      seo,
      thumbnailFilename: thumbFilename,
      scenes: build.scenes,
      expectedTimelineDurationSec: build.timeline.totalDurationSec,
      expectedBodyRange: computeBodyRangeFromTimeline(build.timeline),
    });

    db.prepare(
      `UPDATE projects SET
        script_json = ?, seo_json = ?, qa_json = ?, visual_style = ?,
        production_config_json = ?, timeline_json = ?,
        thumbnail_variants_json = ?, selected_thumbnail_index = ?, thumbnail_path = ?,
        video_path = ?, video_hash = ?, duration_sec = ?,
        status = ?, approved_for_upload = 0, approved_at = '', updated_at = ?
       WHERE id = ?`
    ).run(
      JSON.stringify(build.scenes),
      JSON.stringify(seo),
      JSON.stringify(qa),
      prodConfig.visualStyle,
      JSON.stringify(prodConfig),
      JSON.stringify(build.timeline),
      JSON.stringify(thumbVariants),
      selectedThumbIdx,
      thumbPath,
      `${build.videoPath}?v=${stamp}`,
      build.videoHash,
      build.durationSec,
      qa.passed ? 'ready_for_approval' : 'qa_attention',
      new Date().toISOString(),
      id
    );

    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog('video_render', `Video render failed: ${msg}`, 'error', String(req.params.id));
    res.status(500).json({ error: msg });
  }
});

// 6B) Persisted Chunked Render Job API (Start, Poll, Resume, Cancel)
app.post('/api/projects/:id/render-jobs', async (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const rawScenes = JSON.parse((row.script_json as string) || '[]') as ScriptScene[];
    if (!rawScenes.length) {
      res.status(400).json({ error: 'Script scenes are required before starting a render job.' });
      return;
    }

    const defaults = getAppSettings();
    const burnCaptions =
      req.body?.burnCaptions !== undefined ? Boolean(req.body.burnCaptions) : defaults.defaultBurnCaptions;
    const ambientBed =
      req.body?.ambientBed !== undefined ? Boolean(req.body.ambientBed) : defaults.defaultAmbientBed;

    let prodRaw: Partial<ProductionConfig> = {};
    try {
      prodRaw = JSON.parse((row.production_config_json as string) || '{}');
    } catch {
      prodRaw = {};
    }
    const visualStyle = String(req.body?.visualStyle ?? row.visual_style ?? 'cinematic_documentary');
    const prodConfig = normalizeProductionConfig(
      { ...prodRaw, ...(req.body?.productionConfig || {}) },
      visualStyle
    );

    db.prepare(
      `UPDATE projects SET visual_style = ?, production_config_json = ?, updated_at = ? WHERE id = ?`
    ).run(prodConfig.visualStyle, JSON.stringify(prodConfig), new Date().toISOString(), id);

    const job = createRenderJobRecord({
      projectId: id,
      scenes: rawScenes,
      burnCaptions,
      ambientBed,
      productionConfig: prodConfig,
      visualStyle: prodConfig.visualStyle,
    });

    const ttsSynth = app.locals.generateSpeechWav as typeof generateSpeechWav | undefined;

    if (req.body?.wait === true) {
      const completedJob = await runRenderJobPipeline(job.id, { ttsSynth });
      const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
        string,
        unknown
      >;
      res.json({ job: completedJob, project: parseProjectRow(updated) });
      return;
    }

    startBackgroundRenderJob(job.id, { ttsSynth });
    res.status(202).json({ job });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/projects/:id/render-jobs', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    res.json({ jobs: listProjectRenderJobs(id) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/render-jobs/:jobId', (req: Request, res: Response) => {
  try {
    const jobId = assertSafeId(String(req.params.jobId));
    const job = getRenderJob(jobId);
    if (!job) {
      res.status(404).json({ error: 'Render job not found' });
      return;
    }
    res.json({ job });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/render-jobs/:jobId/resume', async (req: Request, res: Response) => {
  try {
    const jobId = assertSafeId(String(req.params.jobId));
    const existing = getRenderJob(jobId);
    if (!existing) {
      res.status(404).json({ error: 'Render job not found' });
      return;
    }
    db.prepare(
      `UPDATE render_jobs SET cancel_requested = 0, status = 'queued', last_error = '', updated_at = ? WHERE id = ?`
    ).run(new Date().toISOString(), jobId);

    const ttsSynth = app.locals.generateSpeechWav as typeof generateSpeechWav | undefined;

    if (req.body?.wait === true) {
      const finished = await runRenderJobPipeline(jobId, { ttsSynth });
      const updated = db
        .prepare(`SELECT * FROM projects WHERE id = ?`)
        .get(existing.project_id) as Record<string, unknown>;
      res.json({ job: finished, project: parseProjectRow(updated) });
      return;
    }

    startBackgroundRenderJob(jobId, { ttsSynth });
    res.status(202).json({ job: getRenderJob(jobId) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/render-jobs/:jobId/cancel', (req: Request, res: Response) => {
  try {
    const jobId = assertSafeId(String(req.params.jobId));
    const job = cancelRenderJob(jobId);
    if (!job) {
      res.status(404).json({ error: 'Render job not found' });
      return;
    }
    res.json({ job });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 7) Re-run QA Validation
app.post('/api/projects/:id/validate', async (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const seo = JSON.parse((row.seo_json as string) || '{}') as Partial<SeoMetadata>;
    const rawScenes = JSON.parse((row.script_json as string) || '[]') as ScriptScene[];
    const { scenes } = ensureScenesHaveStableIds(rawScenes, { projectId: id });
    const thumbPath = (row.thumbnail_path as string) || '';
    const thumbFilename = thumbPath.split(/[?#]/)[0].split('/').pop() || '';
    let expectedTimelineDurationSec: number | undefined;
    let expectedBodyRange: { startSec: number; endSec: number } | undefined;
    try {
      const t = JSON.parse(String(row.timeline_json || '{}')) as {
        totalDurationSec?: number;
        introDurationSec?: number;
        outroDurationSec?: number;
      };
      if (typeof t.totalDurationSec === 'number' && t.totalDurationSec > 0) {
        expectedTimelineDurationSec = t.totalDurationSec;
        expectedBodyRange = computeBodyRangeFromTimeline(t);
      }
    } catch {
      expectedTimelineDurationSec = undefined;
      expectedBodyRange = undefined;
    }

    const qa = await validateVideoQuality({
      projectId: id,
      seo,
      thumbnailFilename: thumbFilename,
      scenes,
      expectedTimelineDurationSec,
      expectedBodyRange,
    });

    db.prepare(
      `UPDATE projects SET qa_json = ?, status = ?, approved_for_upload = CASE WHEN ? = 1 THEN approved_for_upload ELSE 0 END, updated_at = ? WHERE id = ?`
    ).run(JSON.stringify(qa), qa.passed ? 'ready_for_approval' : 'qa_attention', qa.passed ? 1 : 0, new Date().toISOString(), id);

    addLog(
      'qa',
      `Quality validation completed: ${qa.passed ? 'PASSED' : 'FAILED'}`,
      qa.passed ? 'success' : 'warn',
      id
    );
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 8) Explicit Preview Approval Gate
app.post('/api/projects/:id/approve', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const qa = JSON.parse((row.qa_json as string) || '{}') as { passed?: boolean };
    if (!qa.passed) {
      res.status(400).json({ error: 'Video must pass all critical quality validation checks before approval.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE projects SET approved_for_upload = 1, approved_at = ?, status = 'approved', updated_at = ? WHERE id = ?`
    ).run(now, now, id);

    addLog('approval', 'User explicitly approved preview, thumbnail, and SEO metadata for upload', 'success', id);
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 9) Custom Thumbnail or Scene Image Upload (validated magic bytes + ffprobe dimensions)
app.post('/api/projects/:id/custom-asset', async (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const kind = req.body?.kind === 'scene' ? 'scene' : 'thumbnail';
    const sceneIndex = Number(req.body?.sceneIndex ?? 0);
    const dataUrl = String(req.body?.dataUrl ?? '');
    const match = dataUrl.match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      res.status(400).json({ error: 'Only base64 PNG or JPEG images are accepted.' });
      return;
    }

    const mime = match[1] as 'image/png' | 'image/jpeg';
    const buf = Buffer.from(match[2], 'base64');
    if (buf.byteLength > 2 * 1024 * 1024 && kind === 'thumbnail') {
      res.status(400).json({ error: 'YouTube thumbnails must be under 2 MB.' });
      return;
    }
    if (buf.byteLength > 8 * 1024 * 1024) {
      res.status(400).json({ error: 'Image must be under 8 MB.' });
      return;
    }

    const validated = await validateUploadedImageAsset(buf, kind, mime);
    const stamp = Date.now();

    if (kind === 'thumbnail') {
      const filename = `custom_thumb.${validated.ext}`;
      const file = resolveSafeProjectFile(id, filename);
      fs.writeFileSync(file, validated.normalizedBuffer);
      const assetUrl = `/api/projects/${id}/assets/${filename}?v=${stamp}`;
      db.prepare(
        `UPDATE projects SET thumbnail_path = ?, selected_thumbnail_index = -1, approved_for_upload = 0, updated_at = ? WHERE id = ?`
      ).run(assetUrl, new Date().toISOString(), id);
      addLog(
        'thumbnail',
        `Uploaded custom ${validated.width}x${validated.height} thumbnail`,
        'info',
        id
      );
    } else {
      const rawScenes = JSON.parse((row.script_json as string) || '[]') as ScriptScene[];
      const { scenes } = ensureScenesHaveStableIds(rawScenes, { projectId: id });
      const requestedSceneId = typeof req.body?.sceneId === 'string' ? req.body.sceneId.trim() : '';
      let targetIdx = requestedSceneId
        ? scenes.findIndex((s) => s.sceneId === requestedSceneId)
        : Math.max(0, Math.floor(sceneIndex));
      if (targetIdx < 0 || !scenes[targetIdx]) {
        res.status(404).json({ error: 'Target scene not found for custom visual upload.' });
        return;
      }
      const targetScene = scenes[targetIdx];
      const { filename, filePath } = resolveSceneAssetFile(id, targetScene, 'png');
      fs.writeFileSync(filePath, validated.normalizedBuffer);
      (scenes[targetIdx] as ScriptScene & { isCustomImage?: boolean }).isCustomImage = true;
      scenes[targetIdx].imagePath = `/api/projects/${id}/assets/${filename}?v=${stamp}`;
      scenes[targetIdx].assetSource = 'user_upload';
      scenes[targetIdx].assetProvider = 'user_upload';
      scenes[targetIdx].licenseAttribution = 'User-supplied image asset';
      recordProviderRun({
        projectId: id,
        sceneId: targetScene.sceneId,
        provider: 'user_upload',
        assetKind: 'visual',
        status: 'completed',
        assetPath: scenes[targetIdx].imagePath,
        provenance: 'User-Provided Media Asset (Normalized PNG)',
        licenseInfo: 'User supplied asset',
      });
      db.prepare(`UPDATE projects SET script_json = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`).run(
        JSON.stringify(scenes),
        new Date().toISOString(),
        id
      );
      addLog(
        'visuals',
        `Uploaded and normalized ${validated.width}x${validated.height} PNG visual for Scene ${targetIdx + 1} (${targetScene.sceneId})`,
        'info',
        id
      );
    }

    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 9B) Custom Background Audio Track Upload (MP3/WAV)
app.post('/api/projects/:id/custom-audio', async (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const clear = Boolean(req.body?.clear);
    if (clear) {
      db.prepare(`UPDATE projects SET custom_audio_path = '', updated_at = ? WHERE id = ?`).run(
        new Date().toISOString(),
        id
      );
      const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
        string,
        unknown
      >;
      res.json({ project: parseProjectRow(updated) });
      return;
    }

    const dataUrl = String(req.body?.dataUrl ?? '');
    const match = dataUrl.match(/^data:audio\/(?:mpeg|mp3|wav|x-wav);base64,([A-Za-z0-9+/=]+)$/i);
    if (!match) {
      res.status(400).json({ error: 'Only base64 MP3 or WAV audio tracks are accepted.' });
      return;
    }
    const declaredExt = dataUrl.toLowerCase().includes('wav') ? 'wav' : 'mp3';
    const buf = Buffer.from(match[1], 'base64');
    if (buf.byteLength > 10 * 1024 * 1024) {
      res.status(400).json({ error: 'Background audio upload must be under 10 MB.' });
      return;
    }

    const validated = await validateUploadedAudioAsset(buf, declaredExt);
    const filename = 'custom_bg_audio.wav';
    const outFile = resolveSafeProjectFile(id, filename);
    fs.writeFileSync(outFile, validated.normalizedPathBuf);
    const publicUrl = `/api/projects/${id}/assets/${filename}?v=${Date.now()}`;

    recordProviderRun({
      projectId: id,
      provider: 'user_audio_upload',
      assetKind: 'audio',
      status: 'completed',
      assetPath: publicUrl,
      provenance: 'User-Supplied Licensed Background Track (48kHz WAV normalized)',
      licenseInfo: String(req.body?.licenseNote || 'User supplied licensed track'),
    });

    db.prepare(`UPDATE projects SET custom_audio_path = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`).run(
      publicUrl,
      new Date().toISOString(),
      id
    );
    addLog(
      'audio',
      `Uploaded licensed background audio track (${validated.durationSec.toFixed(1)}s)`,
      'success',
      id
    );

    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Record<
      string,
      unknown
    >;
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 10) Serve Safe Assets & Range-Streamed Video
app.get('/api/projects/:id/assets/:filename', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const filename = path.basename(String(req.params.filename));
    if (!/\.(png|jpg|jpeg|wav)$/i.test(filename)) {
      res.status(400).json({ error: 'Unsupported asset type' });
      return;
    }
    const filePath = resolveSafeProjectFile(id, filename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Asset not found' });
      return;
    }
    res.sendFile(filePath);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/projects/:id/video', (req: Request, res: Response) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const filePath = resolveSafeProjectFile(id, 'master.mp4');
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Video not rendered yet' });
      return;
    }

    const stat = fs.statSync(filePath);
    const total = stat.size;
    const range = req.headers.range;

    if (range) {
      const rangeMatch = String(range).trim().match(/^bytes=(\d*)-(\d*)$/);
      if (!rangeMatch) {
        res.status(416).set('Content-Range', `bytes */${total}`).end();
        return;
      }

      const [, startStr, endStr] = rangeMatch;
      if (!startStr && !endStr) {
        res.status(416).set('Content-Range', `bytes */${total}`).end();
        return;
      }

      let start: number;
      let end: number;

      if (!startStr && endStr) {
        const suffixLength = Number(endStr);
        if (!Number.isInteger(suffixLength) || suffixLength <= 0 || total === 0) {
          res.status(416).set('Content-Range', `bytes */${total}`).end();
          return;
        }
        start = Math.max(0, total - suffixLength);
        end = total - 1;
      } else {
        start = Number(startStr);
        end = endStr ? Math.min(total - 1, Number(endStr)) : total - 1;
      }

      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 0 ||
        start >= total ||
        end < start ||
        end >= total
      ) {
        res.status(416).set('Content-Range', `bytes */${total}`).end();
        return;
      }

      res.status(206).set({
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(end - start + 1),
        'Content-Type': 'video/mp4',
      });
      const stream = fs.createReadStream(filePath, { start, end });
      res.on('close', () => {
        if (!stream.destroyed) stream.destroy();
      });
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.end();
      });
      stream.pipe(res);
    } else {
      res.status(200).set({
        'Content-Length': String(total),
        'Content-Type': 'video/mp4',
        'Accept-Ranges': 'bytes',
      });
      const stream = fs.createReadStream(filePath);
      res.on('close', () => {
        if (!stream.destroyed) stream.destroy();
      });
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.end();
      });
      stream.pipe(res);
    }
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ==========================================
// YOUTUBE OAUTH, UPLOAD, SCHEDULING & ANALYTICS
// ==========================================
app.get('/api/youtube/status', (req: Request, res: Response) => {
  const origin = getRequestOrigin(req);
  res.json({
    oauthConfigured: isYouTubeOAuthConfigured(),
    tokenEncryptionConfigured: isTokenEncryptionConfigured(),
    callbacks: getOAuthCallbackUrls(origin),
    channel: getConnectedChannelSummary(),
    quota: getQuotaStatus(),
  });
});

app.get('/api/youtube/auth-url', (req: Request, res: Response) => {
  try {
    const origin = getRequestOrigin(req);
    const url = createYouTubeAuthUrl(origin, origin);
    res.json({ url });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

const oauthCallbackHandler = async (req: Request, res: Response) => {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const oauthError = typeof req.query.error === 'string' ? req.query.error : '';

  if (oauthError) {
    const targetOrigin = consumeOAuthStateOrigin(state);
    const postMsgScript = targetOrigin
      ? `if (window.opener) {
          window.opener.postMessage({ type: 'YOUTUBE_OAUTH_ERROR', error: ${JSON.stringify(oauthError)} }, ${JSON.stringify(targetOrigin)});
          setTimeout(() => window.close(), 1200);
        }`
      : '';
    res.status(400).send(`
      <html><body style="font-family:sans-serif;padding:32px;background:#0f172a;color:#f8fafc;">
        <h2>YouTube Authorization Cancelled</h2>
        <p>Error: ${oauthError.replace(/[<>&]/g, '')}</p>
        <script>${postMsgScript}</script>
      </body></html>
    `);
    return;
  }

  try {
    const channel = await handleYouTubeOAuthCallback(code, state);
    res.send(`
      <html><body style="font-family:sans-serif;padding:32px;background:#0f172a;color:#f8fafc;">
        <h2>Connected ${channel.channelTitle.replace(/[<>&]/g, '')}</h2>
        <p>YouTube authorization succeeded. Returning to AI YouTube Agent...</p>
        <script>
          if (window.opener) {
            window.opener.postMessage({ type: 'YOUTUBE_OAUTH_SUCCESS', channel: ${JSON.stringify({
              channelId: channel.channelId,
              channelTitle: channel.channelTitle,
            })} }, ${JSON.stringify(channel.targetOrigin)});
            window.close();
          } else {
            window.location.href = '/';
          }
        </script>
      </body></html>
    `);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const fallbackOrigin = consumeOAuthStateOrigin(state);
    const postMsgScript = fallbackOrigin
      ? `if (window.opener) {
          window.opener.postMessage({ type: 'YOUTUBE_OAUTH_ERROR', error: ${JSON.stringify(msg)} }, ${JSON.stringify(fallbackOrigin)});
        }`
      : '';
    res.status(400).send(`
      <html><body style="font-family:sans-serif;padding:32px;background:#0f172a;color:#f8fafc;">
        <h2>YouTube Connection Failed</h2>
        <p>${msg.replace(/[<>&]/g, '')}</p>
        <script>${postMsgScript}</script>
      </body></html>
    `);
  }
};

app.get(['/auth/youtube/callback', '/auth/youtube/callback/'], oauthCallbackHandler);

app.post('/api/youtube/disconnect', (_req: Request, res: Response) => {
  disconnectYouTubeChannel();
  res.json({ disconnected: true });
});

app.post('/api/youtube/refresh-channel', async (_req: Request, res: Response) => {
  try {
    const channel = await refreshChannelStats();
    res.json({ channel });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/uploads', (_req: Request, res: Response) => {
  const rows = db
    .prepare(
      `SELECT u.*, p.title as project_title, p.niche as project_niche, p.thumbnail_path as project_thumbnail
       FROM upload_jobs u
       LEFT JOIN projects p ON u.project_id = p.id
       ORDER BY u.created_at DESC`
    )
    .all();
  res.json({ uploads: rows, quota: getQuotaStatus() });
});

app.post('/api/uploads', (req: Request, res: Response) => {
  try {
    const projectId = assertSafeId(String(req.body?.projectId ?? ''));
    if (req.body?.visibility === 'public') {
      res.status(400).json({
        error: 'Initial upload must be Private or Unlisted. Publishing publicly requires separate explicit confirmation after upload.',
      });
      return;
    }
    const visibility = req.body?.visibility === 'unlisted' ? 'unlisted' : 'private';

    const outcome = withTransaction((trx) => {
      const project = trx.prepare(`SELECT * FROM projects WHERE id = ?`).get(projectId) as
        | {
            id: string;
            video_hash: string;
            approved_for_upload: number;
            qa_json: string;
          }
        | undefined;

      if (!project) {
        return { kind: 'error' as const, status: 404, error: 'Project not found' };
      }
      if (project.approved_for_upload !== 1) {
        return { kind: 'error' as const, status: 400, error: 'Preview must be explicitly approved before uploading.' };
      }
      const qa = JSON.parse(project.qa_json || '{}') as { passed?: boolean };
      if (!qa.passed) {
        return { kind: 'error' as const, status: 400, error: 'Video must pass quality validation before uploading.' };
      }
      if (!getConnectedChannelSummary()) {
        return { kind: 'error' as const, status: 400, error: 'Connect a YouTube channel via OAuth 2.0 before uploading.' };
      }

      const idempotencyKey = `${projectId}:${project.video_hash || 'v1'}`;
      const existing = trx
        .prepare(`SELECT * FROM upload_jobs WHERE idempotency_key = ?`)
        .get(idempotencyKey) as { id: string; status: string; youtube_video_id: string } | undefined;

      if (existing) {
        if (existing.youtube_video_id) {
          return {
            kind: 'conflict' as const,
            error: `Duplicate upload prevented: this rendered video is already on YouTube (ID: ${existing.youtube_video_id}).`,
            job: existing,
          };
        }
        if (existing.status === 'uploading' || isUploadActive(existing.id)) {
          return {
            kind: 'conflict' as const,
            error: `Upload job ${existing.id} is already in progress.`,
            job: existing,
          };
        }
        return { kind: 'resume' as const, job: existing };
      }

      const jobId = `upl_${crypto.randomBytes(6).toString('hex')}`;
      const now = new Date().toISOString();
      const masterFile = resolveSafeProjectFile(projectId, 'master.mp4');
      const totalBytes = fs.existsSync(masterFile) ? fs.statSync(masterFile).size : 0;

      trx
        .prepare(
          `INSERT INTO upload_jobs (
            id, project_id, idempotency_key, bytes_uploaded, total_bytes,
            visibility, status, created_at, updated_at
          ) VALUES (?, ?, ?, 0, ?, ?, 'queued', ?, ?)`
        )
        .run(jobId, projectId, idempotencyKey, totalBytes, visibility, now, now);

      const job = trx.prepare(`SELECT * FROM upload_jobs WHERE id = ?`).get(jobId) as Record<string, unknown>;
      return { kind: 'created' as const, jobId, job };
    });

    if (outcome.kind === 'error') {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    if (outcome.kind === 'conflict') {
      res.status(409).json({ error: outcome.error, job: outcome.job });
      return;
    }
    if (outcome.kind === 'resume') {
      runResumableUpload(outcome.job.id).catch(() => {});
      res.json({ job: outcome.job, resumed: true });
      return;
    }

    runResumableUpload(outcome.jobId).catch(() => {});
    res.status(202).json({ job: outcome.job });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/uploads/:jobId/resume', (req: Request, res: Response) => {
  try {
    const jobId = assertSafeId(String(req.params.jobId));
    const job = db.prepare(`SELECT * FROM upload_jobs WHERE id = ?`).get(jobId) as
      | { id: string; status: string; youtube_video_id: string }
      | undefined;
    if (!job) {
      res.status(404).json({ error: 'Upload job not found' });
      return;
    }
    if (job.status === 'uploading' || isUploadActive(jobId)) {
      res.status(409).json({ error: `Upload job ${jobId} is already active.` });
      return;
    }
    if (job.youtube_video_id && ['uploaded', 'published', 'scheduled'].includes(job.status)) {
      res.status(409).json({ error: `Upload job ${jobId} already completed (${job.youtube_video_id}).` });
      return;
    }
    runResumableUpload(jobId).catch(() => {});
    res.json({ resuming: true, jobId });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/uploads/:jobId/publish', async (req: Request, res: Response) => {
  try {
    const jobId = assertSafeId(String(req.params.jobId));
    const visibility = req.body?.visibility;
    if (!['private', 'unlisted', 'public'].includes(visibility)) {
      res.status(400).json({ error: 'Visibility must be private, unlisted, or public.' });
      return;
    }
    const publishAt = typeof req.body?.publishAt === 'string' && req.body.publishAt ? req.body.publishAt : undefined;
    const explicitPublishApproval = Boolean(req.body?.explicitPublishApproval);

    const result = await publishOrScheduleYouTubeVideo(jobId, {
      visibility,
      publishAt,
      explicitPublishApproval,
    });
    res.json({ result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/analytics', async (req: Request, res: Response) => {
  try {
    const days = Math.min(90, Math.max(7, Number(req.query.days ?? 28)));
    const data = await fetchYouTubeAnalytics(days);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ==========================================
// VITE / STATIC SERVING
// ==========================================
async function startServer() {
  reconcileInterruptedJobs();
  startBackgroundScheduler();

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AI YouTube Agent running on http://0.0.0.0:${PORT}`);
  });
}

if (process.env.SKIP_SERVER_LISTEN !== '1') {
  startServer();
}
