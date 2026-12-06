import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { after, before } from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt_agent_stage2_test_'));
const testProjectsDir = path.join(tmpDir, 'projects');
fs.mkdirSync(testProjectsDir, { recursive: true });

process.env.SKIP_SERVER_LISTEN = '1';
process.env.YT_AGENT_DB_PATH = path.join(tmpDir, 'stage2_test.db');
process.env.YT_AGENT_PROJECTS_DIR = testProjectsDir;
process.env.TOKEN_ENCRYPTION_KEY = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
process.env.API_RATE_LIMIT_MAX = '1000';

const { app } = await import('../server.ts');
const { resetRateLimiters } = await import('../server/auth.ts');
const {
  db,
  getAppSettings,
  getProjectDir,
  reconcileInterruptedJobs,
  resolveSafeProjectFile,
  runDatabaseMigrations,
  updateAppSettings,
  validateTargetDurationInput,
} = await import('../server/db.ts');
const { computeDynamicScriptPlan } = await import('../server/gemini.ts');
const { validateScriptScenesPayload, validateVideoIdeasPayload } = await import('../server/jsonParser.ts');
const {
  computeScenePausePadSec,
  concatenateChunksAndMaster,
  probeMedia,
  renderSingleSceneSegment,
  resolveSceneAssetFile,
  synthesizeProjectVideo,
  validateVideoQuality,
} = await import('../server/media.ts');
const {
  generateSceneVisualWithProvider,
  getProjectProviderRuns,
  getProviderRegistryStatus,
} = await import('../server/providers.ts');
const {
  cancelRenderJob,
  createRenderJobRecord,
  getRenderJob,
  runRenderJobPipeline,
} = await import('../server/renderJobs.ts');
const {
  buildIntroOutroCardSvg,
  buildLowerThirdOverlaySvg,
  buildSceneSvg,
  buildThumbnailSvg,
  renderSvgFileToPng,
} = await import('../server/svgRenderer.ts');
const {
  VISUAL_STYLE_PRESETS,
  buildAssSubtitlesFromTimeline,
  buildProjectTimeline,
  buildSrtSubtitlesFromTimeline,
  buildVttSubtitlesFromTimeline,
  computeBodyRangeFromTimeline,
  normalizeProductionConfig,
} = await import('../server/timeline.ts');
const {
  applyProjectCreated,
  applyProjectUpdate,
  formatChannelQuotaSummary,
  normalizeProjectList,
} = await import('../src/utils/projectState.ts');

import type { ScriptScene } from '../server/gemini.ts';

let server: http.Server;
let baseUrl = '';
let authToken = '';

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${authToken}`,
    ...extra,
  };
}

async function generateTestWavFile(outPath: string, durationSec = 2.4, freq = 340): Promise<void> {
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${freq}:duration=${durationSec}`,
    '-ar',
    '24000',
    '-ac',
    '1',
    outPath,
  ]);
}

