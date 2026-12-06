import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import { addLog, db, getAppSettings, resolveSafeProjectFile } from './db.ts';
import type { ScriptScene } from './gemini.ts';
import { buildSceneSvg, renderSvgFileToPng } from './svgRenderer.ts';
import type { VisualStyleId } from './timeline.ts';

const execFileAsync = promisify(execFile);

async function writeNormalizedScenePng(buf: Buffer, outPath: string): Promise<void> {
  const isPng =
    buf.byteLength >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47;
  if (isPng) {
    fs.writeFileSync(outPath, buf);
    return;
  }
  const tmpIn = `${outPath}.raw_${Date.now()}.tmp`;
  fs.writeFileSync(tmpIn, buf);
  try {
    await execFileAsync('ffmpeg', ['-y', '-i', tmpIn, '-frames:v', '1', outPath]);
  } finally {
    fs.rmSync(tmpIn, { force: true });
  }
}

export type VisualProviderId =
  | 'procedural_vector'
  | 'user_upload'
  | 'pexels_stock'
  | 'pixabay_stock'
  | 'gemini_image'
  | 'gemini_video';

export type AudioProviderId = 'procedural_ambient' | 'user_audio_upload';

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
  updated_at: string;
}

export function getProviderRegistryStatus(): ProviderStatusInfo[] {
  const settings = getAppSettings();
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const hasGemini = Boolean(geminiKey && geminiKey !== 'MY_GEMINI_API_KEY');
  const hasPexels = Boolean(process.env.PEXELS_API_KEY?.trim());
  const hasPixabay = Boolean(process.env.PIXABAY_API_KEY?.trim());

  return [
    {
      id: 'procedural_vector',
      label: 'Procedural Cinematic Vector Graphics (Local Fallback)',
      kind: 'visual',
      available: true,
      requiresPaidApproval: false,
      paidApproved: true,
      credentialsConfigured: true,
      estimatedCostPerUnitUsd: 0,
      provenanceLabel: 'Procedural SVG Motion Graphics (@resvg/resvg-js)',
      statusMessage: 'Always available offline. Generates style-matched vector scenes, not AI photography.',
    },
    {
      id: 'user_upload',
      label: 'User-Uploaded Scene Media (PNG/JPG)',
      kind: 'visual',
      available: true,
      requiresPaidApproval: false,
      paidApproved: true,
      credentialsConfigured: true,
      estimatedCostPerUnitUsd: 0,
      provenanceLabel: 'User-Provided Media Asset',
      statusMessage: 'Ready for direct PNG/JPEG uploads normalized to 16:9 studio assets.',
    },
    {
      id: 'pexels_stock',
      label: 'Pexels Licensed Stock Media API',
      kind: 'visual',
      available: hasPexels,
      requiresPaidApproval: false,
      paidApproved: true,
      credentialsConfigured: hasPexels,
      estimatedCostPerUnitUsd: 0,
      provenanceLabel: 'Pexels Stock License (Attribution Recorded)',
      statusMessage: hasPexels
        ? 'Configured via PEXELS_API_KEY.'
        : 'Unavailable: PEXELS_API_KEY is not configured in environment secrets.',
    },
    {
      id: 'pixabay_stock',
      label: 'Pixabay Licensed Stock Media API',
      kind: 'visual',
      available: hasPixabay,
      requiresPaidApproval: false,
      paidApproved: true,
      credentialsConfigured: hasPixabay,
      estimatedCostPerUnitUsd: 0,
      provenanceLabel: 'Pixabay Content License (Attribution Recorded)',
      statusMessage: hasPixabay
        ? 'Configured via PIXABAY_API_KEY.'
        : 'Unavailable: PIXABAY_API_KEY is not configured in environment secrets.',
    },
    {
      id: 'gemini_image',
      label: 'Gemini AI Image Generation (gemini-3.1-flash-lite-image)',
      kind: 'visual',
      available: hasGemini && settings.allowPaidImageProvider,
      requiresPaidApproval: true,
      paidApproved: settings.allowPaidImageProvider,
      credentialsConfigured: hasGemini,
      estimatedCostPerUnitUsd: 0.04,
      provenanceLabel: 'AI-Generated Image (Gemini Image Model)',
      statusMessage: !hasGemini
        ? 'Unavailable: GEMINI_API_KEY missing.'
        : settings.allowPaidImageProvider
          ? 'Enabled by user paid-provider preference; executes only on explicit image request.'
          : 'Gated: Paid image generation requires explicit opt-in in Settings.',
    },
    {
      id: 'gemini_video',
      label: 'Gemini AI Video Clips (gemini-omni-1.2-flash)',
      kind: 'visual',
      available: hasGemini && settings.allowPaidVideoProvider,
      requiresPaidApproval: true,
      paidApproved: settings.allowPaidVideoProvider,
      credentialsConfigured: hasGemini,
      estimatedCostPerUnitUsd: 0.25,
      provenanceLabel: 'AI-Generated Video Clip (Gemini Omni Flash)',
      statusMessage: !hasGemini
        ? 'Unavailable: GEMINI_API_KEY missing.'
        : settings.allowPaidVideoProvider
          ? 'Enabled by user paid-provider preference; executes only on explicit video clip request.'
          : 'Gated: Paid AI video generation requires explicit opt-in in Settings.',
    },
    {
      id: 'procedural_ambient',
      label: 'FFmpeg Synthesized Ambient Bed & SFX (Original)',
      kind: 'audio',
      available: true,
      requiresPaidApproval: false,
      paidApproved: true,
      credentialsConfigured: true,
      estimatedCostPerUnitUsd: 0,
      provenanceLabel: 'Original Procedural Audio Synthesis (Royalty-Free)',
      statusMessage: 'Always available. Synthesizes non-copyrighted ambient underscore & ducked transitions.',
    },
    {
      id: 'user_audio_upload',
      label: 'User-Uploaded Licensed Background Track',
      kind: 'audio',
      available: true,
      requiresPaidApproval: false,
      paidApproved: true,
      credentialsConfigured: true,
      estimatedCostPerUnitUsd: 0,
      provenanceLabel: 'User-Supplied Licensed Audio Track',
      statusMessage: 'Supports MP3/WAV background track uploads with automatic voice ducking.',
    },
  ];
}

