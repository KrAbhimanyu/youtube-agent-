import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { decryptToken, encryptToken, isTokenEncrypted, isTokenEncryptionConfigured } from './crypto.ts';

const DEFAULT_DATA_DIR = path.resolve(process.cwd(), 'data');
const envDbPath = process.env.YT_AGENT_DB_PATH?.trim();
export const DB_PATH = envDbPath ? path.resolve(envDbPath) : path.join(DEFAULT_DATA_DIR, 'youtube-agent.db');
export const DATA_DIR = path.dirname(DB_PATH);

const envProjectsDir = process.env.YT_AGENT_PROJECTS_DIR?.trim();
export const PROJECTS_DIR = envProjectsDir
  ? path.resolve(envProjectsDir)
  : path.join(DATA_DIR, 'projects');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(PROJECTS_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);

export function withTransaction<T>(fn: (database: DatabaseSync) => T, database: DatabaseSync = db): T {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(database);
    database.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      database.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors if connection already rolled back
    }
    throw err;
  }
}

export function runDatabaseMigrations(database: DatabaseSync = db): void {
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS research_sessions (
      id TEXT PRIMARY KEY,
      niche TEXT NOT NULL,
      region TEXT NOT NULL DEFAULT 'US',
      goal TEXT NOT NULL DEFAULT 'growth',
      summary TEXT NOT NULL,
      topics_json TEXT NOT NULL,
      sources_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS saved_ideas (
      id TEXT PRIMARY KEY,
      niche TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      hook TEXT NOT NULL DEFAULT '',
      angle TEXT NOT NULL DEFAULT '',
      format TEXT NOT NULL DEFAULT 'educational',
      rationale TEXT NOT NULL DEFAULT '',
      target_keywords_json TEXT NOT NULL DEFAULT '[]',
      estimated_runtime_sec INTEGER NOT NULL DEFAULT 60,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      niche TEXT NOT NULL,
      topic TEXT NOT NULL,
      hook TEXT NOT NULL DEFAULT '',
      angle TEXT NOT NULL DEFAULT '',
      format TEXT NOT NULL DEFAULT 'educational',
      voice_name TEXT NOT NULL DEFAULT 'Charon',
      voice_style TEXT NOT NULL DEFAULT 'Confident, engaging YouTube documentary narrator',
      aspect_ratio TEXT NOT NULL DEFAULT '16:9',
      status TEXT NOT NULL DEFAULT 'draft',
      script_json TEXT NOT NULL DEFAULT '[]',
      seo_json TEXT NOT NULL DEFAULT '{}',
      qa_json TEXT NOT NULL DEFAULT '{}',
      thumbnail_variants_json TEXT NOT NULL DEFAULT '[]',
      selected_thumbnail_index INTEGER NOT NULL DEFAULT 0,
      thumbnail_path TEXT NOT NULL DEFAULT '',
      video_path TEXT NOT NULL DEFAULT '',
      video_hash TEXT NOT NULL DEFAULT '',
      duration_sec REAL NOT NULL DEFAULT 0,
      approved_for_upload INTEGER NOT NULL DEFAULT 0,
      approved_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS script_versions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      version_number INTEGER NOT NULL,
      source TEXT NOT NULL DEFAULT 'ai_generate',
      format TEXT NOT NULL DEFAULT 'educational',
      target_duration_sec INTEGER NOT NULL DEFAULT 60,
      tone TEXT NOT NULL DEFAULT '',
      script_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS youtube_accounts (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL,
      channel_title TEXT NOT NULL,
      channel_handle TEXT NOT NULL DEFAULT '',
      channel_thumbnail TEXT NOT NULL DEFAULT '',
      subscriber_count INTEGER NOT NULL DEFAULT 0,
      video_count INTEGER NOT NULL DEFAULT 0,
      view_count INTEGER NOT NULL DEFAULT 0,
      access_token TEXT NOT NULL,
      refresh_token TEXT NOT NULL,
      token_expiry INTEGER NOT NULL,
      scopes TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS upload_jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      youtube_video_id TEXT NOT NULL DEFAULT '',
      resumable_session_uri TEXT NOT NULL DEFAULT '',
      bytes_uploaded INTEGER NOT NULL DEFAULT 0,
      total_bytes INTEGER NOT NULL DEFAULT 0,
      visibility TEXT NOT NULL DEFAULT 'private',
      publish_at TEXT NOT NULL DEFAULT '',
      publish_approved INTEGER NOT NULL DEFAULT 0,
      thumbnail_uploaded INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'queued',
      retry_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS quota_usage (
      date_key TEXT PRIMARY KEY,
      units_used INTEGER NOT NULL DEFAULT 0,
      daily_limit INTEGER NOT NULL DEFAULT 10000,
      operations_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS job_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL DEFAULT '',
      level TEXT NOT NULL DEFAULT 'info',
      stage TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_credentials (
      id TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS render_jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      total_segments INTEGER NOT NULL DEFAULT 0,
      completed_segments INTEGER NOT NULL DEFAULT 0,
      failed_segment_index INTEGER NOT NULL DEFAULT -1,
      current_stage TEXT NOT NULL DEFAULT 'queued',
      burn_captions INTEGER NOT NULL DEFAULT 1,
      ambient_bed INTEGER NOT NULL DEFAULT 1,
      chunk_size INTEGER NOT NULL DEFAULT 12,
      completed_chunks_json TEXT NOT NULL DEFAULT '[]',
      segment_states_json TEXT NOT NULL DEFAULT '[]',
      timeline_json TEXT NOT NULL DEFAULT '{}',
      last_error TEXT NOT NULL DEFAULT '',
      cancel_requested INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL DEFAULT '',
      completed_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS asset_provider_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      scene_id TEXT NOT NULL DEFAULT '',
      provider TEXT NOT NULL,
      asset_kind TEXT NOT NULL DEFAULT 'visual',
      status TEXT NOT NULL DEFAULT 'completed',
      asset_path TEXT NOT NULL DEFAULT '',
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      actual_cost_usd REAL NOT NULL DEFAULT 0,
      provenance TEXT NOT NULL DEFAULT '',
      license_info TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      retry_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
  `);

  // Backward-compatible additive columns on projects table
  const projectCols = database
    .prepare(`PRAGMA table_info(projects)`)
    .all() as Array<{ name: string }>;
  const existingCols = new Set(projectCols.map((c) => c.name));
  const additiveProjectCols: Array<[string, string]> = [
    ['visual_style', `TEXT NOT NULL DEFAULT 'cinematic_documentary'`],
    ['production_config_json', `TEXT NOT NULL DEFAULT '{}'`],
    ['timeline_json', `TEXT NOT NULL DEFAULT '{}'`],
    ['custom_audio_path', `TEXT NOT NULL DEFAULT ''`],
  ];
  for (const [colName, colDef] of additiveProjectCols) {
    if (!existingCols.has(colName)) {
      database.exec(`ALTER TABLE projects ADD COLUMN ${colName} ${colDef};`);
    }
  }
}

export function generateStableSceneId(): string {
  return `sc_${crypto.randomBytes(6).toString('hex')}`;
}

export interface LegacyMigratableScene {
  sceneId?: string;
  sceneIndex?: number;
  audioPath?: string;
  imagePath?: string;
}

export function ensureScenesHaveStableIds<T extends LegacyMigratableScene>(
  scenes: T[],
  options?: { projectId?: string; projectsBaseDir?: string }
): { scenes: Array<T & { sceneId: string; sceneIndex: number }>; changed: boolean } {
  const seen = new Set<string>();
  let changed = false;
  const projectId = options?.projectId;
  const baseDir = options?.projectsBaseDir ?? PROJECTS_DIR;

  const normalized = scenes.map((scene, idx) => {
    let sceneId = typeof scene.sceneId === 'string' ? scene.sceneId.trim() : '';
    const isValid = /^[a-zA-Z0-9_-]{3,80}$/.test(sceneId) && !seen.has(sceneId);
    if (!isValid) {
      sceneId = generateStableSceneId();
      while (seen.has(sceneId)) {
        sceneId = generateStableSceneId();
      }
      changed = true;
    }
    seen.add(sceneId);

    const updated: T & { sceneId: string; sceneIndex: number } = {
      ...scene,
      sceneId,
      sceneIndex: idx,
    };

    if (scene.sceneIndex !== idx) {
      changed = true;
    }

    // Preserve and map legacy index-based asset files (scene_0.wav / scene_0.png) to stable scene_${sceneId} files
    if (projectId) {
      const safeProj = assertSafeId(projectId);
      const projDir = path.resolve(baseDir, safeProj);
      if (projDir.startsWith(baseDir + path.sep) && fs.existsSync(projDir)) {
        const legacyWav = path.resolve(projDir, `scene_${idx}.wav`);
        const stableWavName = `scene_${sceneId}.wav`;
        const stableWav = path.resolve(projDir, stableWavName);
        if (!fs.existsSync(stableWav) && fs.existsSync(legacyWav)) {
          fs.copyFileSync(legacyWav, stableWav);
        }
        if (
          typeof updated.audioPath === 'string' &&
          updated.audioPath.includes(`/scene_${idx}.wav`) &&
          fs.existsSync(stableWav)
        ) {
          const suffix = updated.audioPath.includes('?')
            ? updated.audioPath.slice(updated.audioPath.indexOf('?'))
            : '';
          updated.audioPath = `/api/projects/${safeProj}/assets/${stableWavName}${suffix}`;
          changed = true;
        }

        const legacyPng = path.resolve(projDir, `scene_${idx}.png`);
        const stablePngName = `scene_${sceneId}.png`;
        const stablePng = path.resolve(projDir, stablePngName);
        if (!fs.existsSync(stablePng) && fs.existsSync(legacyPng)) {
          fs.copyFileSync(legacyPng, stablePng);
        }
        if (
          typeof updated.imagePath === 'string' &&
          updated.imagePath.includes(`/scene_${idx}.png`) &&
          fs.existsSync(stablePng)
        ) {
          const suffix = updated.imagePath.includes('?')
            ? updated.imagePath.slice(updated.imagePath.indexOf('?'))
            : '';
          updated.imagePath = `/api/projects/${safeProj}/assets/${stablePngName}${suffix}`;
          changed = true;
        }
      }
    }

    return updated;
  });

  return { scenes: normalized, changed };
}

export function migrateLegacyScenesAndAssets(
  database: DatabaseSync = db,
  projectsBaseDir: string = PROJECTS_DIR
): number {
  return withTransaction((trx) => {
    let migratedProjects = 0;
    const projectRows = trx
      .prepare(`SELECT id, script_json FROM projects`)
      .all() as Array<{ id: string; script_json: string }>;

    for (const row of projectRows) {
      let parsed: LegacyMigratableScene[] = [];
      try {
        const raw = JSON.parse(row.script_json || '[]');
        if (Array.isArray(raw)) parsed = raw;
      } catch {
        continue;
      }
      if (!parsed.length) continue;

      const { scenes, changed } = ensureScenesHaveStableIds(parsed, {
        projectId: row.id,
        projectsBaseDir,
      });

      if (changed) {
        trx
          .prepare(`UPDATE projects SET script_json = ? WHERE id = ?`)
          .run(JSON.stringify(scenes), row.id);
        migratedProjects++;
      }

      // Also ensure stored script_versions for this project carry stable sceneIds
      const versionRows = trx
        .prepare(`SELECT id, script_json FROM script_versions WHERE project_id = ?`)
        .all(row.id) as Array<{ id: string; script_json: string }>;
      for (const ver of versionRows) {
        try {
          const vRaw = JSON.parse(ver.script_json || '[]');
          if (!Array.isArray(vRaw) || !vRaw.length) continue;
          const vNorm = ensureScenesHaveStableIds(vRaw as LegacyMigratableScene[]);
          if (vNorm.changed) {
            trx
              .prepare(`UPDATE script_versions SET script_json = ? WHERE id = ?`)
              .run(JSON.stringify(vNorm.scenes), ver.id);
          }
        } catch {
          // Preserve unparseable historical records untouched
        }
      }
    }
    return migratedProjects;
  }, database);
}

export function migratePlaintextYouTubeTokens(database: DatabaseSync = db): {
  migratedCount: number;
  pendingEncryptionKey: number;
  unreadableCount: number;
} {
  const rows = database
    .prepare(`SELECT id, access_token, refresh_token FROM youtube_accounts`)
    .all() as Array<{ id: string; access_token: string; refresh_token: string }>;

  let migratedCount = 0;
  let pendingEncryptionKey = 0;
  let unreadableCount = 0;

  for (const row of rows) {
    const needsAccessEnc = Boolean(row.access_token) && !isTokenEncrypted(row.access_token);
    const needsRefreshEnc = Boolean(row.refresh_token) && !isTokenEncrypted(row.refresh_token);

    if (needsAccessEnc || needsRefreshEnc) {
      if (!isTokenEncryptionConfigured()) {
        pendingEncryptionKey++;
        continue;
      }
      withTransaction((trx) => {
        const nextAccess = needsAccessEnc ? encryptToken(row.access_token) : row.access_token;
        const nextRefresh = needsRefreshEnc ? encryptToken(row.refresh_token) : row.refresh_token;
        trx
          .prepare(`UPDATE youtube_accounts SET access_token = ?, refresh_token = ?, updated_at = ? WHERE id = ?`)
          .run(nextAccess, nextRefresh, new Date().toISOString(), row.id);
      }, database);
      migratedCount++;
      continue;
    }

    // If encrypted with a previous key during key rotation, seamlessly upgrade to primary key
    if (isTokenEncryptionConfigured()) {
      try {
        const decAccess = decryptToken(row.access_token);
        const decRefresh = decryptToken(row.refresh_token);
        if (decAccess.usedPreviousKey || decRefresh.usedPreviousKey) {
          withTransaction((trx) => {
            trx
              .prepare(`UPDATE youtube_accounts SET access_token = ?, refresh_token = ?, updated_at = ? WHERE id = ?`)
              .run(encryptToken(decAccess.plaintext), encryptToken(decRefresh.plaintext), new Date().toISOString(), row.id);
          }, database);
          migratedCount++;
        }
      } catch {
        // Never delete un-decryptable records; preserve so user can reconnect or restore key
        unreadableCount++;
      }
    }
  }

  return { migratedCount, pendingEncryptionKey, unreadableCount };
}

runDatabaseMigrations(db);
migrateLegacyScenesAndAssets(db, PROJECTS_DIR);
migratePlaintextYouTubeTokens(db);

export interface StudioSettings {
  defaultVoiceName: string;
  defaultVoiceStyle: string;
  defaultFormat: 'educational' | 'tutorial' | 'storytelling' | 'documentary' | 'entertainment';
  defaultDurationSec: number;
  defaultTone: string;
  defaultBurnCaptions: boolean;
  defaultAmbientBed: boolean;
  defaultVisibility: 'private' | 'unlisted';
  defaultVisualStyle: string;
  allowPaidImageProvider: boolean;
  allowPaidVideoProvider: boolean;
}

export const DEFAULT_STUDIO_SETTINGS: StudioSettings = {
  defaultVoiceName: 'Charon',
  defaultVoiceStyle: 'Clear, engaging YouTube documentary narrator',
  defaultFormat: 'educational',
  defaultDurationSec: 0,
  defaultTone: 'Analytical, authoritative, clear YouTube storytelling',
  defaultBurnCaptions: true,
  defaultAmbientBed: true,
  defaultVisibility: 'private',
  defaultVisualStyle: 'cinematic_documentary',
  allowPaidImageProvider: false,
  allowPaidVideoProvider: false,
};

function sanitizeTargetDurationSetting(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0; // 0 = Auto / Script-Driven
  return Math.max(15, Math.round(n));
}

export function validateTargetDurationInput(raw: unknown, fieldName = 'targetDurationSec'): number {
  if (raw === undefined || raw === null || raw === '') return 0;
  if (typeof raw === 'boolean') {
    throw new Error(`${fieldName} must be 0 (Auto) or a number >= 15 seconds.`);
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || (n > 0 && n < 15)) {
    throw new Error(`${fieldName} must be 0 (Auto) or at least 15 seconds.`);
  }
  return n === 0 ? 0 : Math.round(n);
}

export function getAppSettings(): StudioSettings {
  const rows = db.prepare(`SELECT key, value FROM app_settings`).all() as Array<{
    key: string;
    value: string;
  }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const allowedFormats = ['educational', 'tutorial', 'storytelling', 'documentary', 'entertainment'];
  const rawFormat = map.get('defaultFormat') || DEFAULT_STUDIO_SETTINGS.defaultFormat;
  return {
    defaultVoiceName: map.get('defaultVoiceName') || DEFAULT_STUDIO_SETTINGS.defaultVoiceName,
    defaultVoiceStyle: map.get('defaultVoiceStyle') || DEFAULT_STUDIO_SETTINGS.defaultVoiceStyle,
    defaultFormat: (allowedFormats.includes(rawFormat)
      ? rawFormat
      : 'educational') as StudioSettings['defaultFormat'],
    defaultDurationSec:
      map.get('defaultDurationSec') !== undefined
        ? sanitizeTargetDurationSetting(map.get('defaultDurationSec'))
        : DEFAULT_STUDIO_SETTINGS.defaultDurationSec,
    defaultTone: map.get('defaultTone') || DEFAULT_STUDIO_SETTINGS.defaultTone,
    defaultBurnCaptions:
      map.get('defaultBurnCaptions') !== undefined
        ? map.get('defaultBurnCaptions') === 'true'
        : DEFAULT_STUDIO_SETTINGS.defaultBurnCaptions,
    defaultAmbientBed:
      map.get('defaultAmbientBed') !== undefined
        ? map.get('defaultAmbientBed') === 'true'
        : DEFAULT_STUDIO_SETTINGS.defaultAmbientBed,
    defaultVisibility:
      map.get('defaultVisibility') === 'unlisted' ? 'unlisted' : DEFAULT_STUDIO_SETTINGS.defaultVisibility,
    defaultVisualStyle: map.get('defaultVisualStyle') || DEFAULT_STUDIO_SETTINGS.defaultVisualStyle,
    allowPaidImageProvider: map.get('allowPaidImageProvider') === 'true',
    allowPaidVideoProvider: map.get('allowPaidVideoProvider') === 'true',
  };
}

export function updateAppSettings(patch: Partial<StudioSettings>): StudioSettings {
  const current = getAppSettings();
  const next: StudioSettings = {
    ...current,
    ...patch,
    defaultDurationSec:
      patch.defaultDurationSec !== undefined
        ? validateTargetDurationInput(patch.defaultDurationSec, 'defaultDurationSec')
        : current.defaultDurationSec,
    defaultVisibility:
      patch.defaultVisibility === 'unlisted'
        ? 'unlisted'
        : patch.defaultVisibility === 'private'
          ? 'private'
          : current.defaultVisibility,
    allowPaidImageProvider:
      patch.allowPaidImageProvider !== undefined
        ? Boolean(patch.allowPaidImageProvider)
        : current.allowPaidImageProvider,
    allowPaidVideoProvider:
      patch.allowPaidVideoProvider !== undefined
        ? Boolean(patch.allowPaidVideoProvider)
        : current.allowPaidVideoProvider,
  };

  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  );
  for (const [k, v] of Object.entries(next)) {
    stmt.run(k, String(v), now);
  }
  return getAppSettings();
}

export function saveScriptVersion(params: {
  projectId: string;
  scriptJson: string;
  source: 'ai_generate' | 'manual_edit' | 'restore';
  format: string;
  targetDurationSec: number;
  tone: string;
}): number {
  const maxRow = db
    .prepare(`SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM script_versions WHERE project_id = ?`)
    .get(params.projectId) as { max_ver: number };
  const nextVersion = Number(maxRow?.max_ver ?? 0) + 1;
  const verId = `sver_${Date.now()}_${nextVersion}`;
  db.prepare(
    `INSERT INTO script_versions (id, project_id, version_number, source, format, target_duration_sec, tone, script_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    verId,
    params.projectId,
    nextVersion,
    params.source,
    params.format,
    params.targetDurationSec,
    params.tone,
    params.scriptJson,
    new Date().toISOString()
  );
  return nextVersion;
}

export function reconcileInterruptedJobs(): number {
  const now = new Date().toISOString();
  const interruptedUploads = db
    .prepare(`SELECT id, project_id FROM upload_jobs WHERE status IN ('uploading', 'queued')`)
    .all() as Array<{ id: string; project_id: string }>;

  for (const job of interruptedUploads) {
    db.prepare(
      `UPDATE upload_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`
    ).run(
      'Server restarted while upload was active. Click Resume Upload to continue from last acknowledged byte offset.',
      now,
      job.id
    );
    addLog(
      'recovery',
      `Marked interrupted upload job ${job.id} as recoverable after server restart`,
      'warn',
      job.project_id
    );
  }

  const interruptedRenders = db
    .prepare(
      `SELECT id, project_id FROM render_jobs WHERE status IN ('queued', 'planning', 'rendering', 'concatenating', 'finalizing')`
    )
    .all() as Array<{ id: string; project_id: string }>;

  for (const job of interruptedRenders) {
    db.prepare(
      `UPDATE render_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`
    ).run(
      'Server restarted while video render was active. Click Resume Render to continue from completed scene checkpoints.',
      now,
      job.id
    );
    addLog(
      'recovery',
      `Marked interrupted render job ${job.id} as recoverable after server restart`,
      'warn',
      job.project_id
    );
  }

  return interruptedUploads.length + interruptedRenders.length;
}

export function assertSafeId(id: string): string {
  if (!id || !/^[a-zA-Z0-9_-]{3,80}$/.test(id)) {
    throw new Error('Invalid resource identifier');
  }
  return id;
}

export function getProjectDir(projectId: string): string {
  const safe = assertSafeId(projectId);
  const resolved = path.resolve(PROJECTS_DIR, safe);
  if (!resolved.startsWith(PROJECTS_DIR + path.sep)) {
    throw new Error('Path traversal blocked');
  }
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

export function resolveSafeProjectFile(projectId: string, filename: string): string {
  const dir = getProjectDir(projectId);
  const cleanName = path.basename(filename);
  if (!cleanName || cleanName === '.' || cleanName === '..') {
    throw new Error('Invalid filename');
  }
  const resolved = path.resolve(dir, cleanName);
  if (!resolved.startsWith(dir + path.sep)) {
    throw new Error('Invalid project file path');
  }
  return resolved;
}

export function addLog(
  stage: string,
  message: string,
  level: 'info' | 'warn' | 'error' | 'success' = 'info',
  projectId = ''
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO job_logs (project_id, level, stage, message, created_at) VALUES (?, ?, ?, ?, ?)`
  ).run(projectId, level, stage, message, now);
}

export function getTodayDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export function recordQuotaUsage(operation: string, units: number): void {
  const dateKey = getTodayDateKey();
  const now = new Date().toISOString();
  const existing = db
    .prepare(`SELECT units_used, operations_json FROM quota_usage WHERE date_key = ?`)
    .get(dateKey) as { units_used: number; operations_json: string } | undefined;

  if (!existing) {
    const ops = [{ operation, units, at: now }];
    db.prepare(
      `INSERT INTO quota_usage (date_key, units_used, daily_limit, operations_json, updated_at) VALUES (?, ?, 10000, ?, ?)`
    ).run(dateKey, units, JSON.stringify(ops), now);
    return;
  }

  let ops: Array<{ operation: string; units: number; at: string }> = [];
  try {
    ops = JSON.parse(existing.operations_json);
  } catch {
    ops = [];
  }
  ops.unshift({ operation, units, at: now });
  if (ops.length > 50) ops = ops.slice(0, 50);

  db.prepare(
    `UPDATE quota_usage SET units_used = units_used + ?, operations_json = ?, updated_at = ? WHERE date_key = ?`
  ).run(units, JSON.stringify(ops), now, dateKey);
}

export function getQuotaStatus(): {
  dateKey: string;
  unitsUsed: number;
  dailyLimit: number;
  remaining: number;
  operations: Array<{ operation: string; units: number; at: string }>;
} {
  const dateKey = getTodayDateKey();
  const row = db
    .prepare(`SELECT units_used, daily_limit, operations_json FROM quota_usage WHERE date_key = ?`)
    .get(dateKey) as { units_used: number; daily_limit: number; operations_json: string } | undefined;

  if (!row) {
    return { dateKey, unitsUsed: 0, dailyLimit: 10000, remaining: 10000, operations: [] };
  }
  let operations: Array<{ operation: string; units: number; at: string }> = [];
  try {
    operations = JSON.parse(row.operations_json);
  } catch {
    operations = [];
  }
  return {
    dateKey,
    unitsUsed: row.units_used,
    dailyLimit: row.daily_limit,
    remaining: Math.max(0, row.daily_limit - row.units_used),
    operations,
  };
}