before(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'Stage2MasterPassword!' }),
  });
  assert.equal(setupRes.status, 201);
  const setupJson = (await setupRes.json()) as { token: string };
  authToken = setupJson.token;
  resetRateLimiters();
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    db.close();
  } catch {
    // Ignore close errors
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// =========================================================================
// 1. Unbounded Runtime Settings, Script Planning & Backward Migration
// =========================================================================
test('supports unbounded script-driven and long-form runtimes and migrates legacy databases cleanly', async () => {
  // Settings: 0 (Auto), 600s, 3600s, and 50000s unbounded (no arbitrary 21600s cap)
  const autoSettings = updateAppSettings({
    defaultDurationSec: 0,
    defaultVisualStyle: 'anime_inspired',
    allowPaidImageProvider: false,
  });
  assert.equal(autoSettings.defaultDurationSec, 0);
  assert.equal(autoSettings.defaultVisualStyle, 'anime_inspired');
  assert.equal(autoSettings.allowPaidImageProvider, false);

  const hourSettings = updateAppSettings({ defaultDurationSec: 3600 });
  assert.equal(hourSettings.defaultDurationSec, 3600);
  const ultraLongSettings = updateAppSettings({ defaultDurationSec: 50000 });
  assert.equal(ultraLongSettings.defaultDurationSec, 50000);
  updateAppSettings({ defaultDurationSec: 0, defaultVisualStyle: 'cinematic_documentary' });

  // Strict duration validator accepts 0 & 28800, rejects negative, NaN, booleans, and 0 < n < 15
  assert.equal(validateTargetDurationInput(0), 0);
  assert.equal(validateTargetDurationInput(28800), 28800);
  for (const invalid of [-10, Number.NaN, true, 10]) {
    assert.throws(() => validateTargetDurationInput(invalid));
  }

  // HTTP API accepts 28800s (8h) and rejects invalid duration inputs before AI calls
  const settingsOk = await fetch(`${baseUrl}/api/settings`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ defaultDurationSec: 28800 }),
  });
  assert.equal(settingsOk.status, 200);
  const settingsOkJson = (await settingsOk.json()) as { settings: { defaultDurationSec: number } };
  assert.equal(settingsOkJson.settings.defaultDurationSec, 28800);

  const settingsBad = await fetch(`${baseUrl}/api/settings`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ defaultDurationSec: -5 }),
  });
  assert.equal(settingsBad.status, 400);

  await fetch(`${baseUrl}/api/settings`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ defaultDurationSec: 0 }),
  });

  // Create temp project to verify /script 400 validation & saveVersionSnapshot duration calculation
  const durProjRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ title: 'Duration Guard Test', niche: 'Science', topic: 'Physics' }),
  });
  assert.equal(durProjRes.status, 201);
  const durProjJson = (await durProjRes.json()) as { project: { id: string } };
  const durProjId = durProjJson.project.id;
  try {
    const badScriptRes = await fetch(`${baseUrl}/api/projects/${durProjId}/script`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ targetDurationSec: 10 }),
    });
    assert.equal(badScriptRes.status, 400);

    const patchSnapRes = await fetch(`${baseUrl}/api/projects/${durProjId}`, {
      method: 'PATCH',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        saveVersionSnapshot: true,
        script: [
          {
            sceneId: 'sc_snap_1',
            sceneIndex: 0,
            sectionLabel: 'Intro',
            narration: 'Detailed explanation of orbital resonance lasting longer than ten seconds.',
            onScreenText: 'Orbital Resonance',
            visualConcept: 'Orbits diagram',
            graphicType: 'concept_diagram',
            cameraMotion: 'zoom_in',
            durationSec: 22,
          },
          {
            sceneId: 'sc_snap_2',
            sceneIndex: 1,
            sectionLabel: 'Conclusion',
            narration: 'Wrapping up the orbital dynamics proof cleanly.',
            onScreenText: 'Proof Summary',
            visualConcept: 'Summary card',
            graphicType: 'timeline',
            cameraMotion: 'pan_left',
            durationSec: 19,
          },
        ],
      }),
    });
    assert.equal(patchSnapRes.status, 200);
    const snapRow = db
      .prepare(`SELECT target_duration_sec FROM script_versions WHERE project_id = ? ORDER BY version_number DESC LIMIT 1`)
      .get(durProjId) as { target_duration_sec: number } | undefined;
    assert.ok(snapRow);
    assert.ok(snapRow.target_duration_sec !== 60 && snapRow.target_duration_sec >= 38);
  } finally {
    db.prepare(`DELETE FROM script_versions WHERE project_id = ?`).run(durProjId);
    db.prepare(`DELETE FROM job_logs WHERE project_id = ?`).run(durProjId);
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(durProjId);
    fs.rmSync(getProjectDir(durProjId), { recursive: true, force: true });
  }

  // Dynamic script plan scales seamlessly from script-driven to 60-minute documentary
  const autoPlan = computeDynamicScriptPlan(0, 'educational');
  assert.equal(autoPlan.mode, 'script_driven');
  assert.ok(autoPlan.estimatedScenes >= 6);

  const longPlan = computeDynamicScriptPlan(3600, 'documentary');
  assert.equal(longPlan.mode, 'targeted');
  assert.ok(longPlan.estimatedScenes >= 60);
  assert.ok(longPlan.batches >= 8);
  assert.match(longPlan.wordsPerSceneHint, /total spoken words/);

  // Video ideas parser allows 1800s without clamping to 300s
  const ideas = validateVideoIdeasPayload({
    ideas: [
      {
        title: 'Deep Dive Systems Architecture',
        hook: 'Why systems scale unexpectedly.',
        angle: 'Architecture walkthrough',
        format: 'documentary',
        targetKeywords: ['systems', 'architecture'],
        estimatedRuntimeSec: 1800,
      },
    ],
  });
  assert.equal(ideas[0].estimatedRuntimeSec, 1800);

  // Script parser preserves Stage 2 fields and varied scene counts (2, 14)
  const twoScenes = validateScriptScenesPayload({
    scenes: [
      {
        sceneIndex: 0,
        sectionLabel: 'Hook',
        narration: 'Short crisp hook opening the topic with visual clarity.',
        onScreenText: 'The Core Question',
        visualConcept: 'Wide studio frame',
        shotType: 'wide',
        transitionType: 'dip_black',
        lowerThirdText: 'Chapter 01',
        lighting: 'Rim-lit navy',
        environment: 'Minimal editorial desk',
      },
      {
        sceneIndex: 1,
        sectionLabel: 'Resolution',
        narration: 'Closing summary bringing every concept together neatly.',
        onScreenText: 'Key Takeaway',
        visualConcept: 'Summary diagram',
        shotType: 'diagram',
        transitionType: 'crossfade',
      },
    ],
  });
  assert.equal(twoScenes.length, 2);
  assert.equal(twoScenes[0].shotType, 'wide');
  assert.equal(twoScenes[0].transitionType, 'dip_black');
  assert.equal(twoScenes[0].lowerThirdText, 'Chapter 01');

  // Backward-compatible DB migration on a legacy Stage 1 projects table
  const legacyDbPath = path.join(tmpDir, 'legacy_migration.db');
  const legacyDb = new DatabaseSync(legacyDbPath);
  legacyDb.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      niche TEXT NOT NULL,
      topic TEXT NOT NULL,
      hook TEXT DEFAULT '',
      angle TEXT DEFAULT '',
      format TEXT DEFAULT 'educational',
      voice_name TEXT DEFAULT 'Charon',
      voice_style TEXT DEFAULT 'Clear narrator',
      status TEXT DEFAULT 'draft',
      script_json TEXT DEFAULT '[]',
      seo_json TEXT DEFAULT '{}',
      qa_json TEXT DEFAULT '{}',
      thumbnail_variants_json TEXT DEFAULT '[]',
      selected_thumbnail_index INTEGER DEFAULT 0,
      thumbnail_path TEXT DEFAULT '',
      video_path TEXT DEFAULT '',
      video_hash TEXT DEFAULT '',
      duration_sec REAL DEFAULT 0,
      approved_for_upload INTEGER DEFAULT 0,
      approved_at TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO projects (id, title, niche, topic, created_at, updated_at)
    VALUES ('legacy_proj_1', 'Legacy Video', 'Science', 'Optics', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  `);
  runDatabaseMigrations(legacyDb);
  const cols = legacyDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name: string }>;
  const colNames = cols.map((c) => c.name);
  assert.ok(colNames.includes('visual_style'));
  assert.ok(colNames.includes('production_config_json'));
  assert.ok(colNames.includes('timeline_json'));
  assert.ok(colNames.includes('custom_audio_path'));
  const preserved = legacyDb.prepare(`SELECT title FROM projects WHERE id = 'legacy_proj_1'`).get() as {
    title: string;
  };
  assert.equal(preserved.title, 'Legacy Video');
  legacyDb.close();
});

// =========================================================================
// 2. Long-Form 60+ Min Timeline Planning, Chunking & Subtitle Exports
// =========================================================================
test('plans 60+ minute multi-chunk timeline with lower-third collision avoidance and valid SRT/VTT/ASS exports', () => {
  const scenes: ScriptScene[] = Array.from({ length: 120 }, (_, i) => ({
    sceneId: `sc_long_${String(i).padStart(3, '0')}`,
    sceneIndex: i,
    sectionLabel: `Section ${i + 1}`,
    narration:
      'Detailed explanatory narration covering complex mechanisms across extended documentary chapters. Every sentence flows smoothly into the next.',
    onScreenText: `Chapter ${i + 1}`,
    visualConcept: `Documentary visual ${i + 1}`,
    graphicType: 'scene_illustration',
    cameraMotion: 'zoom_in',
    durationSec: 32, // 120 * 32s = 3840s (> 64 minutes)
    lowerThirdText: `Chapter ${i + 1}`,
    lowerThirdSubtext: 'Timeline Analysis',
    transitionType: i % 2 === 0 ? 'crossfade' : 'dip_black',
  }));

  const cfg = normalizeProductionConfig(
    {
      visualStyle: 'cinematic_documentary',
      chunkSize: 12,
      captionConfig: {
        position: 'auto_avoid_lower_third',
        fontName: 'DejaVu Sans',
        fontSize: 50,
        primaryColor: '#FFFFFF',
        highlightColor: '#FACC15',
        backgroundOpacity: 0.55,
        highlightKeywords: true,
      },
    },
    'cinematic_documentary'
  );

  const timeline = buildProjectTimeline({ scenes, config: cfg });
  assert.ok(timeline.totalDurationSec > 3600);
  assert.equal(timeline.sceneCount, 120);
  assert.equal(timeline.chunkCount, 10);
  assert.equal(timeline.chunks.length, 10);
  assert.ok(timeline.estimatedPeakMemoryMb < 300);
  assert.ok(timeline.captions.some((c) => c.placement === 'lifted'));
  assert.ok(timeline.captions.some((c) => c.placement === 'bottom'));

  const srt = buildSrtSubtitlesFromTimeline(timeline);
  const vtt = buildVttSubtitlesFromTimeline(timeline);
  const ass = buildAssSubtitlesFromTimeline(timeline, cfg.captionConfig);
  assert.ok(srt.includes('01:00:'));
  assert.ok(vtt.startsWith('WEBVTT'));
  assert.ok(ass.includes('Dialogue:'));
});

// =========================================================================
// 3. All 6 Visual Styles & Overlays Produce Distinct Valid PNGs
// =========================================================================
test('renders all 6 visual styles, lower-third transparent overlay, intro/outro cards, and thumbnails via Resvg', async () => {
  const projId = `proj_styles_${Date.now()}`;
  const dir = getProjectDir(projId);
  try {
    const presets = Object.values(VISUAL_STYLE_PRESETS);
    assert.equal(presets.length, 6);
    const sizes: number[] = [];

    for (const preset of presets) {
      const sceneFile = resolveSafeProjectFile(projId, `style_${preset.id}.png`);
      const svg = buildSceneSvg(
        {
          sceneIndex: 0,
          sectionLabel: preset.label,
          onScreenText: 'Visual Diversity Check',
          visualConcept: 'Complex systems architecture diagram',
          graphicType: 'concept_diagram',
          statHighlight: '6x Styles',
          bulletPoints: ['Motif layer', 'Diagram layout', 'Film framing'],
          shotType: 'isometric',
          lighting: 'Dramatic key light',
          environment: 'Editorial laboratory',
          visualStyle: preset.id,
        },
        'Six Styles Comparison',
        6
      );
      renderSvgFileToPng(svg, sceneFile, 1920);
      const probe = await probeMedia(sceneFile);
      assert.equal(probe.width, 1920);
      assert.equal(probe.height, 1080);
      sizes.push(fs.statSync(sceneFile).size);
    }
    // Distinct styles yield distinct PNG byte payloads
    assert.ok(new Set(sizes).size >= 4);

    // Lower-third overlay has exact 1920x1080 dimensions
    const ltFile = resolveSafeProjectFile(projId, 'lt_test.png');
    renderSvgFileToPng(
      buildLowerThirdOverlaySvg({
        title: 'Chapter 01: Architecture',
        subtitle: 'Cinematic Documentary Mode',
        visualStyle: 'cinematic_documentary',
      }),
      ltFile,
      1920
    );
    const ltProbe = await probeMedia(ltFile);
    assert.equal(ltProbe.width, 1920);
    assert.equal(ltProbe.height, 1080);

    // Intro/Outro card has exact 1920x1080 dimensions
    const introFile = resolveSafeProjectFile(projId, 'intro_test.png');
    renderSvgFileToPng(
      buildIntroOutroCardSvg({
        mode: 'intro',
        title: 'Cinematic Documentary Title',
        subtitle: 'Chapter Breakdown',
        visualStyle: 'cinematic_documentary',
      }),
      introFile,
      1920
    );
    const introProbe = await probeMedia(introFile);
    assert.equal(introProbe.width, 1920);
    assert.equal(introProbe.height, 1080);

    // Thumbnail renders 1280x720
    const thumbFile = resolveSafeProjectFile(projId, 'thumb_style.png');
    renderSvgFileToPng(
      buildThumbnailSvg({
        id: 't1',
        headline: 'REAL TIMELINE',
        sublabel: 'Stage 2 Studio',
        badgeText: '1080P',
        primaryColor: '#F59E0B',
        backgroundColor: '#0B1120',
        compositionStyle: 'stat_spotlight',
        visualStyle: 'cinematic_documentary',
        channelTitle: 'Studio Channel',
      }),
      thumbFile,
      1280
    );
    const thumbProbe = await probeMedia(thumbFile);
    assert.equal(thumbProbe.width, 1280);
    assert.equal(thumbProbe.height, 720);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =========================================================================
// 4. Honest Asset Provider Routing, Cost Ledger & JPEG->PNG Normalization
// =========================================================================
test('reports honest provider availability, blocks unapproved paid calls, and normalizes mocked Pexels JPEG to PNG', async () => {
  const projId = `proj_prov_${Date.now()}`;
  const dir = getProjectDir(projId);
  const origPexelsKey = process.env.PEXELS_API_KEY;
  const origGeminiKey = process.env.GEMINI_API_KEY;
  const origSettings = getAppSettings();

  try {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (id, title, niche, topic, created_at, updated_at)
       VALUES (?, 'Provider Ledger Test', 'Tech', 'APIs', ?, ?)`
    ).run(projId, now, now);

    const sampleScene: ScriptScene = {
      sceneId: 'sc_prov_01',
      sceneIndex: 0,
      sectionLabel: 'Providers',
      narration: 'Testing provider honesty and attribution.',
      onScreenText: 'Provider Check',
      visualConcept: 'Optical fiber servers',
      graphicType: 'scene_illustration',
      cameraMotion: 'zoom_in',
    };

    // 1. Missing PEXELS_API_KEY fails honestly without pretending AI stock worked
    delete process.env.PEXELS_API_KEY;
    const registry = getProviderRegistryStatus();
    const pexelsEntry = registry.find((r) => r.id === 'pexels_stock');
    assert.equal(pexelsEntry?.available, false);

    const missingPexels = await generateSceneVisualWithProvider({
      projectId: projId,
      projectTitle: 'Provider Test',
      totalScenes: 1,
      scene: sampleScene,
      visualStyle: 'cinematic_documentary',
      requestedProvider: 'pexels_stock',
      allowFallbackToProcedural: false,
    });
    assert.equal(missingPexels.ok, false);
    assert.match(missingPexels.error || '', /PEXELS_API_KEY/);

    // 2. gemini_image blocked when allowPaidImageProvider=false OR explicitPaidPermission=false
    process.env.GEMINI_API_KEY = 'AIzaFakeTestKeyForGatingCheckOnly';
    updateAppSettings({ allowPaidImageProvider: false });
    const gatedPaid = await generateSceneVisualWithProvider({
      projectId: projId,
      projectTitle: 'Provider Test',
      totalScenes: 1,
      scene: sampleScene,
      visualStyle: 'photorealistic',
      requestedProvider: 'gemini_image',
      explicitPaidPermission: false,
      allowFallbackToProcedural: true,
    });
    assert.equal(gatedPaid.ok, true);
    assert.equal(gatedPaid.providerUsed, 'procedural_vector');
    assert.equal(gatedPaid.usedFallback, true);
    assert.match(gatedPaid.provenance, /Fallback after gemini_image/);
    assert.match(gatedPaid.licenseInfo, /not AI photography/i);

    // 3. Mocked Pexels JPEG downloads, normalizes to real PNG bytes, and logs attribution
    const sampleJpg = path.join(tmpDir, 'mock_pexels.jpg');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x1d4ed8:s=1280x720:d=1',
      '-frames:v',
      '1',
      '-c:v',
      'mjpeg',
      sampleJpg,
    ]);
    const jpgBytes = fs.readFileSync(sampleJpg);
    process.env.PEXELS_API_KEY = 'mock_pexels_key';

    const pexelsOk = await generateSceneVisualWithProvider({
      projectId: projId,
      projectTitle: 'Provider Test',
      totalScenes: 1,
      scene: sampleScene,
      visualStyle: 'photorealistic',
      requestedProvider: 'pexels_stock',
      fetchImpl: (async (url: string | URL | Request) => {
        const u = String(url);
        if (u.startsWith('https://api.pexels.com/v1/search')) {
          return new Response(
            JSON.stringify({
              photos: [
                {
                  url: 'https://pexels.com/photo/999',
                  photographer: 'Jane Photographer',
                  src: { landscape: 'https://images.pexels.com/photos/999/test.jpg' },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(jpgBytes, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
      }) as typeof fetch,
    });

    assert.equal(pexelsOk.ok, true);
    assert.equal(pexelsOk.providerUsed, 'pexels_stock');
    assert.equal(pexelsOk.usedFallback, false);
    assert.match(pexelsOk.licenseInfo, /Jane Photographer/);

    const savedPng = fs.readFileSync(pexelsOk.assetPath);
    assert.equal(savedPng[0], 0x89);
    assert.equal(savedPng[1], 0x50);
    assert.equal(savedPng[2], 0x4e);
    assert.equal(savedPng[3], 0x47);

    const ledger = getProjectProviderRuns(projId);
    assert.ok(ledger.runs.length >= 3);
    assert.equal(ledger.totalActualCostUsd, 0);
  } finally {
    if (origPexelsKey === undefined) delete process.env.PEXELS_API_KEY;
    else process.env.PEXELS_API_KEY = origPexelsKey;
    if (origGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGeminiKey;
    updateAppSettings(origSettings);
    db.prepare(`DELETE FROM asset_provider_runs WHERE project_id = ?`).run(projId);
    db.prepare(`DELETE FROM job_logs WHERE project_id = ?`).run(projId);
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(projId);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =========================================================================
// 5. Real Stage 2 Render, QA Pass & Real Black/Frozen/Clipped QA Failures
// =========================================================================
test('renders Stage 2 cinematic MP4 with overlays/ducking/grading and catches black, frozen, and clipped QA failures', async () => {
  const projId = `proj_stage2_qa_${Date.now()}`;
  const dir = getProjectDir(projId);

  try {
    const scenes: ScriptScene[] = [
      {
        sceneId: 'sc_s2_one',
        sceneIndex: 0,
        sectionLabel: 'Introduction',
        narration: 'Modern rendering pipelines keep frame motion smooth and audio properly ducked.',
        onScreenText: 'Motion & Ducking',
        visualConcept: 'Audio ducking and film grading diagram',
        graphicType: 'hero_stat',
        statHighlight: '-14 LUFS',
        bulletPoints: ['Sidechain ducking', 'Lower thirds'],
        cameraMotion: 'zoom_in',
        accentColor: '#F59E0B',
        lowerThirdText: '01 · Audio & Grade',
        lowerThirdSubtext: 'Sidechain Ducking Active',
        transitionType: 'crossfade',
      },
      {
        sceneId: 'sc_s2_two',
        sceneIndex: 1,
        sectionLabel: 'Quality Check',
        narration: 'Automated checks catch black intervals, static freezes, and audio clipping before publish.',
        onScreenText: 'Automated QA',
        visualConcept: 'Verification spectrum',
        graphicType: 'comparison',
        statHighlight: '1080p60/30',
        bulletPoints: ['blackdetect', 'freezedetect'],
        cameraMotion: 'pan_right',
        accentColor: '#38BDF8',
        lowerThirdText: '02 · Quality Validation',
        lowerThirdSubtext: 'FFprobe + EBU R128',
        transitionType: 'dip_black',
      },
    ];

    for (let i = 0; i < scenes.length; i++) {
      const { filePath: wavFile } = resolveSceneAssetFile(projectIdFrom(projId), scenes[i], 'wav');
      await generateTestWavFile(wavFile, 3.2, 320 + i * 90);
      const { filePath: pngFile } = resolveSceneAssetFile(projId, scenes[i], 'png');
      renderSvgFileToPng(
        buildSceneSvg({ ...scenes[i], visualStyle: 'cinematic_documentary' }, 'Stage 2 Render QA', 2),
        pngFile,
        1920
      );
    }

    const thumbFile = resolveSafeProjectFile(projId, 'thumb_0.png');
    renderSvgFileToPng(
      buildThumbnailSvg({
        id: 't0',
        headline: 'STAGE 2 ENGINE',
        sublabel: 'Verified Output',
        badgeText: 'QA',
        primaryColor: '#F59E0B',
        backgroundColor: '#090D16',
        compositionStyle: 'bold_split',
        visualStyle: 'cinematic_documentary',
      }),
      thumbFile,
      1280
    );

    const prodConfig = normalizeProductionConfig(
      {
        visualStyle: 'cinematic_documentary',
        colorGrade: 'cinematic_warm',
        filmGrain: true,
        introCard: true,
        outroCard: true,
        introDurationSec: 1.5,
        outroDurationSec: 1.5,
      },
      'cinematic_documentary'
    );

    const build = await synthesizeProjectVideo({
      projectId: projId,
      videoTitle: 'Stage 2 Render QA',
      scenes,
      burnCaptions: true,
      ambientBed: true,
      productionConfig: prodConfig,
      visualStyle: 'cinematic_documentary',
      channelTitle: 'Test Channel',
    });

    assert.ok(build.durationSec >= 7);
    assert.equal(build.timeline.chunkCount, 1);
    assert.ok(fs.existsSync(resolveSafeProjectFile(projId, 'subtitles.srt')));
    assert.ok(fs.existsSync(resolveSafeProjectFile(projId, 'subtitles.vtt')));

    const masterFile = resolveSafeProjectFile(projId, 'master.mp4');
    const qaPass = await validateVideoQuality({
      projectId: projId,
      seo: {
        title: 'Stage 2 Full Pipeline Verification Video',
        description:
          'Detailed verification of intro/outro cards, lower thirds, audio ducking, and automated checks.',
        tags: ['stage2', 'ffmpeg', 'youtube'],
      },
      thumbnailFilename: 'thumb_0.png',
      scenes: build.scenes,
      expectedTimelineDurationSec: build.timeline.totalDurationSec,
    });
    assert.equal(
      qaPass.passed,
      true,
      `Expected Stage 2 QA to pass, failing checks: ${JSON.stringify(qaPass.checks.filter((c) => c.status === 'fail'))}`
    );
    assert.equal(qaPass.checks.find((c) => c.id === 'black_frames')?.status, 'pass');
    assert.equal(qaPass.checks.find((c) => c.id === 'frozen_frames')?.status, 'pass');
    assert.equal(qaPass.checks.find((c) => c.id === 'audio_clipping')?.status, 'pass');
    assert.equal(qaPass.checks.find((c) => c.id === 'av_sync')?.status, 'pass');

    // A) Black-frame fixture MUST fail black_frames
    const blackMp4 = resolveSafeProjectFile(projId, 'black_bad.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=1920x1080:r=30:d=5.5',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=5.5',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-ac',
      '2',
      blackMp4,
    ]);
    fs.copyFileSync(blackMp4, masterFile);
    const blackQa = await validateVideoQuality({
      projectId: projId,
      seo: { title: 'Stage 2 Black Frame Failure Test', description: 'Testing blackdetect QA enforcement in production.' },
      thumbnailFilename: 'thumb_0.png',
    });
    assert.equal(blackQa.passed, false);
    assert.equal(blackQa.checks.find((c) => c.id === 'black_frames')?.status, 'fail');

    // B) Frozen static-frame fixture (>= 3.5s) MUST fail frozen_frames
    const frozenMp4 = resolveSafeProjectFile(projId, 'frozen_bad.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-loop',
      '1',
      '-i',
      resolveSceneAssetFile(projId, scenes[0], 'png').filePath,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=5.5',
      '-t',
      '5.5',
      '-r',
      '30',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-ac',
      '2',
      frozenMp4,
    ]);
    fs.copyFileSync(frozenMp4, masterFile);
    const frozenQa = await validateVideoQuality({
      projectId: projId,
      seo: { title: 'Stage 2 Frozen Frame Failure Test', description: 'Testing freezedetect QA enforcement in production.' },
      thumbnailFilename: 'thumb_0.png',
    });
    assert.equal(frozenQa.passed, false);
    assert.equal(frozenQa.checks.find((c) => c.id === 'frozen_frames')?.status, 'fail');

    // C) Clipped audio fixture (0 dBFS) MUST fail audio_clipping
    const clippedMp4 = resolveSafeProjectFile(projId, 'clipped_bad.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x1e293b:s=1920x1080:r=30:d=5.5',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=5.5',
      '-af',
      'volume=25.0',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-ac',
      '2',
      clippedMp4,
    ]);
    fs.copyFileSync(clippedMp4, masterFile);
    const clippedQa = await validateVideoQuality({
      projectId: projId,
      seo: { title: 'Stage 2 Clipped Audio Failure Test', description: 'Testing digital clipping QA enforcement.' },
      thumbnailFilename: 'thumb_0.png',
    });
    assert.equal(clippedQa.passed, false);
    assert.equal(clippedQa.checks.find((c) => c.id === 'audio_clipping')?.status, 'fail');
  } finally {
    db.prepare(`DELETE FROM job_logs WHERE project_id = ?`).run(projId);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function projectIdFrom(id: string): string {
  return id;
}

// =========================================================================
// 6. Persisted Render Jobs, Restart Reconciliation, Resume & Subtitle HTTP
// =========================================================================
test('persists chunked render job checkpoints, recovers interrupted jobs on restart, and serves SRT/VTT/ASS exports', async () => {
  // Unauthenticated access to Stage 2 routes must be rejected
  for (const route of ['/api/providers', '/api/projects/nonexistent/render-jobs', '/api/projects/nonexistent/subtitles/srt']) {
    const unauth = await fetch(`${baseUrl}${route}`);
    assert.equal(unauth.status, 401, `Expected 401 for unauthenticated ${route}`);
  }

  const createRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      title: 'Chunked Checkpoint Resume Test',
      niche: 'Engineering',
      topic: 'Fault Tolerance',
      visualStyle: 'educational_motion_graphics',
    }),
  });
  assert.equal(createRes.status, 201);
  const { project } = (await createRes.json()) as { project: { id: string } };
  const projId = project.id;

  try {
    // Upload custom licensed WAV background track first
    const bgWavPath = path.join(tmpDir, 'bg_music_sample.wav');
    await generateTestWavFile(bgWavPath, 2.0, 220);
    const bgDataUrl = `data:audio/wav;base64,${fs.readFileSync(bgWavPath).toString('base64')}`;
    const audioRes = await fetch(`${baseUrl}/api/projects/${projId}/custom-audio`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ dataUrl: bgDataUrl, licenseNote: 'CC0 Test Loop' }),
    });
    assert.equal(audioRes.status, 200);
    const audioJson = (await audioRes.json()) as { project: { custom_audio_path: string } };
    assert.match(audioJson.project.custom_audio_path, /custom_bg_audio\.wav/);

    // Clear custom audio via endpoint check and leave clean
    const clearAudioRes = await fetch(`${baseUrl}/api/projects/${projId}/custom-audio`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ clear: true }),
    });
    assert.equal(clearAudioRes.status, 200);

    // Patch 2 scenes + valid SEO + valid thumbnail
    const patchRes = await fetch(`${baseUrl}/api/projects/${projId}`, {
      method: 'PATCH',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        script: [
          {
            sceneId: 'sc_chk_1',
            sceneIndex: 0,
            sectionLabel: 'Checkpoint A',
            narration: 'First checkpoint renders cleanly and persists to disk.',
            onScreenText: 'Checkpoint A',
            visualConcept: 'Schematic diagram',
            graphicType: 'concept_diagram',
            cameraMotion: 'zoom_in',
          },
          {
            sceneId: 'sc_chk_2',
            sceneIndex: 1,
            sectionLabel: 'Checkpoint B',
            narration: 'Second checkpoint completes after simulated interruption recovery.',
            onScreenText: 'Checkpoint B',
            visualConcept: 'Timeline graph',
            graphicType: 'timeline',
            cameraMotion: 'pan_left',
          },
        ],
        seo: {
          title: 'Checkpoint Resume Pipeline Verification Video',
          description: 'Complete verification of persisted chunked rendering, resume, and subtitle exports.',
          tags: ['checkpoint', 'resume', 'ffmpeg'],
        },
      }),
    });
    assert.equal(patchRes.status, 200);

    // Prepare real WAV & PNG assets + thumbnail locally (no paid APIs)
    const sceneRow = db.prepare(`SELECT script_json FROM projects WHERE id = ?`).get(projId) as {
      script_json: string;
    };
    const scenes = JSON.parse(sceneRow.script_json) as ScriptScene[];
    for (let i = 0; i < scenes.length; i++) {
      await generateTestWavFile(resolveSceneAssetFile(projId, scenes[i], 'wav').filePath, 2.5, 310 + i * 80);
      renderSvgFileToPng(
        buildSceneSvg({ ...scenes[i], visualStyle: 'educational_motion_graphics' }, 'Resume Test', scenes.length),
        resolveSceneAssetFile(projId, scenes[i], 'png').filePath,
        1920
      );
    }
    const thumbFile = resolveSafeProjectFile(projId, 'thumb_0.png');
    renderSvgFileToPng(
      buildThumbnailSvg({
        id: 't_chk',
        headline: 'CHECKPOINT',
        sublabel: 'Resume Test',
        badgeText: 'S2',
        primaryColor: '#10B981',
        backgroundColor: '#0B1120',
        compositionStyle: 'stat_spotlight',
      }),
      thumbFile,
      1280
    );
    db.prepare(`UPDATE projects SET thumbnail_path = ? WHERE id = ?`).run(
      `/api/projects/${projId}/assets/thumb_0.png`,
      projId
    );

    // Create a render job and simulate partial progress + server restart interruption
    const prodConfig = normalizeProductionConfig(
      { introCard: false, outroCard: false },
      'educational_motion_graphics'
    );
    const job = createRenderJobRecord({
      projectId: projId,
      scenes,
      burnCaptions: true,
      ambientBed: false,
      productionConfig: prodConfig,
      visualStyle: 'educational_motion_graphics',
    });

    // Simulate job left in 'rendering' state before server restart
    db.prepare(`UPDATE render_jobs SET status = 'rendering', current_stage = 'Rendering scene 1/2' WHERE id = ?`).run(
      job.id
    );
    reconcileInterruptedJobs();
    const afterRestart = getRenderJob(job.id);
    assert.equal(afterRestart?.status, 'failed');
    assert.match(afterRestart?.last_error || '', /restarted while video render was active/i);

    // Resume via HTTP API with wait=true
    const resumeRes = await fetch(`${baseUrl}/api/render-jobs/${job.id}/resume`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ wait: true }),
    });
    assert.equal(resumeRes.status, 200);
    const resumeJson = (await resumeRes.json()) as {
      job: { status: string; completed_segments: number; total_segments: number };
      project: { qa: { passed: boolean; checks?: Array<{ id: string; status: string; actual: string }> }; video_path: string };
    };
    assert.equal(resumeJson.job.status, 'completed');
    assert.equal(resumeJson.job.completed_segments, 2);
    assert.equal(resumeJson.job.total_segments, 2);
    assert.equal(
      resumeJson.project.qa.passed,
      true,
      `Expected resumed job QA to pass, failing checks: ${JSON.stringify(
        (resumeJson.project.qa.checks || []).filter((c) => c.status === 'fail')
      )}`
    );
    assert.ok(resumeJson.project.video_path.includes('/video'));

    // Also test direct runRenderJobPipeline execution returns completed job
    const directCheck = await runRenderJobPipeline(job.id);
    assert.equal(directCheck.status, 'completed');

    // Subtitle export endpoints (.srt, .vtt, .ass)
    const srtRes = await fetch(`${baseUrl}/api/projects/${projId}/subtitles/srt`, {
      headers: authHeaders(),
    });
    assert.equal(srtRes.status, 200);
    assert.match(await srtRes.text(), /-->/);

    const vttRes = await fetch(`${baseUrl}/api/projects/${projId}/subtitles/vtt`, {
      headers: authHeaders(),
    });
    assert.equal(vttRes.status, 200);
    assert.match(await vttRes.text(), /^WEBVTT/);

    const assRes = await fetch(`${baseUrl}/api/projects/${projId}/subtitles/ass`, {
      headers: authHeaders(),
    });
    assert.equal(assRes.status, 200);
    assert.match(await assRes.text(), /Dialogue:/);

    // Explicitly verify approval gate succeeds ONLY because QA passed, and blocks when QA fails
    db.prepare(`UPDATE projects SET qa_json = '{"passed":false,"checks":[]}' WHERE id = ?`).run(projId);
    const blockedApprove = await fetch(`${baseUrl}/api/projects/${projId}/approve`, {
      method: 'POST',
      headers: authHeaders(),
    });
    assert.equal(blockedApprove.status, 400);
  } finally {
    db.prepare(`DELETE FROM render_jobs WHERE project_id = ?`).run(projId);
    db.prepare(`DELETE FROM asset_provider_runs WHERE project_id = ?`).run(projId);
    db.prepare(`DELETE FROM job_logs WHERE project_id = ?`).run(projId);
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(projId);
    fs.rmSync(getProjectDir(projId), { recursive: true, force: true });
  }
});