export function recordProviderRun(params: {
  projectId: string;
  sceneId?: string;
  provider: string;
  assetKind?: 'visual' | 'audio' | 'thumbnail';
  status: 'completed' | 'failed' | 'fallback' | 'unavailable';
  assetPath?: string;
  estimatedCostUsd?: number;
  actualCostUsd?: number;
  provenance?: string;
  licenseInfo?: string;
  errorMessage?: string;
  retryCount?: number;
}): AssetProviderRunRecord {
  const id = `prun_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO asset_provider_runs (
      id, project_id, scene_id, provider, asset_kind, status, asset_path,
      estimated_cost_usd, actual_cost_usd, provenance, license_info, error_message, retry_count,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.projectId,
    params.sceneId || '',
    params.provider,
    params.assetKind || 'visual',
    params.status,
    params.assetPath || '',
    Number(params.estimatedCostUsd ?? 0),
    Number(params.actualCostUsd ?? 0),
    params.provenance || '',
    params.licenseInfo || '',
    params.errorMessage || '',
    Number(params.retryCount ?? 0),
    now,
    now
  );

  return db
    .prepare(`SELECT * FROM asset_provider_runs WHERE id = ?`)
    .get(id) as unknown as AssetProviderRunRecord;
}

export function getProjectProviderRuns(projectId: string): {
  runs: AssetProviderRunRecord[];
  totalEstimatedCostUsd: number;
  totalActualCostUsd: number;
} {
  const runs = db
    .prepare(
      `SELECT * FROM asset_provider_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 100`
    )
    .all(projectId) as unknown as AssetProviderRunRecord[];

  const totalEstimatedCostUsd = Number(
    runs.reduce((acc, r) => acc + Number(r.estimated_cost_usd || 0), 0).toFixed(4)
  );
  const totalActualCostUsd = Number(
    runs.reduce((acc, r) => acc + Number(r.actual_cost_usd || 0), 0).toFixed(4)
  );

  return { runs, totalEstimatedCostUsd, totalActualCostUsd };
}

export interface SceneVisualGenerationResult {
  ok: boolean;
  providerUsed: VisualProviderId;
  requestedProvider: VisualProviderId;
  usedFallback: boolean;
  assetPath: string;
  publicUrl: string;
  provenance: string;
  licenseInfo: string;
  error?: string;
}

export async function generateSceneVisualWithProvider(params: {
  projectId: string;
  projectTitle: string;
  totalScenes: number;
  scene: ScriptScene;
  visualStyle: VisualStyleId;
  requestedProvider?: VisualProviderId;
  explicitPaidPermission?: boolean;
  allowFallbackToProcedural?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<SceneVisualGenerationResult> {
  const requested: VisualProviderId = params.requestedProvider || 'procedural_vector';
  const sceneId = params.scene.sceneId || `sc_${params.scene.sceneIndex}`;
  const outFilename = `scene_${sceneId}.png`;
  const outPath = resolveSafeProjectFile(params.projectId, outFilename);
  const publicUrl = `/api/projects/${params.projectId}/assets/${outFilename}?v=${Date.now()}`;
  const settings = getAppSettings();
  const fetchFn = params.fetchImpl || fetch;

  const runProcedural = (reason?: string): SceneVisualGenerationResult => {
    const svg = buildSceneSvg(
      {
        sceneIndex: params.scene.sceneIndex,
        sectionLabel: params.scene.sectionLabel,
        onScreenText: params.scene.onScreenText,
        visualConcept: params.scene.visualConcept,
        graphicType: params.scene.graphicType || 'scene_illustration',
        statHighlight: params.scene.statHighlight,
        bulletPoints: params.scene.bulletPoints,
        accentColor: params.scene.accentColor,
        svgArtwork: params.scene.svgArtwork,
        shotType: params.scene.shotType,
        lighting: params.scene.lighting,
        environment: params.scene.environment,
        colorPalette: params.scene.colorPalette,
        composition: params.scene.composition,
        overlayEffect: params.scene.overlayEffect,
        visualStyle: params.visualStyle,
      },
      params.projectTitle,
      params.totalScenes
    );
    renderSvgFileToPng(svg, outPath, 1920);
    const isFallback = requested !== 'procedural_vector';
    const provenance = isFallback
      ? `Procedural Vector Motion Graphics (Fallback after ${requested}: ${reason || 'unavailable'})`
      : 'Procedural Vector Motion Graphics (@resvg/resvg-js)';
    recordProviderRun({
      projectId: params.projectId,
      sceneId,
      provider: 'procedural_vector',
      assetKind: 'visual',
      status: isFallback ? 'fallback' : 'completed',
      assetPath: publicUrl,
      estimatedCostUsd: 0,
      actualCostUsd: 0,
      provenance,
      licenseInfo: 'Locally generated original SVG artwork — not AI photography',
    });

    return {
      ok: true,
      providerUsed: 'procedural_vector',
      requestedProvider: requested,
      usedFallback: isFallback,
      assetPath: outPath,
      publicUrl,
      provenance,
      licenseInfo: 'Locally generated original SVG artwork — not AI photography',
      ...(reason ? { error: reason } : {}),
    };
  };

  if (requested === 'procedural_vector') {
    return runProcedural();
  }

  if (requested === 'user_upload') {
    if (fs.existsSync(outPath) && params.scene.isCustomImage) {
      return {
        ok: true,
        providerUsed: 'user_upload',
        requestedProvider: requested,
        usedFallback: false,
        assetPath: outPath,
        publicUrl: params.scene.imagePath || publicUrl,
        provenance: 'User-Provided Media Asset',
        licenseInfo: 'User supplied asset',
      };
    }
    const err = 'No uploaded custom image exists for this scene yet.';
    recordProviderRun({
      projectId: params.projectId,
      sceneId,
      provider: 'user_upload',
      status: 'failed',
      errorMessage: err,
    });
    if (params.allowFallbackToProcedural) return runProcedural(err);
    return {
      ok: false,
      providerUsed: 'user_upload',
      requestedProvider: requested,
      usedFallback: false,
      assetPath: '',
      publicUrl: '',
      provenance: '',
      licenseInfo: '',
      error: err,
    };
  }

  if (requested === 'pexels_stock') {
    const key = process.env.PEXELS_API_KEY?.trim();
    if (!key) {
      const err = 'Pexels API key (PEXELS_API_KEY) is not configured.';
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: 'pexels_stock',
        status: 'unavailable',
        errorMessage: err,
      });
      if (params.allowFallbackToProcedural) return runProcedural(err);
      return {
        ok: false,
        providerUsed: 'pexels_stock',
        requestedProvider: requested,
        usedFallback: false,
        assetPath: '',
        publicUrl: '',
        provenance: '',
        licenseInfo: '',
        error: err,
      };
    }

    try {
      const query = encodeURIComponent(
        `${params.scene.subjectDescription || params.scene.visualConcept || params.projectTitle}`.slice(0, 80)
      );
      const searchRes = await fetchFn(
        `https://api.pexels.com/v1/search?query=${query}&orientation=landscape&per_page=1`,
        { headers: { Authorization: key } }
      );
      if (!searchRes.ok) {
        throw new Error(`Pexels API returned HTTP ${searchRes.status}`);
      }
      const data = (await searchRes.json()) as {
        photos?: Array<{
          url?: string;
          photographer?: string;
          src?: { large2x?: string; landscape?: string; original?: string };
        }>;
      };
      const photo = data.photos?.[0];
      const imageUrl = photo?.src?.landscape || photo?.src?.large2x || photo?.src?.original;
      if (!photo || !imageUrl) {
        throw new Error('Pexels search returned zero matching landscape photos.');
      }
      const imgRes = await fetchFn(imageUrl);
      if (!imgRes.ok) {
        throw new Error(`Failed downloading Pexels photo (${imgRes.status})`);
      }
      const buf = Buffer.from(await imgRes.arrayBuffer());
      if (buf.byteLength < 1024) {
        throw new Error('Downloaded Pexels image was unexpectedly empty.');
      }
      await writeNormalizedScenePng(buf, outPath);
      const licenseInfo = `Pexels Free License · Photographer: ${photo.photographer || 'Unknown'} (${photo.url || 'pexels.com'})`;
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: 'pexels_stock',
        status: 'completed',
        assetPath: publicUrl,
        provenance: `Pexels Stock Photo (${photo.url || 'pexels.com'})`,
        licenseInfo,
      });
      return {
        ok: true,
        providerUsed: 'pexels_stock',
        requestedProvider: requested,
        usedFallback: false,
        assetPath: outPath,
        publicUrl,
        provenance: `Pexels Stock Photo (${photo.url || 'pexels.com'})`,
        licenseInfo,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: 'pexels_stock',
        status: 'failed',
        errorMessage: msg,
      });
      addLog('provider', `Pexels stock fetch failed for scene ${sceneId}: ${msg}`, 'warn', params.projectId);
      if (params.allowFallbackToProcedural) return runProcedural(msg);
      return {
        ok: false,
        providerUsed: 'pexels_stock',
        requestedProvider: requested,
        usedFallback: false,
        assetPath: '',
        publicUrl: '',
        provenance: '',
        licenseInfo: '',
        error: msg,
      };
    }
  }

  if (requested === 'pixabay_stock') {
    const key = process.env.PIXABAY_API_KEY?.trim();
    if (!key) {
      const err = 'Pixabay API key (PIXABAY_API_KEY) is not configured.';
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: 'pixabay_stock',
        status: 'unavailable',
        errorMessage: err,
      });
      if (params.allowFallbackToProcedural) return runProcedural(err);
      return {
        ok: false,
        providerUsed: 'pixabay_stock',
        requestedProvider: requested,
        usedFallback: false,
        assetPath: '',
        publicUrl: '',
        provenance: '',
        licenseInfo: '',
        error: err,
      };
    }

    try {
      const q = encodeURIComponent(
        `${params.scene.subjectDescription || params.scene.visualConcept}`.slice(0, 80)
      );
      const res = await fetchFn(
        `https://pixabay.com/api/?key=${encodeURIComponent(key)}&q=${q}&image_type=photo&orientation=horizontal&per_page=3`
      );
      if (!res.ok) throw new Error(`Pixabay API returned HTTP ${res.status}`);
      const data = (await res.json()) as {
        hits?: Array<{ largeImageURL?: string; pageURL?: string; user?: string }>;
      };
      const hit = data.hits?.[0];
      if (!hit?.largeImageURL) throw new Error('Pixabay returned zero matching landscape photos.');
      const imgRes = await fetchFn(hit.largeImageURL);
      if (!imgRes.ok) throw new Error(`Failed downloading Pixabay image (${imgRes.status})`);
      const buf = Buffer.from(await imgRes.arrayBuffer());
      await writeNormalizedScenePng(buf, outPath);
      const licenseInfo = `Pixabay License · Creator: ${hit.user || 'Unknown'} (${hit.pageURL || 'pixabay.com'})`;
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: 'pixabay_stock',
        status: 'completed',
        assetPath: publicUrl,
        provenance: `Pixabay Stock Photo (${hit.pageURL || 'pixabay.com'})`,
        licenseInfo,
      });
      return {
        ok: true,
        providerUsed: 'pixabay_stock',
        requestedProvider: requested,
        usedFallback: false,
        assetPath: outPath,
        publicUrl,
        provenance: `Pixabay Stock Photo (${hit.pageURL || 'pixabay.com'})`,
        licenseInfo,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: 'pixabay_stock',
        status: 'failed',
        errorMessage: msg,
      });
      if (params.allowFallbackToProcedural) return runProcedural(msg);
      return {
        ok: false,
        providerUsed: 'pixabay_stock',
        requestedProvider: requested,
        usedFallback: false,
        assetPath: '',
        publicUrl: '',
        provenance: '',
        licenseInfo: '',
        error: msg,
      };
    }
  }

  if (requested === 'gemini_image') {
    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    if (!geminiKey || geminiKey === 'MY_GEMINI_API_KEY') {
      const err = 'GEMINI_API_KEY is not configured for AI image generation.';
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: 'gemini_image',
        status: 'unavailable',
        errorMessage: err,
      });
      if (params.allowFallbackToProcedural) return runProcedural(err);
      return {
        ok: false,
        providerUsed: 'gemini_image',
        requestedProvider: requested,
        usedFallback: false,
        assetPath: '',
        publicUrl: '',
        provenance: '',
        licenseInfo: '',
        error: err,
      };
    }
    if (!settings.allowPaidImageProvider || !params.explicitPaidPermission) {
      const err =
        'Paid AI image generation requires both Settings opt-in (allowPaidImageProvider) and explicit per-request confirmation.';
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: 'gemini_image',
        status: 'unavailable',
        errorMessage: err,
      });
      if (params.allowFallbackToProcedural) return runProcedural(err);
      return {
        ok: false,
        providerUsed: 'gemini_image',
        requestedProvider: requested,
        usedFallback: false,
        assetPath: '',
        publicUrl: '',
        provenance: '',
        licenseInfo: '',
        error: err,
      };
    }

    try {
      const ai = new GoogleGenAI({
        apiKey: geminiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const prompt = [
        `Create a 16:9 widescreen frame in ${params.visualStyle.replace(/_/g, ' ')} style.`,
        `Subject: ${params.scene.subjectDescription || params.scene.visualConcept}.`,
        `Environment: ${params.scene.environment || 'Clean cinematic studio framing'}.`,
        `Lighting: ${params.scene.lighting || 'Dramatic key light'}.`,
        `Shot type: ${params.scene.shotType || 'medium'}, Composition: ${params.scene.composition || 'rule of thirds'}.`,
        `Avoid text overlays, watermarks, or borders.`,
      ].join(' ');

      const response = await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite-image',
        contents: { parts: [{ text: prompt }] },
        config: {
          imageConfig: { aspectRatio: '16:9' },
        },
      });

      let imageBytes: Buffer | null = null;
      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.inlineData?.data) {
          imageBytes = Buffer.from(part.inlineData.data, 'base64');
          break;
        }
      }
      if (!imageBytes || imageBytes.byteLength < 1024) {
        throw new Error('Gemini image model returned no inline image data.');
      }

      await writeNormalizedScenePng(imageBytes, outPath);

      const provenance = 'AI-Generated Image via gemini-3.1-flash-lite-image';
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: 'gemini_image',
        status: 'completed',
        assetPath: publicUrl,
        estimatedCostUsd: 0.04,
        actualCostUsd: 0.04,
        provenance,
        licenseInfo: 'Generated by configured Gemini API key with explicit user approval',
      });

      return {
        ok: true,
        providerUsed: 'gemini_image',
        requestedProvider: requested,
        usedFallback: false,
        assetPath: outPath,
        publicUrl,
        provenance,
        licenseInfo: 'Generated by configured Gemini API key with explicit user approval',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: 'gemini_image',
        status: 'failed',
        errorMessage: msg,
      });
      if (params.allowFallbackToProcedural) return runProcedural(msg);
      return {
        ok: false,
        providerUsed: 'gemini_image',
        requestedProvider: requested,
        usedFallback: false,
        assetPath: '',
        publicUrl: '',
        provenance: '',
        licenseInfo: '',
        error: msg,
      };
    }
  }

  // gemini_video requires Gemini Interactions API + explicit opt-in; report honest unavailable status when not enabled
  const videoErr =
    'AI video clip generation (gemini-omni-1.2-flash) is gated and not active for direct static image synthesis.';
  recordProviderRun({
    projectId: params.projectId,
    sceneId,
    provider: requested,
    status: 'unavailable',
    errorMessage: videoErr,
  });
  if (params.allowFallbackToProcedural) return runProcedural(videoErr);
  return {
    ok: false,
    providerUsed: requested,
    requestedProvider: requested,
    usedFallback: false,
    assetPath: '',
    publicUrl: '',
    provenance: '',
    licenseInfo: '',
    error: videoErr,
  };
}