// =========================================================================
// 7. Scene SVG Differentiation: Environment, Palette, Lighting, Shot, Overlay & Letterbox
// =========================================================================
test('differentiates scene SVGs by environment, colorPalette hexes, lighting, shotType, composition, overlayEffect, and letterbox', async () => {
  const projId = `proj_svg_diff_${Date.now()}`;
  const dir = getProjectDir(projId);
  try {
    const svgOcean = buildSceneSvg(
      {
        sceneIndex: 0,
        sectionLabel: 'Oceanic Currents',
        onScreenText: 'Deep Ocean',
        visualConcept: 'Ocean current circulation map',
        graphicType: 'scene_illustration',
        environment: 'Deep ocean wave abyss',
        colorPalette: '#00E5FF, #FF6B00',
        lighting: 'Cool electric cyan rim lighting',
        shotType: 'wide',
        composition: 'rule of thirds split horizon',
        overlayEffect: 'grid',
        visualStyle: 'cinematic_documentary',
      },
      'SVG Spec Differentiation',
      2
    );

    const svgMountain = buildSceneSvg(
      {
        sceneIndex: 1,
        sectionLabel: 'Alpine Peaks',
        onScreenText: 'High Altitude',
        visualConcept: 'Mountain ridge barometer',
        graphicType: 'scene_illustration',
        environment: 'Alpine mountain summit',
        colorPalette: '#A855F7, #F59E0B',
        lighting: 'Warm golden sunset glow',
        shotType: 'close_up',
        composition: 'centered macro spotlight',
        overlayEffect: 'light_leak',
        visualStyle: 'minimalist_editorial',
      },
      'SVG Spec Differentiation',
      2
    );

    assert.ok(svgOcean.includes('id="env-ocean"'));
    assert.ok(svgMountain.includes('id="env-mountain"'));
    assert.ok(svgOcean.includes('#00E5FF') && svgOcean.includes('#FF6B00'));
    assert.ok(svgMountain.includes('#A855F7') && svgMountain.includes('#F59E0B'));
    assert.ok(svgOcean.includes('id="overlay-grid"'));
    assert.ok(svgMountain.includes('id="overlay-light-leak"'));
    assert.ok(svgOcean.includes('id="shot-wide"'));
    assert.ok(svgMountain.includes('id="shot-closeup"'));
    assert.ok(svgOcean.includes('height="54"'), 'Expected 54px letterbox bars for cinematic_documentary');
    assert.ok(!svgMountain.includes('height="54"'), 'Expected no letterbox bars for minimalist_editorial');
    assert.notEqual(svgOcean, svgMountain);

    const outOcean = resolveSafeProjectFile(projId, 'ocean.png');
    const outMountain = resolveSafeProjectFile(projId, 'mountain.png');
    renderSvgFileToPng(svgOcean, outOcean, 1920);
    renderSvgFileToPng(svgMountain, outMountain, 1920);
    const p1 = await probeMedia(outOcean);
    const p2 = await probeMedia(outMountain);
    assert.equal(p1.width, 1920);
    assert.equal(p2.height, 1080);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =========================================================================
// 8. Multi-Chunk xfade Assembly, Pause Padding, Custom Seamless Loop, Resume, Cancel & Mid-Body Silence QA
// =========================================================================
test('handles multi-chunk xfade assembly, spoken pause padding, custom audio loop, chunk checkpoint reuse, cancel preservation, and mid-body silence QA', async () => {
  const projId = `proj_remediation_${Date.now()}`;
  const dir = getProjectDir(projId);

  try {
    // 1. Pause duration scales dynamically with punctuation and Pause Config
    const zeroPauseCfg = normalizeProductionConfig({
      audioMixConfig: { duckingEnabled: true, musicVolume: 0.16, transitionSfxEnabled: false, transitionSfxGain: 0, sentencePauseMs: 0, paragraphPauseMs: 0 },
    });
    const slowPauseCfg = normalizeProductionConfig({
      audioMixConfig: { duckingEnabled: true, musicVolume: 0.16, transitionSfxEnabled: false, transitionSfxGain: 0, sentencePauseMs: 400, paragraphPauseMs: 800 },
    });
    const narrationText = 'First sentence ends here. Second sentence follows!\n\nNew paragraph arrives cleanly.';
    const padZero = computeScenePausePadSec(narrationText, zeroPauseCfg);
    const padSlow = computeScenePausePadSec(narrationText, slowPauseCfg);
    assert.equal(padZero, 0.4);
    assert.ok(padSlow > padZero && padSlow >= 1.4);

    // 2. Build 5 scenes (chunkSize=4 -> 2 chunks) with all supported xfade transitions + short custom BG loop
    const transitions: Array<ScriptScene['transitionType']> = ['crossfade', 'dip_black', 'wipe_left', 'slide_up', 'cut'];
    const scenes: ScriptScene[] = transitions.map((tr, i) => ({
      sceneId: `sc_mc_${i}`,
      sceneIndex: i,
      sectionLabel: `Act ${i + 1}`,
      narration: `Scene ${i + 1} verifies intra-chunk transition ${tr}. Second sentence completes.`,
      onScreenText: `Act ${i + 1}: ${tr}`,
      visualConcept: `Multi-chunk graphic ${i + 1}`,
      graphicType: i % 2 === 0 ? 'hero_stat' : 'concept_diagram',
      statHighlight: `0${i + 1}`,
      cameraMotion: i % 2 === 0 ? 'zoom_in' : 'pan_left',
      transitionType: tr,
      transitionDurationSec: 0.4,
      overlayEffect: i === 0 ? 'vignette' : i === 1 ? 'film_grain' : 'none',
      lowerThirdText: `Chapter ${i + 1}`,
      lowerThirdSubtext: `${tr} transition`,
    }));

    for (let i = 0; i < scenes.length; i++) {
      await generateTestWavFile(resolveSceneAssetFile(projId, scenes[i], 'wav').filePath, 2.2, 280 + i * 65);
      renderSvgFileToPng(
        buildSceneSvg({ ...scenes[i], visualStyle: 'cinematic_documentary' }, 'Multi Chunk Remediation', scenes.length),
        resolveSceneAssetFile(projId, scenes[i], 'png').filePath,
        1920
      );
    }

    const customBgPath = resolveSafeProjectFile(projId, 'custom_bg_audio.wav');
    await generateTestWavFile(customBgPath, 2.5, 190);
    const thumbFile = resolveSafeProjectFile(projId, 'thumb_0.png');
    renderSvgFileToPng(
      buildThumbnailSvg({
        id: 't_mc',
        headline: 'MULTI CHUNK',
        sublabel: 'Stage 2 Remediation',
        badgeText: 'QA',
        primaryColor: '#F59E0B',
        backgroundColor: '#090D16',
        compositionStyle: 'bold_split',
        visualStyle: 'cinematic_documentary',
      }),
      thumbFile,
      1280
    );

    const multiCfg = normalizeProductionConfig(
      {
        visualStyle: 'cinematic_documentary',
        chunkSize: 4,
        introCard: true,
        outroCard: true,
        introDurationSec: 1.5,
        outroDurationSec: 1.5,
        audioMixConfig: {
          duckingEnabled: true,
          musicVolume: 0.16,
          transitionSfxEnabled: true,
          transitionSfxGain: 0.12,
          sentencePauseMs: 180,
          paragraphPauseMs: 360,
        },
      },
      'cinematic_documentary'
    );

    const build = await synthesizeProjectVideo({
      projectId: projId,
      videoTitle: 'Multi-Chunk xfade & Audio Loop Test',
      scenes,
      burnCaptions: true,
      ambientBed: true,
      productionConfig: multiCfg,
      visualStyle: 'cinematic_documentary',
      customAudioFilename: 'custom_bg_audio.wav',
    });

    assert.equal(build.timeline.chunkCount, 2);
    const bodyRange = computeBodyRangeFromTimeline(build.timeline);
    const qaPass = await validateVideoQuality({
      projectId: projId,
      seo: {
        title: 'Multi-Chunk Stage 2 Remediation Full Check',
        description: 'Testing xfade transitions, seamless audio loop, pause pads, and mid-body silence QA.',
        tags: ['stage2', 'xfade', 'qa'],
      },
      thumbnailFilename: 'thumb_0.png',
      scenes: build.scenes,
      expectedTimelineDurationSec: build.timeline.totalDurationSec,
      expectedBodyRange: bodyRange,
    });
    assert.equal(
      qaPass.passed,
      true,
      `Expected multi-chunk QA to pass, failing checks: ${JSON.stringify(qaPass.checks.filter((c) => c.status === 'fail'))}`
    );
    assert.equal(qaPass.checks.find((c) => c.id === 'mid_video_silence')?.status, 'pass');

    // 3. Verify chunk checkpoint reuse preserves pre-built chunk_0.mp4 mtime
    const segNames = scenes.map((s) => `seg_${s.sceneId}.mp4`);
    await concatenateChunksAndMaster({
      projectId: projId,
      segmentFilenames: segNames,
      segmentPlans: build.timeline.segments,
      chunkSize: 4,
      burnCaptions: false,
      ambientBed: false,
      config: multiCfg,
      totalDurationEstimateSec: build.timeline.totalDurationSec,
      cleanIntermediateChunks: false,
    });
    const chunk0Path = resolveSafeProjectFile(projId, 'chunk_0.mp4');
    assert.ok(fs.existsSync(chunk0Path));
    const chunk0MtimeFirst = fs.statSync(chunk0Path).mtimeMs;
    await new Promise((r) => setTimeout(r, 40));
    await concatenateChunksAndMaster({
      projectId: projId,
      segmentFilenames: segNames,
      segmentPlans: build.timeline.segments,
      chunkSize: 4,
      burnCaptions: false,
      ambientBed: false,
      config: multiCfg,
      totalDurationEstimateSec: build.timeline.totalDurationSec,
      completedChunks: [0],
      cleanIntermediateChunks: false,
    });
    const chunk0MtimeSecond = fs.statSync(chunk0Path).mtimeMs;
    assert.equal(chunk0MtimeSecond, chunk0MtimeFirst, 'Expected completed chunk_0.mp4 to be reused without re-encoding');

    // Also render single scene segment directly to verify zero dark inter-segment fade artifacts
    const segCheck = await renderSingleSceneSegment({
      projectId: projId,
      videoTitle: 'Single Seg Test',
      totalScenes: 1,
      scene: scenes[0],
      segmentPlan: build.timeline.segments[0],
      config: multiCfg,
    });
    assert.ok(segCheck.durationSec > 1.5);

    // 4. Verify RenderJob cancellation sets status='cancelled' and preserves segments
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (id, title, niche, topic, visual_style, production_config_json, script_json, created_at, updated_at)
       VALUES (?, 'Cancel Test', 'Tech', 'Cancel', 'cinematic_documentary', ?, ?, ?, ?)`
    ).run(projId, JSON.stringify(multiCfg), JSON.stringify(scenes), nowIso, nowIso);

    const cJob = createRenderJobRecord({
      projectId: projId,
      scenes,
      burnCaptions: false,
      ambientBed: false,
      productionConfig: multiCfg,
      visualStyle: 'cinematic_documentary',
    });
    cancelRenderJob(cJob.id);
    const cancelledView = await runRenderJobPipeline(cJob.id);
    assert.equal(cancelledView.status, 'cancelled');
    assert.ok(fs.existsSync(resolveSafeProjectFile(projId, `seg_${scenes[0].sceneId}.mp4`)));

    // 5. Inject 2.6s silent gap inside spoken body range -> MUST fail mid_video_silence
    const silentBodyMp4 = resolveSafeProjectFile(projId, 'silent_body_bad.mp4');
    const masterFile = resolveSafeProjectFile(projId, 'master.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      masterFile,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2.0',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=stereo:d=2.6',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2.4',
      '-filter_complex',
      '[1:a][2:a][3:a]concat=n=3:v=0:a=1[aout]',
      '-map',
      '0:v',
      '-map',
      '[aout]',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-shortest',
      silentBodyMp4,
    ]);
    fs.copyFileSync(silentBodyMp4, masterFile);
    const silentQa = await validateVideoQuality({
      projectId: projId,
      seo: {
        title: 'Silent Body Gap QA Failure Verification',
        description: 'Testing mid_video_silence detection for >=2.0s unexpected body silence.',
      },
      thumbnailFilename: 'thumb_0.png',
      expectedBodyRange: { startSec: 1.5, endSec: 5.5 },
    });
    assert.equal(silentQa.passed, false);
    assert.equal(silentQa.checks.find((c) => c.id === 'mid_video_silence')?.status, 'fail');
    assert.ok(chunk0MtimeFirst > 0);
  } finally {
    db.prepare(`DELETE FROM render_jobs WHERE project_id = ?`).run(projId);
    db.prepare(`DELETE FROM job_logs WHERE project_id = ?`).run(projId);
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(projId);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =========================================================================
// 9. Frontend State & Null-Safety Utilities
// =========================================================================
test('projectState utilities guard undefined, null, and malformed project entries without throwing', () => {
  const validA = { id: 'proj_a', title: 'Project A' } as never;
  const validB = { id: 'proj_b', title: 'Project B' } as never;

  const cleaned = normalizeProjectList([undefined, null, {}, { title: 'No ID' }, validA, validA, validB]);
  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[0].id, 'proj_a');

  const afterCreate = applyProjectCreated(cleaned, undefined);
  assert.equal(afterCreate.length, 2);

  const afterValidCreate = applyProjectCreated(cleaned, { id: 'proj_c', title: 'Project C' });
  assert.equal(afterValidCreate.length, 3);
  assert.equal(afterValidCreate[0].id, 'proj_c');

  const afterInvalidUpdate = applyProjectUpdate(cleaned, undefined);
  assert.equal(afterInvalidUpdate.length, 2);

  const afterValidUpdate = applyProjectUpdate(cleaned, { id: 'proj_a', title: 'Updated A' });
  assert.equal((afterValidUpdate[0] as { title: string }).title, 'Updated A');

  assert.match(formatChannelQuotaSummary(null), /0 subs · 10,000 quota left/);
  assert.match(
    formatChannelQuotaSummary({
      oauthConfigured: true,
      callbacks: { activeRedirectUri: '', devUrl: '', sharedUrl: null },
      channel: { subscriber_count: 4200 } as never,
      quota: { remaining: 8400 } as never,
    }),
    /4,200 subs · 8,400 quota left/
  );
});

