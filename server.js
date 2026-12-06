// server.ts
import "dotenv/config";
import { execFileSync } from "node:child_process";
import crypto8 from "node:crypto";
import fs7 from "node:fs";
import path4 from "node:path";
import express from "express";

// server/auth.ts
import crypto3 from "node:crypto";

// server/crypto.ts
import crypto from "node:crypto";
var ENCRYPTED_PREFIX = "enc:v1:";
function deriveAes256Key(rawSecret) {
  const trimmed = rawSecret.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  if (/^[A-Za-z0-9+/]{43}=$/.test(trimmed) || /^[A-Za-z0-9+/]{44}$/.test(trimmed)) {
    const decoded = Buffer.from(trimmed, "base64");
    if (decoded.byteLength === 32) {
      return decoded;
    }
  }
  return crypto.createHash("sha256").update(trimmed, "utf8").digest();
}
function isTokenEncryptionConfigured() {
  const key = process.env.TOKEN_ENCRYPTION_KEY?.trim() ?? "";
  return key.length >= 16 && key !== "MY_TOKEN_ENCRYPTION_KEY";
}
function isTokenEncrypted(value) {
  return value.startsWith(ENCRYPTED_PREFIX);
}
function encryptToken(plaintext) {
  if (!plaintext) return "";
  if (!isTokenEncryptionConfigured()) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY is not configured (minimum 16 characters or 64-char hex). Add TOKEN_ENCRYPTION_KEY to Settings > Secrets before storing OAuth credentials."
    );
  }
  const key = deriveAes256Key(process.env.TOKEN_ENCRYPTION_KEY);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENCRYPTED_PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}
function decryptToken(storedValue) {
  if (!storedValue) {
    return { plaintext: "", wasLegacyPlaintext: false, usedPreviousKey: false };
  }
  if (!isTokenEncrypted(storedValue)) {
    return { plaintext: storedValue, wasLegacyPlaintext: true, usedPreviousKey: false };
  }
  const parts = storedValue.slice(ENCRYPTED_PREFIX.length).split(":");
  if (parts.length !== 3) {
    throw new Error("Stored OAuth token payload is malformed. Please reconnect your YouTube channel.");
  }
  const [ivB64, tagB64, cipherB64] = parts;
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  const ciphertext = Buffer.from(cipherB64, "base64");
  const tryDecryptWith = (secret) => {
    const key = deriveAes256Key(secret);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  };
  if (isTokenEncryptionConfigured()) {
    try {
      return {
        plaintext: tryDecryptWith(process.env.TOKEN_ENCRYPTION_KEY),
        wasLegacyPlaintext: false,
        usedPreviousKey: false
      };
    } catch {
    }
  }
  const prevKey = process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS?.trim();
  if (prevKey && prevKey.length >= 16) {
    try {
      return {
        plaintext: tryDecryptWith(prevKey),
        wasLegacyPlaintext: false,
        usedPreviousKey: true
      };
    } catch {
    }
  }
  throw new Error(
    "Unable to decrypt stored YouTube OAuth tokens with the configured TOKEN_ENCRYPTION_KEY. Reconnect your YouTube channel or restore the previous encryption key."
  );
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}
function verifyPassword(password, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hexHash] = parts;
  const expected = Buffer.from(hexHash, "hex");
  const actual = crypto.scryptSync(password, salt, expected.byteLength);
  if (actual.byteLength !== expected.byteLength) return false;
  return crypto.timingSafeEqual(actual, expected);
}
function timingSafeStringEqual(a, b) {
  const aBuf = crypto.createHash("sha256").update(a, "utf8").digest();
  const bBuf = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(aBuf, bBuf);
}
function hashSessionToken(token) {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

// server/db.ts
import crypto2 from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
var DEFAULT_DATA_DIR = path.resolve(process.cwd(), "data");
var envDbPath = process.env.YT_AGENT_DB_PATH?.trim();
var DB_PATH = envDbPath ? path.resolve(envDbPath) : path.join(DEFAULT_DATA_DIR, "youtube-agent.db");
var DATA_DIR = path.dirname(DB_PATH);
var envProjectsDir = process.env.YT_AGENT_PROJECTS_DIR?.trim();
var PROJECTS_DIR = envProjectsDir ? path.resolve(envProjectsDir) : path.join(DATA_DIR, "projects");
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(PROJECTS_DIR, { recursive: true });
var db = new DatabaseSync(DB_PATH);
function withTransaction(fn, database = db) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = fn(database);
    database.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      database.exec("ROLLBACK");
    } catch {
    }
    throw err;
  }
}
function runDatabaseMigrations(database = db) {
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
  const projectCols = database.prepare(`PRAGMA table_info(projects)`).all();
  const existingCols = new Set(projectCols.map((c) => c.name));
  const additiveProjectCols = [
    ["visual_style", `TEXT NOT NULL DEFAULT 'cinematic_documentary'`],
    ["production_config_json", `TEXT NOT NULL DEFAULT '{}'`],
    ["timeline_json", `TEXT NOT NULL DEFAULT '{}'`],
    ["custom_audio_path", `TEXT NOT NULL DEFAULT ''`]
  ];
  for (const [colName, colDef] of additiveProjectCols) {
    if (!existingCols.has(colName)) {
      database.exec(`ALTER TABLE projects ADD COLUMN ${colName} ${colDef};`);
    }
  }
}
function generateStableSceneId() {
  return `sc_${crypto2.randomBytes(6).toString("hex")}`;
}
function ensureScenesHaveStableIds(scenes, options) {
  const seen = /* @__PURE__ */ new Set();
  let changed = false;
  const projectId = options?.projectId;
  const baseDir = options?.projectsBaseDir ?? PROJECTS_DIR;
  const normalized = scenes.map((scene, idx) => {
    let sceneId = typeof scene.sceneId === "string" ? scene.sceneId.trim() : "";
    const isValid = /^[a-zA-Z0-9_-]{3,80}$/.test(sceneId) && !seen.has(sceneId);
    if (!isValid) {
      sceneId = generateStableSceneId();
      while (seen.has(sceneId)) {
        sceneId = generateStableSceneId();
      }
      changed = true;
    }
    seen.add(sceneId);
    const updated = {
      ...scene,
      sceneId,
      sceneIndex: idx
    };
    if (scene.sceneIndex !== idx) {
      changed = true;
    }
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
        if (typeof updated.audioPath === "string" && updated.audioPath.includes(`/scene_${idx}.wav`) && fs.existsSync(stableWav)) {
          const suffix = updated.audioPath.includes("?") ? updated.audioPath.slice(updated.audioPath.indexOf("?")) : "";
          updated.audioPath = `/api/projects/${safeProj}/assets/${stableWavName}${suffix}`;
          changed = true;
        }
        const legacyPng = path.resolve(projDir, `scene_${idx}.png`);
        const stablePngName = `scene_${sceneId}.png`;
        const stablePng = path.resolve(projDir, stablePngName);
        if (!fs.existsSync(stablePng) && fs.existsSync(legacyPng)) {
          fs.copyFileSync(legacyPng, stablePng);
        }
        if (typeof updated.imagePath === "string" && updated.imagePath.includes(`/scene_${idx}.png`) && fs.existsSync(stablePng)) {
          const suffix = updated.imagePath.includes("?") ? updated.imagePath.slice(updated.imagePath.indexOf("?")) : "";
          updated.imagePath = `/api/projects/${safeProj}/assets/${stablePngName}${suffix}`;
          changed = true;
        }
      }
    }
    return updated;
  });
  return { scenes: normalized, changed };
}
function migrateLegacyScenesAndAssets(database = db, projectsBaseDir = PROJECTS_DIR) {
  return withTransaction((trx) => {
    let migratedProjects = 0;
    const projectRows = trx.prepare(`SELECT id, script_json FROM projects`).all();
    for (const row of projectRows) {
      let parsed = [];
      try {
        const raw = JSON.parse(row.script_json || "[]");
        if (Array.isArray(raw)) parsed = raw;
      } catch {
        continue;
      }
      if (!parsed.length) continue;
      const { scenes, changed } = ensureScenesHaveStableIds(parsed, {
        projectId: row.id,
        projectsBaseDir
      });
      if (changed) {
        trx.prepare(`UPDATE projects SET script_json = ? WHERE id = ?`).run(JSON.stringify(scenes), row.id);
        migratedProjects++;
      }
      const versionRows = trx.prepare(`SELECT id, script_json FROM script_versions WHERE project_id = ?`).all(row.id);
      for (const ver of versionRows) {
        try {
          const vRaw = JSON.parse(ver.script_json || "[]");
          if (!Array.isArray(vRaw) || !vRaw.length) continue;
          const vNorm = ensureScenesHaveStableIds(vRaw);
          if (vNorm.changed) {
            trx.prepare(`UPDATE script_versions SET script_json = ? WHERE id = ?`).run(JSON.stringify(vNorm.scenes), ver.id);
          }
        } catch {
        }
      }
    }
    return migratedProjects;
  }, database);
}
function migratePlaintextYouTubeTokens(database = db) {
  const rows = database.prepare(`SELECT id, access_token, refresh_token FROM youtube_accounts`).all();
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
        trx.prepare(`UPDATE youtube_accounts SET access_token = ?, refresh_token = ?, updated_at = ? WHERE id = ?`).run(nextAccess, nextRefresh, (/* @__PURE__ */ new Date()).toISOString(), row.id);
      }, database);
      migratedCount++;
      continue;
    }
    if (isTokenEncryptionConfigured()) {
      try {
        const decAccess = decryptToken(row.access_token);
        const decRefresh = decryptToken(row.refresh_token);
        if (decAccess.usedPreviousKey || decRefresh.usedPreviousKey) {
          withTransaction((trx) => {
            trx.prepare(`UPDATE youtube_accounts SET access_token = ?, refresh_token = ?, updated_at = ? WHERE id = ?`).run(encryptToken(decAccess.plaintext), encryptToken(decRefresh.plaintext), (/* @__PURE__ */ new Date()).toISOString(), row.id);
          }, database);
          migratedCount++;
        }
      } catch {
        unreadableCount++;
      }
    }
  }
  return { migratedCount, pendingEncryptionKey, unreadableCount };
}
runDatabaseMigrations(db);
migrateLegacyScenesAndAssets(db, PROJECTS_DIR);
migratePlaintextYouTubeTokens(db);
var DEFAULT_STUDIO_SETTINGS = {
  defaultVoiceName: "Charon",
  defaultVoiceStyle: "Clear, engaging YouTube documentary narrator",
  defaultFormat: "educational",
  defaultDurationSec: 0,
  defaultTone: "Analytical, authoritative, clear YouTube storytelling",
  defaultBurnCaptions: true,
  defaultAmbientBed: true,
  defaultVisibility: "private",
  defaultVisualStyle: "cinematic_documentary",
  allowPaidImageProvider: false,
  allowPaidVideoProvider: false
};
function sanitizeTargetDurationSetting(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(21600, Math.max(15, Math.round(n)));
}
function getAppSettings() {
  const rows = db.prepare(`SELECT key, value FROM app_settings`).all();
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const allowedFormats = ["educational", "tutorial", "storytelling", "documentary", "entertainment"];
  const rawFormat = map.get("defaultFormat") || DEFAULT_STUDIO_SETTINGS.defaultFormat;
  return {
    defaultVoiceName: map.get("defaultVoiceName") || DEFAULT_STUDIO_SETTINGS.defaultVoiceName,
    defaultVoiceStyle: map.get("defaultVoiceStyle") || DEFAULT_STUDIO_SETTINGS.defaultVoiceStyle,
    defaultFormat: allowedFormats.includes(rawFormat) ? rawFormat : "educational",
    defaultDurationSec: map.get("defaultDurationSec") !== void 0 ? sanitizeTargetDurationSetting(map.get("defaultDurationSec")) : DEFAULT_STUDIO_SETTINGS.defaultDurationSec,
    defaultTone: map.get("defaultTone") || DEFAULT_STUDIO_SETTINGS.defaultTone,
    defaultBurnCaptions: map.get("defaultBurnCaptions") !== void 0 ? map.get("defaultBurnCaptions") === "true" : DEFAULT_STUDIO_SETTINGS.defaultBurnCaptions,
    defaultAmbientBed: map.get("defaultAmbientBed") !== void 0 ? map.get("defaultAmbientBed") === "true" : DEFAULT_STUDIO_SETTINGS.defaultAmbientBed,
    defaultVisibility: map.get("defaultVisibility") === "unlisted" ? "unlisted" : DEFAULT_STUDIO_SETTINGS.defaultVisibility,
    defaultVisualStyle: map.get("defaultVisualStyle") || DEFAULT_STUDIO_SETTINGS.defaultVisualStyle,
    allowPaidImageProvider: map.get("allowPaidImageProvider") === "true",
    allowPaidVideoProvider: map.get("allowPaidVideoProvider") === "true"
  };
}
function updateAppSettings(patch) {
  const current = getAppSettings();
  const next = {
    ...current,
    ...patch,
    defaultDurationSec: patch.defaultDurationSec !== void 0 ? sanitizeTargetDurationSetting(patch.defaultDurationSec) : current.defaultDurationSec,
    defaultVisibility: patch.defaultVisibility === "unlisted" ? "unlisted" : patch.defaultVisibility === "private" ? "private" : current.defaultVisibility,
    allowPaidImageProvider: patch.allowPaidImageProvider !== void 0 ? Boolean(patch.allowPaidImageProvider) : current.allowPaidImageProvider,
    allowPaidVideoProvider: patch.allowPaidVideoProvider !== void 0 ? Boolean(patch.allowPaidVideoProvider) : current.allowPaidVideoProvider
  };
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const stmt = db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  );
  for (const [k, v] of Object.entries(next)) {
    stmt.run(k, String(v), now);
  }
  return getAppSettings();
}
function saveScriptVersion(params) {
  const maxRow = db.prepare(`SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM script_versions WHERE project_id = ?`).get(params.projectId);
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
    (/* @__PURE__ */ new Date()).toISOString()
  );
  return nextVersion;
}
function reconcileInterruptedJobs() {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const interruptedUploads = db.prepare(`SELECT id, project_id FROM upload_jobs WHERE status IN ('uploading', 'queued')`).all();
  for (const job of interruptedUploads) {
    db.prepare(
      `UPDATE upload_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`
    ).run(
      "Server restarted while upload was active. Click Resume Upload to continue from last acknowledged byte offset.",
      now,
      job.id
    );
    addLog(
      "recovery",
      `Marked interrupted upload job ${job.id} as recoverable after server restart`,
      "warn",
      job.project_id
    );
  }
  const interruptedRenders = db.prepare(
    `SELECT id, project_id FROM render_jobs WHERE status IN ('queued', 'planning', 'rendering', 'concatenating', 'finalizing')`
  ).all();
  for (const job of interruptedRenders) {
    db.prepare(
      `UPDATE render_jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`
    ).run(
      "Server restarted while video render was active. Click Resume Render to continue from completed scene checkpoints.",
      now,
      job.id
    );
    addLog(
      "recovery",
      `Marked interrupted render job ${job.id} as recoverable after server restart`,
      "warn",
      job.project_id
    );
  }
  return interruptedUploads.length + interruptedRenders.length;
}
function assertSafeId(id) {
  if (!id || !/^[a-zA-Z0-9_-]{3,80}$/.test(id)) {
    throw new Error("Invalid resource identifier");
  }
  return id;
}
function getProjectDir(projectId) {
  const safe = assertSafeId(projectId);
  const resolved = path.resolve(PROJECTS_DIR, safe);
  if (!resolved.startsWith(PROJECTS_DIR + path.sep)) {
    throw new Error("Path traversal blocked");
  }
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}
function resolveSafeProjectFile(projectId, filename) {
  const dir = getProjectDir(projectId);
  const cleanName = path.basename(filename);
  if (!cleanName || cleanName === "." || cleanName === "..") {
    throw new Error("Invalid filename");
  }
  const resolved = path.resolve(dir, cleanName);
  if (!resolved.startsWith(dir + path.sep)) {
    throw new Error("Invalid project file path");
  }
  return resolved;
}
function addLog(stage, message, level = "info", projectId = "") {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `INSERT INTO job_logs (project_id, level, stage, message, created_at) VALUES (?, ?, ?, ?, ?)`
  ).run(projectId, level, stage, message, now);
}
function getTodayDateKey() {
  return (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
}
function recordQuotaUsage(operation, units) {
  const dateKey = getTodayDateKey();
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const existing = db.prepare(`SELECT units_used, operations_json FROM quota_usage WHERE date_key = ?`).get(dateKey);
  if (!existing) {
    const ops2 = [{ operation, units, at: now }];
    db.prepare(
      `INSERT INTO quota_usage (date_key, units_used, daily_limit, operations_json, updated_at) VALUES (?, ?, 10000, ?, ?)`
    ).run(dateKey, units, JSON.stringify(ops2), now);
    return;
  }
  let ops = [];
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
function getQuotaStatus() {
  const dateKey = getTodayDateKey();
  const row = db.prepare(`SELECT units_used, daily_limit, operations_json FROM quota_usage WHERE date_key = ?`).get(dateKey);
  if (!row) {
    return { dateKey, unitsUsed: 0, dailyLimit: 1e4, remaining: 1e4, operations: [] };
  }
  let operations = [];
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
    operations
  };
}

// server/auth.ts
var SESSION_COOKIE_NAME = "yt_agent_session";
var SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
var AuthConflictError = class extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 403;
    this.name = "AuthConflictError";
  }
};
function hasEnvAdminPassword() {
  const pw = process.env.APP_ADMIN_PASSWORD?.trim() ?? "";
  return pw.length >= 8 && pw !== "MY_ADMIN_PASSWORD";
}
function isAuthConfigured() {
  if (hasEnvAdminPassword()) return true;
  const row = db.prepare(`SELECT id FROM auth_credentials WHERE id = 'admin'`).get();
  return Boolean(row);
}
function getAuthMode() {
  if (hasEnvAdminPassword()) return "env";
  const row = db.prepare(`SELECT id FROM auth_credentials WHERE id = 'admin'`).get();
  return row ? "database" : "unconfigured";
}
function setupInitialAdminPassword(password) {
  const trimmed = String(password ?? "").trim();
  if (trimmed.length < 8) {
    throw new Error("Password must be at least 8 characters long.");
  }
  if (trimmed.length > 128) {
    throw new Error("Password must be 128 characters or fewer.");
  }
  if (hasEnvAdminPassword()) {
    throw new AuthConflictError(
      "Admin authentication is already configured via APP_ADMIN_PASSWORD."
    );
  }
  withTransaction((trx) => {
    const existing = trx.prepare(`SELECT id FROM auth_credentials WHERE id = 'admin'`).get();
    if (existing) {
      throw new AuthConflictError("Admin password is already configured.");
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const passwordHash = hashPassword(trimmed);
    trx.prepare(
      `INSERT INTO auth_credentials (id, password_hash, created_at, updated_at) VALUES ('admin', ?, ?, ?)`
    ).run(passwordHash, now, now);
  });
}
function verifyAdminPassword(password) {
  const candidate = String(password ?? "").trim();
  if (!candidate) return false;
  if (hasEnvAdminPassword()) {
    return timingSafeStringEqual(candidate, process.env.APP_ADMIN_PASSWORD.trim());
  }
  const row = db.prepare(`SELECT password_hash FROM auth_credentials WHERE id = 'admin'`).get();
  if (!row) return false;
  return verifyPassword(candidate, row.password_hash);
}
function isHttpsRequest(req) {
  if (req.secure) return true;
  const xfProto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim().toLowerCase();
  return xfProto === "https";
}
function buildCookieHeader(value, req, maxAgeSeconds) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isHttpsRequest(req)) {
    parts.push("Secure", "SameSite=None", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  return parts.join("; ");
}
function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}
function extractSessionToken(req) {
  const authHeader = String(req.headers.authorization ?? "").trim();
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const bearerToken = authHeader.slice(7).trim();
    if (bearerToken) {
      return { token: bearerToken, source: "bearer" };
    }
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) {
    return { token: cookieToken, source: "cookie" };
  }
  return null;
}
function createSession(req, res) {
  const token = crypto3.randomBytes(32).toString("base64url");
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  withTransaction((trx) => {
    trx.prepare(`DELETE FROM auth_sessions WHERE expires_at <= ?`).run(now);
    trx.prepare(`INSERT INTO auth_sessions (token_hash, expires_at, created_at) VALUES (?, ?, ?)`).run(tokenHash, expiresAt, new Date(now).toISOString());
  });
  res.append("Set-Cookie", buildCookieHeader(token, req, Math.floor(SESSION_TTL_MS / 1e3)));
  return { token, expiresAt };
}
function invalidateSession(req, res) {
  const extracted = extractSessionToken(req);
  if (extracted) {
    const tokenHash = hashSessionToken(extracted.token);
    db.prepare(`DELETE FROM auth_sessions WHERE token_hash = ?`).run(tokenHash);
  }
  res.append("Set-Cookie", buildCookieHeader("", req, 0));
}
function authenticateRequest(req) {
  const authHeader = String(req.headers.authorization ?? "").trim();
  const now = Date.now();
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) {
      const row = db.prepare(`SELECT token_hash, expires_at FROM auth_sessions WHERE token_hash = ?`).get(hashSessionToken(token));
      if (row && row.expires_at > now) {
        return { authenticated: true, via: "bearer" };
      }
    }
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) {
    const row = db.prepare(`SELECT token_hash, expires_at FROM auth_sessions WHERE token_hash = ?`).get(hashSessionToken(cookieToken));
    if (row && row.expires_at > now) {
      return { authenticated: true, via: "cookie" };
    }
  }
  return { authenticated: false, via: null };
}
function getExpectedRequestOrigin(req, defaultPort = 3e3) {
  const proto = String(req.headers["x-forwarded-proto"] ?? req.protocol ?? "http").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] ?? req.get("host") ?? `localhost:${defaultPort}`).split(",")[0].trim();
  return `${proto}://${host}`;
}
function requireAuth(req, res, next) {
  const auth = authenticateRequest(req);
  if (!auth.authenticated || !auth.via) {
    res.status(401).json({ error: "Authentication required. Please sign in." });
    return;
  }
  req.authVia = auth.via;
  next();
}
function csrfProtection(req, res, next) {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    next();
    return;
  }
  const authedVia = req.authVia;
  if (authedVia === "bearer") {
    next();
    return;
  }
  const originHeader = String(req.headers.origin ?? "").trim();
  const refererHeader = String(req.headers.referer ?? "").trim();
  let callerOrigin = "";
  if (originHeader && originHeader !== "null") {
    callerOrigin = originHeader;
  } else if (refererHeader) {
    try {
      callerOrigin = new URL(refererHeader).origin;
    } catch {
      callerOrigin = "";
    }
  }
  if (!callerOrigin) {
    res.status(403).json({ error: "Cross-site request blocked: missing Origin header." });
    return;
  }
  try {
    const callerHost = new URL(callerOrigin).host.toLowerCase();
    const expectedHost = new URL(getExpectedRequestOrigin(req)).host.toLowerCase();
    if (callerHost !== expectedHost) {
      res.status(403).json({ error: "Cross-site request blocked: Origin mismatch." });
      return;
    }
    next();
  } catch {
    res.status(403).json({ error: "Cross-site request blocked: malformed Origin." });
  }
}
var rateBuckets = /* @__PURE__ */ new Map();
function createRateLimiter(options) {
  return (req, res, next) => {
    const now = Date.now();
    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    const key = `${options.keyPrefix}:${clientIp}`;
    let bucket = rateBuckets.get(key);
    if (!bucket) {
      bucket = { timestamps: [] };
      rateBuckets.set(key, bucket);
    }
    const cutoff = now - options.windowMs;
    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
    if (bucket.timestamps.length >= options.max) {
      const oldest = bucket.timestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1e3));
      res.set("Retry-After", String(retryAfterSec));
      res.set("X-RateLimit-Limit", String(options.max));
      res.set("X-RateLimit-Remaining", "0");
      res.status(429).json({
        error: `Too many requests. Please retry in ${retryAfterSec} seconds.`
      });
      return;
    }
    bucket.timestamps.push(now);
    res.set("X-RateLimit-Limit", String(options.max));
    res.set("X-RateLimit-Remaining", String(Math.max(0, options.max - bucket.timestamps.length)));
    next();
  };
}

// server/gemini.ts
import { GoogleGenAI, Type } from "@google/genai";

// server/jsonParser.ts
var JsonValidationError = class extends Error {
  constructor(message, rawText = "") {
    super(message);
    this.name = "JsonValidationError";
    this.rawSnippet = rawText.slice(0, 400);
  }
};
function extractJsonCandidate(rawText) {
  const trimmed = String(rawText ?? "").replace(/^\uFEFF/, "").trim();
  if (!trimmed) {
    throw new JsonValidationError("Empty model response where JSON was expected.", rawText);
  }
  const fenceMatch = trimmed.match(/```(?:json|JSON)?\s*([\s\S]*?)\s*```/);
  const source = fenceMatch ? fenceMatch[1].trim() : trimmed;
  let startIdx = -1;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{" || ch === "[") {
      startIdx = i;
      break;
    }
  }
  if (startIdx === -1) {
    throw new JsonValidationError("No JSON object or array found in response.", trimmed);
  }
  const stack = [];
  let inString = null;
  let escaped = false;
  for (let i = startIdx; i < source.length; i++) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inString) {
      if (ch === "\\") {
        escaped = true;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
    } else if (ch === "{") {
      stack.push("}");
    } else if (ch === "[") {
      stack.push("]");
    } else if (ch === "}" || ch === "]") {
      if (stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
        if (stack.length === 0) {
          return source.slice(startIdx, i + 1);
        }
      }
    }
  }
  return source.slice(startIdx);
}
function repairMalformedJson(input) {
  const len = input.length;
  let out = "";
  let i = 0;
  const containers = [];
  let expectObjectKey = false;
  const skipWhitespaceAndComments = () => {
    while (i < len) {
      const ch = input[i];
      if (/\s/.test(ch)) {
        out += ch;
        i++;
      } else if (ch === "/" && input[i + 1] === "/") {
        i += 2;
        while (i < len && input[i] !== "\n") i++;
      } else if (ch === "/" && input[i + 1] === "*") {
        i += 2;
        while (i < len && !(input[i] === "*" && input[i + 1] === "/")) i++;
        i += 2;
      } else {
        break;
      }
    }
  };
  while (i < len) {
    skipWhitespaceAndComments();
    if (i >= len) break;
    const ch = input[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      out += '"';
      while (i < len) {
        const sc = input[i];
        if (sc === "\\") {
          const next = input[i + 1] ?? "";
          if (quote === "'" && next === "'") {
            out += "'";
            i += 2;
            continue;
          }
          if (next === "n" || next === "r" || next === "t" || next === "b" || next === "f" || next === '"' || next === "\\" || next === "/" || next === "u") {
            out += "\\" + next;
            i += 2;
            continue;
          }
          out += "\\\\";
          i++;
          continue;
        }
        if (sc === quote) {
          i++;
          break;
        }
        if (sc === '"' && quote === "'") {
          out += '\\"';
          i++;
          continue;
        }
        if (sc === "\n") {
          out += "\\n";
          i++;
          continue;
        }
        if (sc === "\r") {
          out += "\\r";
          i++;
          continue;
        }
        if (sc === "	") {
          out += "\\t";
          i++;
          continue;
        }
        out += sc;
        i++;
      }
      out += '"';
      if (expectObjectKey) expectObjectKey = false;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < len && /\s/.test(input[j])) j++;
      if (input[j] === "}" || input[j] === "]") {
        i++;
        continue;
      }
      out += ",";
      i++;
      if (containers[containers.length - 1] === "object") {
        expectObjectKey = true;
      }
      continue;
    }
    if (ch === "{") {
      containers.push("object");
      expectObjectKey = true;
      out += "{";
      i++;
      continue;
    }
    if (ch === "}") {
      containers.pop();
      expectObjectKey = false;
      out += "}";
      i++;
      continue;
    }
    if (ch === "[") {
      containers.push("array");
      expectObjectKey = false;
      out += "[";
      i++;
      continue;
    }
    if (ch === "]") {
      containers.pop();
      expectObjectKey = false;
      out += "]";
      i++;
      continue;
    }
    if (ch === ":") {
      expectObjectKey = false;
      out += ":";
      i++;
      continue;
    }
    if (expectObjectKey && /[a-zA-Z_$]/.test(ch)) {
      let key = "";
      while (i < len && /[a-zA-Z0-9_$-]/.test(input[i])) {
        key += input[i];
        i++;
      }
      let k = i;
      while (k < len && /\s/.test(input[k])) k++;
      if (input[k] === ":") {
        out += `"${key}"`;
        expectObjectKey = false;
      } else {
        out += key;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}
function parseAndValidateJson(rawText, validator) {
  let candidate;
  try {
    const direct = JSON.parse(rawText);
    return validator(direct);
  } catch {
    candidate = extractJsonCandidate(rawText);
  }
  let parsed;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    const repaired = repairMalformedJson(candidate);
    try {
      parsed = JSON.parse(repaired);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new JsonValidationError(`Invalid JSON after repair: ${msg}`, candidate);
    }
  }
  return validator(parsed);
}
function asNonEmptyString(val, fallback = "") {
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : fallback;
}
function asStringArray(val) {
  if (!Array.isArray(val)) return [];
  return val.map((item) => typeof item === "string" ? item.trim() : String(item ?? "").trim()).filter(Boolean);
}
function validateTrendingTopicsPayload(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new JsonValidationError("Topics response must be a JSON object with summary and topics.");
  }
  const obj = parsed;
  const summary = asNonEmptyString(obj.summary);
  const rawTopics = Array.isArray(obj.topics) ? obj.topics : [];
  if (!summary || rawTopics.length === 0) {
    throw new JsonValidationError("Research payload missing non-empty summary or topics array.");
  }
  const topics = rawTopics.map((item, idx) => {
    if (!item || typeof item !== "object") {
      throw new JsonValidationError(`Topic item at index ${idx} is not an object.`);
    }
    const t = item;
    const title = asNonEmptyString(t.title);
    const trendSignal = asNonEmptyString(t.trendSignal);
    const recommendedAngle = asNonEmptyString(t.recommendedAngle);
    if (!title || !trendSignal) {
      throw new JsonValidationError(`Topic ${idx + 1} missing required title or trendSignal.`);
    }
    const rawInterest = asNonEmptyString(t.estimatedInterest, "Rising");
    const estimatedInterest = rawInterest === "High" || rawInterest === "Evergreen" ? rawInterest : "Rising";
    return {
      title,
      trendSignal,
      targetAudience: asNonEmptyString(t.targetAudience, "General YouTube audience"),
      recommendedAngle: recommendedAngle || trendSignal,
      whyWorthCreating: asNonEmptyString(t.whyWorthCreating, recommendedAngle || trendSignal),
      searchIntent: asNonEmptyString(t.searchIntent, "Informational"),
      competitionNotes: asNonEmptyString(t.competitionNotes, "Qualitative assessment only"),
      estimatedInterest,
      keywords: asStringArray(t.keywords).slice(0, 8)
    };
  });
  return { summary, topics };
}
function validateVideoIdeasPayload(parsed) {
  const arr = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" && Array.isArray(parsed.ideas) ? parsed.ideas : null;
  if (!arr || arr.length === 0) {
    throw new JsonValidationError("Video ideas payload must be a non-empty array.");
  }
  return arr.map((item, idx) => {
    if (!item || typeof item !== "object") {
      throw new JsonValidationError(`Video idea at index ${idx} must be an object.`);
    }
    const obj = item;
    const title = asNonEmptyString(obj.title);
    const hook = asNonEmptyString(obj.hook);
    const angle = asNonEmptyString(obj.angle);
    if (!title || !hook || !angle) {
      throw new JsonValidationError(`Idea ${idx + 1} missing required title, hook, or angle.`);
    }
    const rawRuntime = Number(obj.estimatedRuntimeSec ?? 60) || 60;
    const runtime = Math.min(21600, Math.max(15, rawRuntime));
    return {
      title,
      hook,
      angle,
      format: asNonEmptyString(obj.format, "educational"),
      rationale: asNonEmptyString(obj.rationale, angle),
      targetKeywords: asStringArray(obj.targetKeywords).slice(0, 8),
      estimatedRuntimeSec: Math.round(runtime)
    };
  });
}
var VALID_GRAPHIC_TYPES = [
  "hero_stat",
  "comparison",
  "timeline",
  "concept_diagram",
  "quote_callout",
  "scene_illustration"
];
var VALID_CAMERA_MOTIONS = ["zoom_in", "zoom_out", "pan_left", "pan_right"];
var VALID_SHOT_TYPES = [
  "wide",
  "medium",
  "close_up",
  "detail",
  "aerial",
  "isometric",
  "diagram"
];
var VALID_TRANSITION_TYPES = [
  "crossfade",
  "dip_black",
  "wipe_left",
  "slide_up",
  "cut"
];
var VALID_OVERLAY_EFFECTS = [
  "none",
  "vignette",
  "grid",
  "film_grain",
  "light_leak"
];
function validateScriptScenesPayload(parsed, options) {
  const arr = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" && Array.isArray(parsed.scenes) ? parsed.scenes : null;
  const minScenes = Math.max(1, options?.minScenes ?? 2);
  if (!arr || arr.length < minScenes) {
    throw new JsonValidationError(
      `Script must contain at least ${minScenes} valid scene(s) (received ${arr ? arr.length : 0}).`
    );
  }
  return arr.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new JsonValidationError(`Scene ${idx + 1} is not a JSON object.`);
    }
    const s = item;
    const sectionLabel = asNonEmptyString(s.sectionLabel);
    const narration = asNonEmptyString(s.narration);
    const onScreenText = asNonEmptyString(s.onScreenText);
    const visualConcept = asNonEmptyString(s.visualConcept);
    if (!sectionLabel) {
      throw new JsonValidationError(`Scene ${idx + 1} is missing sectionLabel.`);
    }
    if (!narration || narration.length < 10) {
      throw new JsonValidationError(`Scene ${idx + 1} has empty or too-short narration.`);
    }
    if (!onScreenText) {
      throw new JsonValidationError(`Scene ${idx + 1} is missing onScreenText.`);
    }
    if (!visualConcept) {
      throw new JsonValidationError(`Scene ${idx + 1} is missing visualConcept.`);
    }
    const rawGraphic = asNonEmptyString(s.graphicType, "concept_diagram");
    const graphicType = VALID_GRAPHIC_TYPES.includes(rawGraphic) ? rawGraphic : "concept_diagram";
    const rawMotion = asNonEmptyString(s.cameraMotion, "zoom_in");
    const cameraMotion = VALID_CAMERA_MOTIONS.includes(rawMotion) ? rawMotion : "zoom_in";
    const rawShot = asNonEmptyString(s.shotType, "medium");
    const shotType = VALID_SHOT_TYPES.includes(rawShot) ? rawShot : "medium";
    const rawTransition = asNonEmptyString(s.transitionType, "crossfade");
    const transitionType = VALID_TRANSITION_TYPES.includes(rawTransition) ? rawTransition : "crossfade";
    const rawOverlay = asNonEmptyString(s.overlayEffect, "vignette");
    const overlayEffect = VALID_OVERLAY_EFFECTS.includes(rawOverlay) ? rawOverlay : "vignette";
    const accentColor = asNonEmptyString(s.accentColor, "#EF4444");
    const words = narration.split(/\s+/).filter(Boolean).length;
    const defaultEstDur = Number(Math.max(3, words / 2.45).toFixed(1));
    const parsedEstDur = Number(s.estimatedDurationSec);
    return {
      sceneIndex: idx,
      sectionLabel,
      narration,
      onScreenText,
      visualConcept,
      graphicType,
      statHighlight: asNonEmptyString(s.statHighlight) || void 0,
      bulletPoints: asStringArray(s.bulletPoints).slice(0, 4),
      cameraMotion,
      accentColor: /^#[0-9a-fA-F]{6}$/.test(accentColor) ? accentColor : "#EF4444",
      svgArtwork: typeof s.svgArtwork === "string" ? s.svgArtwork : void 0,
      narrativePurpose: asNonEmptyString(s.narrativePurpose) || void 0,
      shotType,
      transitionType,
      transitionDurationSec: Number.isFinite(Number(s.transitionDurationSec)) && Number(s.transitionDurationSec) >= 0 ? Math.min(1.5, Number(s.transitionDurationSec)) : 0.4,
      composition: asNonEmptyString(s.composition) || void 0,
      lighting: asNonEmptyString(s.lighting) || void 0,
      colorPalette: asNonEmptyString(s.colorPalette) || void 0,
      environment: asNonEmptyString(s.environment) || void 0,
      subjectDescription: asNonEmptyString(s.subjectDescription) || void 0,
      aspectRatio: asNonEmptyString(s.aspectRatio, "16:9"),
      estimatedDurationSec: Number.isFinite(parsedEstDur) && parsedEstDur > 0 ? parsedEstDur : defaultEstDur,
      lowerThirdText: asNonEmptyString(s.lowerThirdText) || void 0,
      lowerThirdSubtext: asNonEmptyString(s.lowerThirdSubtext) || void 0,
      overlayEffect,
      assetSource: asNonEmptyString(s.assetSource) || void 0,
      assetProvider: asNonEmptyString(s.assetProvider) || void 0,
      licenseAttribution: asNonEmptyString(s.licenseAttribution) || void 0
    };
  });
}
function validateThumbnailSpecsPayload(parsed) {
  const arr = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" && Array.isArray(parsed.thumbnails) ? parsed.thumbnails : null;
  if (!arr || arr.length === 0) {
    throw new JsonValidationError("Thumbnail concepts response must be a non-empty array.");
  }
  return arr.slice(0, 3).map((item, idx) => {
    if (!item || typeof item !== "object") {
      throw new JsonValidationError(`Thumbnail ${idx + 1} is not an object.`);
    }
    const t = item;
    const headline = asNonEmptyString(t.headline);
    const sublabel = asNonEmptyString(t.sublabel);
    if (!headline) {
      throw new JsonValidationError(`Thumbnail ${idx + 1} missing headline.`);
    }
    const rawComp = asNonEmptyString(t.compositionStyle, "bold_split");
    const compositionStyle = rawComp === "stat_spotlight" || rawComp === "editorial_frame" ? rawComp : "bold_split";
    const primary = asNonEmptyString(t.primaryColor, "#EF4444");
    const bg = asNonEmptyString(t.backgroundColor, "#090D16");
    return {
      id: asNonEmptyString(t.id, `thumb_${idx + 1}`),
      headline,
      sublabel: sublabel || "Full Breakdown",
      badgeText: asNonEmptyString(t.badgeText, "EXPLAINED"),
      primaryColor: /^#[0-9a-fA-F]{6}$/.test(primary) ? primary : "#EF4444",
      backgroundColor: /^#[0-9a-fA-F]{6}$/.test(bg) ? bg : "#090D16",
      compositionStyle,
      focalSvg: typeof t.focalSvg === "string" ? t.focalSvg : void 0
    };
  });
}
function validateSeoMetadataPayload(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new JsonValidationError("SEO response must be a JSON object.");
  }
  const s = parsed;
  const title = asNonEmptyString(s.title);
  const description = asNonEmptyString(s.description);
  if (!title || !description) {
    throw new JsonValidationError("SEO metadata missing required title or description.");
  }
  const trimmedTags = [];
  let charSum = 0;
  for (const tag of asStringArray(s.tags)) {
    if (charSum + tag.length + 1 > 480) break;
    trimmedTags.push(tag);
    charSum += tag.length + 1;
  }
  const hashtags = asStringArray(s.hashtags).map((h) => h.startsWith("#") ? h : `#${h.replace(/\s+/g, "")}`).slice(0, 5);
  const rawCat = asNonEmptyString(s.categoryId, "28");
  return {
    title: title.slice(0, 100),
    description,
    tags: trimmedTags,
    hashtags,
    categoryId: /^\d+$/.test(rawCat) ? rawCat : "28",
    defaultLanguage: asNonEmptyString(s.defaultLanguage, "en")
  };
}

// server/gemini.ts
var cachedKey = "";
var sharedAi = null;
var sharedTtsAi = null;
function ensureApiKey() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new Error(
      "GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets."
    );
  }
  if (apiKey !== cachedKey) {
    cachedKey = apiKey;
    sharedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build"
        }
      }
    });
    sharedTtsAi = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build"
        }
      }
    });
  }
  return apiKey;
}
function getAiClient() {
  ensureApiKey();
  return sharedAi;
}
function getTtsClient() {
  ensureApiKey();
  return sharedTtsAi;
}
function formatGeminiError(err) {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes("RESOURCE_EXHAUSTED") || raw.includes("429")) {
    return new Error(
      "Gemini API rate limit or quota exceeded (429). Check your Gemini API plan/billing in Settings > Secrets and try again."
    );
  }
  if (raw.includes("PERMISSION_DENIED") || raw.includes("403") || raw.includes("API_KEY_INVALID")) {
    return new Error(
      "Gemini API key is invalid or lacks permission. Verify GEMINI_API_KEY in Settings > Secrets."
    );
  }
  if (raw.includes("NOT_FOUND") || raw.includes("404")) {
    return new Error(`Gemini model not found or unavailable: ${raw.slice(0, 180)}`);
  }
  return err instanceof Error ? err : new Error(raw);
}
async function withRetry(fn, maxRetries = 2) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isHardQuota = msg.includes("exceeded your current quota") || msg.includes("PERMISSION_DENIED") || msg.includes("API_KEY_INVALID");
      const isTransient = !isHardQuota && (msg.includes("503") || msg.includes("500") || msg.includes("ECONNRESET") || msg.includes("429"));
      if (!isTransient || attempt === maxRetries) {
        throw formatGeminiError(err);
      }
      await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt)));
    }
  }
  throw formatGeminiError(lastError);
}
async function generateJsonWithRecovery(params) {
  const ai = getAiClient();
  const firstResp = await withRetry(
    () => ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: params.prompt,
      config: {
        systemInstruction: params.systemInstruction,
        responseMimeType: "application/json",
        responseSchema: params.responseSchema
      }
    })
  );
  const firstText = firstResp.text ?? "";
  try {
    return parseAndValidateJson(firstText, params.validator);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const correctiveResp = await withRetry(
      () => ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: `Your previous output failed strict JSON/schema validation.
Error: ${reason}

Previous output snippet:
${firstText.slice(0, 1200)}

Original request:
${params.prompt}

Return ONLY valid RFC 8259 JSON matching the required schema. Every property key MUST be double-quoted strings. Do NOT include markdown fences or prose.`,
        config: {
          systemInstruction: params.systemInstruction,
          responseMimeType: "application/json",
          responseSchema: params.responseSchema
        }
      })
    );
    const retryText = correctiveResp.text ?? "";
    try {
      return parseAndValidateJson(retryText, params.validator);
    } catch (retryErr) {
      const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
      if (retryErr instanceof JsonValidationError) {
        throw new Error(`Gemini returned invalid structured JSON after retry: ${retryMsg}`);
      }
      throw new Error(`Failed to validate Gemini response: ${retryMsg}`);
    }
  }
}
async function researchTrendingTopics(niche, region = "US", goal = "high-retention educational growth") {
  const ai = getAiClient();
  const searchResp = await withRetry(
    () => ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: `Research current trending topics, emerging news, recurring viewer questions, and content gaps on YouTube for the "${niche}" niche (Region: ${region}, Goal: ${goal}). Identify 6 concrete, timely topics. For each topic explain:
1. Why audiences are searching for it right now (search intent & trend signal)
2. Who the target audience is
3. Competition context (qualitative only, e.g. crowded vs underserved \u2014 do NOT invent fake search volume numbers, CTR percentages, or fabricated statistics).`,
      config: {
        tools: [{ googleSearch: {} }]
      }
    })
  );
  const groundingText = searchResp.text ?? "";
  const rawChunks = searchResp.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const sources = [];
  const seenUris = /* @__PURE__ */ new Set();
  for (const chunk of rawChunks) {
    const web = chunk.web;
    if (web?.uri && !seenUris.has(web.uri)) {
      seenUris.add(web.uri);
      sources.push({
        title: web.title || web.uri,
        uri: web.uri
      });
    }
  }
  const structured = await generateJsonWithRecovery({
    prompt: `Convert this niche research for "${niche}" into a structured JSON report.
Do NOT invent fake view counts, subscriber numbers, or fabricated statistics. Keep competitionNotes qualitative and honest based only on the research text below.

Research findings:
${groundingText}`,
    systemInstruction: "You are a disciplined YouTube editorial strategist. Always return strict RFC 8259 JSON with double-quoted keys and no fabricated numerical trend claims.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING },
        topics: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              trendSignal: { type: Type.STRING },
              targetAudience: { type: Type.STRING },
              recommendedAngle: { type: Type.STRING },
              whyWorthCreating: { type: Type.STRING },
              searchIntent: { type: Type.STRING },
              competitionNotes: { type: Type.STRING },
              estimatedInterest: { type: Type.STRING },
              keywords: {
                type: Type.ARRAY,
                items: { type: Type.STRING }
              }
            },
            required: [
              "title",
              "trendSignal",
              "targetAudience",
              "recommendedAngle",
              "whyWorthCreating",
              "searchIntent",
              "competitionNotes",
              "estimatedInterest",
              "keywords"
            ]
          }
        }
      },
      required: ["summary", "topics"]
    },
    validator: validateTrendingTopicsPayload
  });
  return {
    summary: structured.summary || groundingText.slice(0, 400),
    topics: structured.topics,
    sources
  };
}
async function generateVideoIdeas(niche, topicContext, count = 4) {
  return generateJsonWithRecovery({
    prompt: `Generate ${count} high-retention YouTube video concepts for the "${niche}" niche based on this topic context: "${topicContext}".
Each concept must have:
- title: truthful, high-curiosity title without misleading clickbait
- hook: first 5-second opening hook
- angle: distinct perspective
- format: one of educational, tutorial, storytelling, documentary, entertainment
- rationale: concise explanation of why this video is worth creating for viewers right now (no fabricated stats)
- targetKeywords: 3-6 search keywords
- estimatedRuntimeSec: natural estimated runtime in seconds appropriate to the topic depth (e.g. 60 for concise explainers, 300-1800+ for deep dives).`,
    systemInstruction: "You are a senior YouTube producer. Output strictly valid RFC 8259 JSON matching the array schema with quoted keys.",
    responseSchema: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          hook: { type: Type.STRING },
          angle: { type: Type.STRING },
          format: { type: Type.STRING },
          rationale: { type: Type.STRING },
          targetKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
          estimatedRuntimeSec: { type: Type.INTEGER }
        },
        required: [
          "title",
          "hook",
          "angle",
          "format",
          "rationale",
          "targetKeywords",
          "estimatedRuntimeSec"
        ]
      }
    },
    validator: validateVideoIdeasPayload
  });
}
var FORMAT_GUIDANCE = {
  educational: "Educational explainer: open with a sharp curiosity hook, break concepts down step-by-step with clear mental models and transitions, end with actionable takeaway.",
  tutorial: "Hands-on tutorial: open with the concrete outcome viewers will achieve, walk through sequential steps with prerequisites and gotchas, wrap with next-step verification.",
  storytelling: "Narrative storytelling: open in media res with stakes/tension, build narrative progression across rising milestones, deliver a memorable resolution.",
  documentary: "Mini-documentary: authoritative investigative pacing, historical or technical context, evidence-led middle acts, reflective conclusion.",
  entertainment: "High-energy entertainment: rapid pattern-interrupt hook, engaging contrasts and surprising payoffs across scenes, punchy outro."
};
function computeDynamicScriptPlan(targetDurationSec, format = "educational") {
  if (!Number.isFinite(targetDurationSec) || targetDurationSec <= 0) {
    const defaultScenes = format === "documentary" ? 8 : 6;
    return {
      mode: "script_driven",
      estimatedScenes: defaultScenes,
      wordsPerSceneHint: "natural depth-appropriate spoken pacing (typically 35-95 words per scene)",
      batches: 1
    };
  }
  const secPerScene = format === "documentary" || format === "storytelling" ? 35 : 24;
  const estimatedScenes = Math.max(2, Math.min(180, Math.round(targetDurationSec / secPerScene)));
  const totalWords = Math.max(40, Math.round(targetDurationSec * 2.45));
  const wordsPerScene = Math.max(18, Math.round(totalWords / estimatedScenes));
  const batches = Math.max(1, Math.ceil(estimatedScenes / 12));
  return {
    mode: "targeted",
    estimatedScenes,
    wordsPerSceneHint: `roughly ${wordsPerScene} words per scene on average (~${totalWords} total spoken words for ~${targetDurationSec}s)`,
    batches
  };
}
async function generateVideoScript(params) {
  const formatKey = (params.format || "educational").toLowerCase();
  const formatGuide = FORMAT_GUIDANCE[formatKey] || FORMAT_GUIDANCE.educational;
  const visualStyle = params.visualStyle || "cinematic_documentary";
  const plan = computeDynamicScriptPlan(params.targetDurationSec, formatKey);
  const sceneResponseSchema = {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        sceneIndex: { type: Type.INTEGER },
        sectionLabel: { type: Type.STRING },
        narrativePurpose: { type: Type.STRING },
        narration: { type: Type.STRING },
        onScreenText: { type: Type.STRING },
        visualConcept: { type: Type.STRING },
        graphicType: { type: Type.STRING },
        shotType: { type: Type.STRING },
        transitionType: { type: Type.STRING },
        composition: { type: Type.STRING },
        lighting: { type: Type.STRING },
        colorPalette: { type: Type.STRING },
        environment: { type: Type.STRING },
        subjectDescription: { type: Type.STRING },
        lowerThirdText: { type: Type.STRING },
        lowerThirdSubtext: { type: Type.STRING },
        statHighlight: { type: Type.STRING },
        bulletPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
        cameraMotion: { type: Type.STRING },
        accentColor: { type: Type.STRING },
        svgArtwork: { type: Type.STRING }
      },
      required: [
        "sceneIndex",
        "sectionLabel",
        "narration",
        "onScreenText",
        "visualConcept",
        "graphicType",
        "shotType",
        "transitionType",
        "statHighlight",
        "bulletPoints",
        "cameraMotion",
        "accentColor"
      ]
    }
  };
  const generateBatch = async (batchIndex, batchTotal, batchScenes, priorSummary) => {
    const durationInstruction = plan.mode === "script_driven" ? "Do NOT force a fixed short runtime \u2014 let the depth of the topic naturally dictate scene length and pacing." : `Target Duration for full video: ~${params.targetDurationSec} seconds (${plan.wordsPerSceneHint}).`;
    return generateJsonWithRecovery({
      prompt: `Write ${batchTotal > 1 ? `chapter batch ${batchIndex + 1} of ${batchTotal} (${batchScenes} scenes in this batch)` : `a complete ${batchScenes}-scene`} YouTube production script.
Title: ${params.title}
Niche: ${params.niche}
Topic: ${params.topic}
Angle: ${params.angle}
Format: ${formatKey} \u2014 ${formatGuide}
Visual Style Direction: ${visualStyle.replace(/_/g, " ")}
${durationInstruction}
Tone: ${params.tone}
${priorSummary ? `Continuity from previous scenes: ${priorSummary}` : ""}

Every scene MUST include cohesive visual direction and ALL required fields:
- sceneIndex (0 to ${batchScenes - 1})
- sectionLabel (chapter/beat label)
- narrativePurpose (why this scene exists in the story arc)
- narration (natural spoken voiceover text only \u2014 NO stage directions, NO brackets)
- onScreenText (concise 3-7 word visual headline)
- visualConcept (specific cinematic description of what the frame shows)
- graphicType (one of: hero_stat, comparison, timeline, concept_diagram, quote_callout, scene_illustration)
- shotType (one of: wide, medium, close_up, detail, aerial, isometric, diagram)
- transitionType (one of: crossfade, dip_black, wipe_left, slide_up, cut)
- composition (e.g. "Rule of thirds left subject with architectural grid depth")
- lighting (e.g. "Warm amber key light with deep slate rim fill")
- colorPalette (e.g. "Obsidian #090D16, Amber #F59E0B, Slate #94A3B8")
- environment (setting/backdrop description)
- subjectDescription (primary focal subject for visual assets)
- lowerThirdText (optional concise key figure/location/term callout, <= 40 chars)
- lowerThirdSubtext (optional context line under lowerThirdText)
- statHighlight (short crisp label like "3x Faster" or "Key Shift")
- bulletPoints (array of 2-3 short phrases under 6 words each)
- cameraMotion (one of: zoom_in, zoom_out, pan_left, pan_right)
- accentColor (consistent palette hex matching the ${visualStyle} style)
- svgArtwork (optional clean geometric SVG elements inside a 660x580 coordinate box using rect, circle, path, line, polygon, text with NO <svg> wrapper tag, NO <script>, NO external URLs).`,
      systemInstruction: "You are a Principal YouTube Scriptwriter & Visual Director. Return ONLY a strict RFC 8259 JSON array of scene objects with double-quoted keys and complete visual continuity metadata.",
      responseSchema: sceneResponseSchema,
      validator: (p) => validateScriptScenesPayload(p, { minScenes: batchScenes <= 2 ? 1 : 2 })
    });
  };
  const allScenes = [];
  let remaining = plan.estimatedScenes;
  let runningSummary = "";
  for (let b = 0; b < plan.batches; b++) {
    const batchCount = b === plan.batches - 1 ? remaining : Math.min(12, remaining);
    remaining -= batchCount;
    const batchResult = await generateBatch(b, plan.batches, batchCount, runningSummary);
    for (const s of batchResult) {
      allScenes.push({
        ...s,
        sceneId: generateStableSceneId(),
        sceneIndex: allScenes.length,
        aspectRatio: "16:9",
        assetSource: "procedural_vector",
        assetProvider: "procedural_vector",
        voiceStatus: "pending"
      });
    }
    runningSummary = batchResult.slice(-2).map((s) => `${s.sectionLabel}: ${s.onScreenText}`).join(" | ");
  }
  return allScenes;
}
async function generateThumbnailConcepts(params) {
  return generateJsonWithRecovery({
    prompt: `Design 3 distinct high-CTR, truthful YouTube thumbnail concepts (1280x720) for:
Title: ${params.title}
Niche: ${params.niche}
Topic: ${params.topic}
Visual Style: ${(params.visualStyle || "cinematic_documentary").replace(/_/g, " ")}

Each thumbnail MUST have strong subject hierarchy, style-matched palette, and have:
- id ("thumb_1", "thumb_2", "thumb_3")
- headline (2-4 bold high-contrast words, e.g. "THE HIDDEN SHIFT")
- sublabel (concise 3-5 word supporting phrase)
- badgeText (1-2 word kicker like "DEEP DIVE" or "EXPLAINED")
- primaryColor (vibrant hex matching channel/style palette)
- backgroundColor (deep contrast dark hex)
- compositionStyle (one of: bold_split, stat_spotlight, editorial_frame)
- focalSvg (detailed geometric SVG elements fitting inside a 456x480 box representing the topic visually, NO <svg> wrapper, NO external URLs).`,
    systemInstruction: "You are a YouTube thumbnail art director. Return ONLY strict RFC 8259 JSON matching the array schema with quoted keys.",
    responseSchema: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          headline: { type: Type.STRING },
          sublabel: { type: Type.STRING },
          badgeText: { type: Type.STRING },
          primaryColor: { type: Type.STRING },
          backgroundColor: { type: Type.STRING },
          compositionStyle: { type: Type.STRING },
          focalSvg: { type: Type.STRING }
        },
        required: [
          "id",
          "headline",
          "sublabel",
          "badgeText",
          "primaryColor",
          "backgroundColor",
          "compositionStyle"
        ]
      }
    },
    validator: validateThumbnailSpecsPayload
  });
}
async function generateSeoMetadata(params) {
  const chapterBlock = params.chapters.map((c) => `${c.timestamp} ${c.label}`).join("\n");
  return generateJsonWithRecovery({
    prompt: `Generate YouTube SEO metadata compliant with YouTube policies (no keyword stuffing, accurate description).
Working Title: ${params.title}
Niche: ${params.niche}
Topic: ${params.topic}
Script Summary: ${params.scriptSummary}
Required Chapters (include verbatim in description):
${chapterBlock}

Constraints:
- title: max 95 characters, high CTR yet truthful
- description: engaging intro paragraph + key takeaways + exact chapters block + 3 relevant hashtags at the bottom
- tags: 10-14 relevant search tags whose combined character length stays strictly under 450 characters
- hashtags: 3 clean hashtags starting with #
- categoryId: valid YouTube numeric category ID (e.g. "28" Science & Technology, "27" Education, "22" People & Blogs, "24" Entertainment, "25" News & Politics)
- defaultLanguage: "en"`,
    systemInstruction: "You are a YouTube SEO specialist. Return ONLY strict RFC 8259 JSON matching the schema with quoted keys.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        description: { type: Type.STRING },
        tags: { type: Type.ARRAY, items: { type: Type.STRING } },
        hashtags: { type: Type.ARRAY, items: { type: Type.STRING } },
        categoryId: { type: Type.STRING },
        defaultLanguage: { type: Type.STRING }
      },
      required: ["title", "description", "tags", "hashtags", "categoryId", "defaultLanguage"]
    },
    validator: validateSeoMetadataPayload
  });
}
async function generateSpeechWav(text, voiceName = "Charon", style = "Clear, engaging YouTube documentary narrator") {
  const cleanText = String(text ?? "").trim();
  if (!cleanText) {
    throw new Error("Cannot synthesize voiceover for empty scene narration.");
  }
  const ttsAi = getTtsClient();
  const allowedVoices = ["Puck", "Charon", "Kore", "Fenrir", "Zephyr"];
  const selectedVoice = allowedVoices.includes(voiceName) ? voiceName : "Charon";
  const response = await withRetry(
    () => ttsAi.models.generateContent({
      model: "gemini-3.8-flash-lite-tts",
      contents: [
        {
          role: "user",
          parts: [
            {
              text: cleanText,
              speechMetadata: {
                style
              }
            }
          ]
        }
      ],
      config: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: selectedVoice }
          }
        }
      }
    })
  );
  const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!base64Audio) {
    throw new Error("Gemini TTS provider did not return audio data.");
  }
  const wavBuffer = Buffer.from(base64Audio, "base64");
  if (wavBuffer.byteLength < 1e3 || wavBuffer.subarray(0, 4).toString("ascii") !== "RIFF") {
    throw new Error("Gemini TTS returned invalid or truncated audio data (expected RIFF WAV).");
  }
  return wavBuffer;
}

// server/media.ts
import { execFile } from "node:child_process";
import crypto4 from "node:crypto";
import fs3 from "node:fs";
import os from "node:os";
import path2 from "node:path";
import { promisify } from "node:util";

// server/svgRenderer.ts
import { Resvg } from "@resvg/resvg-js";
import fs2 from "node:fs";

// server/timeline.ts
var VISUAL_STYLE_PRESETS = {
  cinematic_documentary: {
    id: "cinematic_documentary",
    label: "Cinematic Documentary",
    description: "Deep slate atmosphere, anamorphic contrast, warm key highlights, subtle grain & lower thirds.",
    bgPrimary: "#090D16",
    bgSecondary: "#151B28",
    surface: "#111827",
    accent: "#F59E0B",
    secondaryAccent: "#EF4444",
    text: "#F8FAFC",
    muted: "#94A3B8",
    defaultColorGrade: "cinematic_warm",
    defaultFilmGrain: true,
    letterbox: true
  },
  photorealistic: {
    id: "photorealistic",
    label: "Photorealistic Editorial",
    description: "Clean studio neutral framing, balanced natural contrast, sharp photographic overlays.",
    bgPrimary: "#0B1018",
    bgSecondary: "#161F2E",
    surface: "#131C2B",
    accent: "#3B82F6",
    secondaryAccent: "#10B981",
    text: "#FFFFFF",
    muted: "#CBD5E1",
    defaultColorGrade: "high_contrast",
    defaultFilmGrain: false,
    letterbox: false
  },
  anime_inspired: {
    id: "anime_inspired",
    label: "Anime-Inspired Stylized",
    description: "Vivid atmospheric horizon glow, crisp cel silhouettes, dynamic motion framing & speedlines.",
    bgPrimary: "#0F0B1F",
    bgSecondary: "#1F133D",
    surface: "#181030",
    accent: "#EC4899",
    secondaryAccent: "#38BDF8",
    text: "#F8FAFC",
    muted: "#C4B5FD",
    defaultColorGrade: "high_contrast",
    defaultFilmGrain: false,
    letterbox: true
  },
  educational_motion_graphics: {
    id: "educational_motion_graphics",
    label: "Educational Motion Graphics",
    description: "Structured precision diagrams, blueprint grids, crisp hierarchy & stat callouts.",
    bgPrimary: "#070E1A",
    bgSecondary: "#0F1E36",
    surface: "#112240",
    accent: "#10B981",
    secondaryAccent: "#3B82F6",
    text: "#F8FAFC",
    muted: "#94A3B8",
    defaultColorGrade: "cool_documentary",
    defaultFilmGrain: false,
    letterbox: false
  },
  minimalist_editorial: {
    id: "minimalist_editorial",
    label: "Minimalist Editorial",
    description: "Architectural charcoal & warm ivory balance, restrained hairlines and clean typographic focus.",
    bgPrimary: "#111113",
    bgSecondary: "#1C1C20",
    surface: "#17171B",
    accent: "#E4E4E7",
    secondaryAccent: "#DC2626",
    text: "#FAFAFA",
    muted: "#A1A1AA",
    defaultColorGrade: "none",
    defaultFilmGrain: false,
    letterbox: false
  },
  historical_illustration: {
    id: "historical_illustration",
    label: "Historical Illustration",
    description: "Archival bronze and obsidian palette, etched framing motifs, documentary chronology.",
    bgPrimary: "#14100B",
    bgSecondary: "#241B12",
    surface: "#1D160E",
    accent: "#D97706",
    secondaryAccent: "#B45309",
    text: "#FEF3C7",
    muted: "#D6D3D1",
    defaultColorGrade: "archival_sepia",
    defaultFilmGrain: true,
    letterbox: true
  }
};
function resolveVisualStylePreset(style) {
  if (style && style in VISUAL_STYLE_PRESETS) {
    return VISUAL_STYLE_PRESETS[style];
  }
  return VISUAL_STYLE_PRESETS.cinematic_documentary;
}
var DEFAULT_PRODUCTION_CONFIG = {
  visualStyle: "cinematic_documentary",
  colorGrade: "auto",
  filmGrain: true,
  grainIntensity: 4,
  introCard: false,
  outroCard: false,
  introDurationSec: 2.2,
  outroDurationSec: 2.8,
  captionConfig: {
    position: "auto_avoid_lower_third",
    fontName: "Noto Sans",
    fontSize: 42,
    primaryColor: "#FFFFFF",
    highlightColor: "#F59E0B",
    backgroundOpacity: 0.72,
    highlightKeywords: true
  },
  audioMixConfig: {
    duckingEnabled: true,
    musicVolume: 0.16,
    transitionSfxEnabled: true,
    transitionSfxGain: 0.12,
    sentencePauseMs: 180,
    paragraphPauseMs: 360
  },
  chunkSize: 12
};
function normalizeProductionConfig(raw, visualStyleOverride) {
  const visualStyle = visualStyleOverride && visualStyleOverride in VISUAL_STYLE_PRESETS ? visualStyleOverride : raw?.visualStyle && raw.visualStyle in VISUAL_STYLE_PRESETS ? raw.visualStyle : DEFAULT_PRODUCTION_CONFIG.visualStyle;
  const preset = VISUAL_STYLE_PRESETS[visualStyle];
  return {
    visualStyle,
    colorGrade: raw?.colorGrade || "auto",
    filmGrain: raw?.filmGrain !== void 0 ? Boolean(raw.filmGrain) : preset.defaultFilmGrain,
    grainIntensity: Math.min(12, Math.max(0, Number(raw?.grainIntensity ?? DEFAULT_PRODUCTION_CONFIG.grainIntensity))),
    introCard: raw?.introCard !== void 0 ? Boolean(raw.introCard) : DEFAULT_PRODUCTION_CONFIG.introCard,
    outroCard: raw?.outroCard !== void 0 ? Boolean(raw.outroCard) : DEFAULT_PRODUCTION_CONFIG.outroCard,
    introDurationSec: Math.min(6, Math.max(1.2, Number(raw?.introDurationSec ?? DEFAULT_PRODUCTION_CONFIG.introDurationSec))),
    outroDurationSec: Math.min(8, Math.max(1.5, Number(raw?.outroDurationSec ?? DEFAULT_PRODUCTION_CONFIG.outroDurationSec))),
    captionConfig: {
      position: raw?.captionConfig?.position === "top" || raw?.captionConfig?.position === "bottom_safe" || raw?.captionConfig?.position === "auto_avoid_lower_third" ? raw.captionConfig.position : DEFAULT_PRODUCTION_CONFIG.captionConfig.position,
      fontName: String(raw?.captionConfig?.fontName || DEFAULT_PRODUCTION_CONFIG.captionConfig.fontName).slice(0, 60),
      fontSize: Math.min(68, Math.max(26, Number(raw?.captionConfig?.fontSize ?? DEFAULT_PRODUCTION_CONFIG.captionConfig.fontSize))),
      primaryColor: /^#[0-9a-fA-F]{6}$/.test(raw?.captionConfig?.primaryColor || "") ? raw.captionConfig.primaryColor : DEFAULT_PRODUCTION_CONFIG.captionConfig.primaryColor,
      highlightColor: /^#[0-9a-fA-F]{6}$/.test(raw?.captionConfig?.highlightColor || "") ? raw.captionConfig.highlightColor : preset.accent,
      backgroundOpacity: Math.min(0.95, Math.max(0, Number(raw?.captionConfig?.backgroundOpacity ?? DEFAULT_PRODUCTION_CONFIG.captionConfig.backgroundOpacity))),
      highlightKeywords: raw?.captionConfig?.highlightKeywords !== void 0 ? Boolean(raw.captionConfig.highlightKeywords) : DEFAULT_PRODUCTION_CONFIG.captionConfig.highlightKeywords
    },
    audioMixConfig: {
      duckingEnabled: raw?.audioMixConfig?.duckingEnabled !== void 0 ? Boolean(raw.audioMixConfig.duckingEnabled) : DEFAULT_PRODUCTION_CONFIG.audioMixConfig.duckingEnabled,
      musicVolume: Math.min(0.45, Math.max(0, Number(raw?.audioMixConfig?.musicVolume ?? DEFAULT_PRODUCTION_CONFIG.audioMixConfig.musicVolume))),
      transitionSfxEnabled: raw?.audioMixConfig?.transitionSfxEnabled !== void 0 ? Boolean(raw.audioMixConfig.transitionSfxEnabled) : DEFAULT_PRODUCTION_CONFIG.audioMixConfig.transitionSfxEnabled,
      transitionSfxGain: Math.min(0.35, Math.max(0, Number(raw?.audioMixConfig?.transitionSfxGain ?? DEFAULT_PRODUCTION_CONFIG.audioMixConfig.transitionSfxGain))),
      sentencePauseMs: Math.min(800, Math.max(0, Number(raw?.audioMixConfig?.sentencePauseMs ?? DEFAULT_PRODUCTION_CONFIG.audioMixConfig.sentencePauseMs))),
      paragraphPauseMs: Math.min(1200, Math.max(0, Number(raw?.audioMixConfig?.paragraphPauseMs ?? DEFAULT_PRODUCTION_CONFIG.audioMixConfig.paragraphPauseMs)))
    },
    chunkSize: Math.min(24, Math.max(4, Math.round(Number(raw?.chunkSize ?? DEFAULT_PRODUCTION_CONFIG.chunkSize))))
  };
}
function estimateNarrationDurationSec(narration, wordsPerSec = 2.45) {
  const words = String(narration || "").trim().split(/\s+/).filter(Boolean).length;
  if (words === 0) return 3;
  return Number(Math.max(2.5, words / wordsPerSec).toFixed(3));
}
function splitNarrationIntoCaptionSegments(narration) {
  const clean = String(narration || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const rawSentences = clean.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  const chunks = [];
  for (const sentence of rawSentences) {
    const words = sentence.split(/\s+/).filter(Boolean);
    if (words.length <= 10) {
      chunks.push(sentence);
      continue;
    }
    for (let i = 0; i < words.length; i += 8) {
      chunks.push(words.slice(i, i + 8).join(" "));
    }
  }
  return chunks;
}
function pickHighlightKeyword(phrase, scene) {
  if (!phrase) return void 0;
  const statTokens = String(scene.statHighlight || "").split(/\s+/).map((w) => w.replace(/[^a-zA-Z0-9%$+-]/g, "")).filter((w) => w.length >= 3);
  const words = phrase.split(/\s+/);
  for (const w of words) {
    const clean = w.replace(/[^a-zA-Z0-9%$+-]/g, "");
    if (statTokens.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      return clean;
    }
  }
  const numeric = words.find((w) => /\d/.test(w));
  if (numeric) return numeric;
  const longWord = words.find((w) => w.replace(/[^a-zA-Z]/g, "").length >= 7);
  return longWord;
}
function buildProjectTimeline(params) {
  const { scenes, config, measuredAudioDurationsSec } = params;
  const introDurationSec = config.introCard && scenes.length > 0 ? config.introDurationSec : 0;
  const outroDurationSec = config.outroCard && scenes.length > 0 ? config.outroDurationSec : 0;
  const chunkSize = Math.max(4, config.chunkSize || 12);
  let cursor = introDurationSec;
  let narrationTotal = 0;
  const segments = [];
  const captions = [];
  const chunksMap = /* @__PURE__ */ new Map();
  let captionIndex = 1;
  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    const sceneId = scene.sceneId || `scene_${i}`;
    const measured = measuredAudioDurationsSec?.[sceneId] ?? (typeof scene.durationSec === "number" && scene.durationSec > 0 ? scene.durationSec : 0);
    const audioDurationSec = Number(
      (measured > 0 ? measured : estimateNarrationDurationSec(scene.narration)).toFixed(3)
    );
    const transitionType = i === scenes.length - 1 ? "cut" : scene.transitionType || (i % 4 === 2 ? "dip_black" : "crossfade");
    const transitionDurationSec = transitionType === "cut" ? 0 : Math.min(1, Math.max(0.25, Number(scene.transitionDurationSec ?? 0.4)));
    const startSec = Number(cursor.toFixed(3));
    const endSec = Number((startSec + audioDurationSec).toFixed(3));
    cursor = endSec;
    narrationTotal += audioDurationSec;
    const lowerTitle = String(scene.lowerThirdText || "").trim();
    const lowerSub = String(scene.lowerThirdSubtext || scene.sectionLabel || "").trim();
    const hasLowerThird = Boolean(lowerTitle) && audioDurationSec >= 2.6;
    const lowerThirdWindow = hasLowerThird ? {
      startSec: Number((startSec + 0.35).toFixed(3)),
      endSec: Number(Math.min(endSec - 0.25, startSec + Math.min(4.2, audioDurationSec * 0.72)).toFixed(3)),
      title: lowerTitle.slice(0, 48),
      subtitle: lowerSub.slice(0, 60)
    } : null;
    const chunkIndex = Math.floor(i / chunkSize);
    const existingChunk = chunksMap.get(chunkIndex);
    if (!existingChunk) {
      chunksMap.set(chunkIndex, {
        chunkIndex,
        sceneIds: [sceneId],
        startSec,
        endSec
      });
    } else {
      existingChunk.sceneIds.push(sceneId);
      existingChunk.endSec = endSec;
    }
    segments.push({
      sceneId,
      sceneIndex: i,
      sectionLabel: scene.sectionLabel,
      startSec,
      endSec,
      durationSec: audioDurationSec,
      audioDurationSec,
      transitionType,
      transitionDurationSec,
      cameraMotion: scene.cameraMotion || "zoom_in",
      shotType: scene.shotType || "medium",
      overlayEffect: scene.overlayEffect || (config.filmGrain ? "film_grain" : "vignette"),
      lowerThirdWindow,
      chunkIndex,
      assetSource: scene.assetSource || (scene.isCustomImage ? "user_upload" : "procedural_vector"),
      assetProvider: scene.assetProvider || (scene.isCustomImage ? "user_upload" : "procedural_vector")
    });
    const captionPieces = splitNarrationIntoCaptionSegments(scene.narration);
    if (captionPieces.length > 0) {
      const weights = captionPieces.map((p) => Math.max(4, p.length));
      const totalWeight = weights.reduce((a, b) => a + b, 0);
      let cueCursor = startSec;
      for (let cIdx = 0; cIdx < captionPieces.length; cIdx++) {
        const piece = captionPieces[cIdx];
        const share = weights[cIdx] / totalWeight;
        const cueDur = Math.max(0.45, audioDurationSec * share);
        const cueStart = Number(cueCursor.toFixed(3));
        const cueEnd = cIdx === captionPieces.length - 1 ? endSec : Number(Math.min(endSec, cueStart + cueDur).toFixed(3));
        cueCursor = cueEnd;
        const overlapsLowerThird = lowerThirdWindow !== null && cueStart < lowerThirdWindow.endSec && cueEnd > lowerThirdWindow.startSec;
        let placement = "bottom";
        if (config.captionConfig.position === "top") {
          placement = "top";
        } else if (config.captionConfig.position === "auto_avoid_lower_third" && overlapsLowerThird) {
          placement = "lifted";
        }
        captions.push({
          index: captionIndex++,
          sceneId,
          sceneIndex: i,
          startSec: cueStart,
          endSec: cueEnd,
          text: piece,
          highlightedWord: config.captionConfig.highlightKeywords ? pickHighlightKeyword(piece, scene) : void 0,
          placement
        });
      }
    }
  }
  const totalDurationSec = Number((cursor + outroDurationSec).toFixed(3));
  const chunks = Array.from(chunksMap.values()).sort((a, b) => a.chunkIndex - b.chunkIndex);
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
    captions
  };
}
function formatAssTime(sec) {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor(s % 3600 / 60);
  const rem = s % 60;
  const whole = Math.floor(rem);
  const cs = Math.min(99, Math.round((rem - whole) * 100));
  return `${h}:${String(m).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}
function formatSrtTime(sec) {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor(s % 3600 / 60);
  const rem = s % 60;
  const whole = Math.floor(rem);
  const ms = Math.min(999, Math.round((rem - whole) * 1e3));
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(whole).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}
function formatVttTime(sec) {
  return formatSrtTime(sec).replace(",", ".");
}
function hexToAssColor(hex, alpha = 1) {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : "FFFFFF";
  const r = clean.slice(0, 2).toUpperCase();
  const g = clean.slice(2, 4).toUpperCase();
  const b = clean.slice(4, 6).toUpperCase();
  const aByte = Math.round((1 - Math.min(1, Math.max(0, alpha))) * 255).toString(16).padStart(2, "0").toUpperCase();
  return `&H${aByte}${b}${g}${r}`;
}
function escapeAssText(text) {
  return text.replace(/\\/g, "\\\\").replace(/\{/g, "(").replace(/\}/g, ")");
}
function buildAssSubtitlesFromTimeline(timeline, captionConfig = DEFAULT_PRODUCTION_CONFIG.captionConfig) {
  const primaryAss = hexToAssColor(captionConfig.primaryColor, 1);
  const highlightAss = hexToAssColor(captionConfig.highlightColor, 1);
  const backAss = hexToAssColor("#090D16", captionConfig.backgroundOpacity);
  const fontName = captionConfig.fontName || "Noto Sans";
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
  const lines = [header];
  for (const cue of timeline.captions) {
    if (cue.endSec <= cue.startSec) continue;
    const styleName = cue.placement === "top" ? "TopSafe" : cue.placement === "lifted" ? "Lifted" : "Default";
    let formatted = escapeAssText(cue.text);
    if (cue.highlightedWord) {
      const target = escapeAssText(cue.highlightedWord);
      const escapedRegex = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      formatted = formatted.replace(
        new RegExp(`\\b(${escapedRegex})\\b`, "i"),
        `{\\c${highlightAss}\\b1}$1{\\c${primaryAss}}`
      );
    }
    lines.push(
      `Dialogue: 0,${formatAssTime(cue.startSec)},${formatAssTime(cue.endSec)},${styleName},,0,0,0,,${formatted}`
    );
  }
  return lines.join("\n") + "\n";
}
function buildSrtSubtitlesFromTimeline(timeline) {
  const blocks = [];
  let seq = 1;
  for (const cue of timeline.captions) {
    if (cue.endSec <= cue.startSec) continue;
    blocks.push(
      `${seq++}
${formatSrtTime(cue.startSec)} --> ${formatSrtTime(cue.endSec)}
${cue.text}`
    );
  }
  return blocks.join("\n\n") + (blocks.length ? "\n" : "");
}
function buildVttSubtitlesFromTimeline(timeline) {
  const blocks = ["WEBVTT", ""];
  for (const cue of timeline.captions) {
    if (cue.endSec <= cue.startSec) continue;
    blocks.push(
      `${cue.index}
${formatVttTime(cue.startSec)} --> ${formatVttTime(cue.endSec)}
${cue.text}
`
    );
  }
  return blocks.join("\n");
}

// server/svgRenderer.ts
function escapeXml(text) {
  return String(text ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function sanitizeSvgFragment(fragment) {
  if (!fragment) return "";
  return fragment.replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "").replace(/<foreignObject[\s\S]*?>[\s\S]*?<\/foreignObject>/gi, "").replace(/on\w+\s*=\s*["'][^"']*["']/gi, "").replace(/javascript:/gi, "").replace(/<\/?svg[^>]*>/gi, "").trim();
}
function wrapLines(text, maxCharsPerLine, maxLines) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxCharsPerLine) {
      current += " " + word;
    } else {
      lines.push(current);
      current = word;
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}
function buildStyleMotifLayer(styleId, accent, secondary) {
  switch (styleId) {
    case "anime_inspired":
      return `
        <polygon points="1100,0 1920,0 1920,620 1320,260" fill="${accent}" fill-opacity="0.08" />
        <polygon points="0,780 900,1080 0,1080" fill="${secondary}" fill-opacity="0.09" />
        <line x1="1260" y1="60" x2="1880" y2="240" stroke="${secondary}" stroke-opacity="0.22" stroke-width="2" />
        <line x1="1320" y1="100" x2="1900" y2="270" stroke="${accent}" stroke-opacity="0.18" stroke-width="1.5" />
      `;
    case "historical_illustration":
      return `
        <rect x="44" y="44" width="1832" height="992" fill="none" stroke="${accent}" stroke-opacity="0.26" stroke-width="2" />
        <rect x="56" y="56" width="1808" height="968" fill="none" stroke="${accent}" stroke-opacity="0.12" stroke-width="1" stroke-dasharray="10 8" />
        <line x1="100" y1="900" x2="1820" y2="900" stroke="${accent}" stroke-opacity="0.22" stroke-width="1.5" />
      `;
    case "minimalist_editorial":
      return `
        <line x1="980" y1="128" x2="980" y2="940" stroke="#FFFFFF" stroke-opacity="0.10" stroke-width="1.5" />
        <rect x="100" y="920" width="140" height="3" fill="${secondary}" />
      `;
    case "educational_motion_graphics":
      return `
        <pattern id="blueprintGrid" width="60" height="60" patternUnits="userSpaceOnUse">
          <path d="M 60 0 L 0 0 0 60" fill="none" stroke="${secondary}" stroke-opacity="0.09" stroke-width="1" />
        </pattern>
        <rect width="1920" height="1080" fill="url(#blueprintGrid)" />
      `;
    case "photorealistic":
      return `
        <rect x="64" y="64" width="1792" height="952" rx="12" fill="none" stroke="#FFFFFF" stroke-opacity="0.07" stroke-width="1.5" />
        <path d="M64 140 L64 64 L140 64 M1780 64 L1856 64 L1856 140 M64 940 L64 1016 L140 1016 M1780 1016 L1856 1016 L1856 940" fill="none" stroke="${accent}" stroke-opacity="0.45" stroke-width="3" />
      `;
    case "cinematic_documentary":
    default:
      return `
        <rect x="0" y="0" width="1920" height="64" fill="#000000" fill-opacity="0.55" />
        <rect x="0" y="1016" width="1920" height="64" fill="#000000" fill-opacity="0.55" />
        <ellipse cx="1480" cy="480" rx="520" ry="340" fill="${accent}" fill-opacity="0.08" />
      `;
  }
}
function buildGraphicTypeArt(scene, surface, accent, secondary, text, muted) {
  const type = scene.graphicType || "scene_illustration";
  const bullets = (scene.bulletPoints || []).slice(0, 3);
  const idx = scene.sceneIndex;
  if (type === "comparison") {
    return `
      <g transform="translate(1140, 210)">
        <rect x="0" y="0" width="680" height="580" rx="20" fill="${surface}" fill-opacity="0.92" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2" />
        <rect x="34" y="42" width="286" height="400" rx="14" fill="#0B1220" stroke="#FFFFFF" stroke-opacity="0.10" stroke-width="1.5" />
        <rect x="360" y="42" width="286" height="400" rx="14" fill="${accent}" fill-opacity="0.12" stroke="${accent}" stroke-opacity="0.65" stroke-width="2" />
        <text x="58" y="92" font-family="JetBrains Mono, monospace" font-size="20" font-weight="700" fill="${muted}">BASELINE</text>
        <text x="384" y="92" font-family="JetBrains Mono, monospace" font-size="20" font-weight="700" fill="${accent}">UPGRADED</text>
        <rect x="58" y="138" width="210" height="22" rx="6" fill="#334155" />
        <rect x="58" y="184" width="160" height="22" rx="6" fill="#334155" />
        <rect x="58" y="230" width="190" height="22" rx="6" fill="#334155" />
        <rect x="384" y="138" width="236" height="22" rx="6" fill="${accent}" />
        <rect x="384" y="184" width="210" height="22" rx="6" fill="${secondary}" />
        <rect x="384" y="230" width="224" height="22" rx="6" fill="${accent}" fill-opacity="0.8" />
        <text x="34" y="518" font-family="JetBrains Mono, monospace" font-size="20" fill="${muted}">
          COMPARISON FRAME \xB7 ${(scene.shotType || "medium").toUpperCase()}
        </text>
      </g>
    `;
  }
  if (type === "timeline") {
    const nodes = [0, 1, 2, 3];
    return `
      <g transform="translate(1140, 210)">
        <rect x="0" y="0" width="680" height="580" rx="20" fill="${surface}" fill-opacity="0.92" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2" />
        <line x1="90" y1="270" x2="590" y2="270" stroke="${muted}" stroke-opacity="0.35" stroke-width="4" />
        <line x1="90" y1="270" x2="${210 + idx % 3 * 140}" y2="270" stroke="${accent}" stroke-width="5" />
        ${nodes.map((n) => {
      const cx = 110 + n * 150;
      const active = n <= idx % 4;
      const label = bullets[n] || `Phase 0${n + 1}`;
      return `
              <circle cx="${cx}" cy="270" r="22" fill="${active ? accent : "#1E293B"}" stroke="#FFFFFF" stroke-opacity="0.45" stroke-width="2.5" />
              <text x="${cx}" y="277" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="16" font-weight="700" fill="${text}">0${n + 1}</text>
              <text x="${cx}" y="${n % 2 === 0 ? 210 : 340}" text-anchor="middle" font-family="Noto Sans, sans-serif" font-size="18" font-weight="600" fill="${active ? text : muted}">${escapeXml(label.slice(0, 16))}</text>
            `;
    }).join("")}
        <text x="48" y="516" font-family="JetBrains Mono, monospace" font-size="20" fill="${muted}">
          CHRONOLOGY \xB7 STEP 0${idx + 1}
        </text>
      </g>
    `;
  }
  if (type === "hero_stat") {
    const stat = (scene.statHighlight || "KEY SIGNAL").slice(0, 18);
    return `
      <g transform="translate(1140, 210)">
        <rect x="0" y="0" width="680" height="580" rx="20" fill="${surface}" fill-opacity="0.92" stroke="${accent}" stroke-opacity="0.4" stroke-width="2" />
        <rect x="44" y="50" width="592" height="230" rx="16" fill="${accent}" fill-opacity="0.14" stroke="${accent}" stroke-opacity="0.5" stroke-width="1.5" />
        <text x="340" y="180" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="56" font-weight="800" fill="${text}">
          ${escapeXml(stat)}
        </text>
        <rect x="56" y="328" width="110" height="160" rx="10" fill="#1E293B" />
        <rect x="196" y="294" width="110" height="194" rx="10" fill="${secondary}" fill-opacity="0.6" />
        <rect x="336" y="254" width="110" height="234" rx="10" fill="${accent}" fill-opacity="0.82" />
        <rect x="476" y="214" width="110" height="274" rx="10" fill="${accent}" />
      </g>
    `;
  }
  if (type === "concept_diagram") {
    return `
      <g transform="translate(1140, 210)">
        <rect x="0" y="0" width="680" height="580" rx="20" fill="${surface}" fill-opacity="0.92" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2" />
        <line x1="340" y1="150" x2="170" y2="380" stroke="${accent}" stroke-opacity="0.65" stroke-width="3" />
        <line x1="340" y1="150" x2="510" y2="380" stroke="${secondary}" stroke-opacity="0.65" stroke-width="3" />
        <line x1="170" y1="380" x2="510" y2="380" stroke="#FFFFFF" stroke-opacity="0.25" stroke-width="2" stroke-dasharray="8 8" />
        <rect x="210" y="88" width="260" height="92" rx="14" fill="${accent}" fill-opacity="0.2" stroke="${accent}" stroke-width="2.5" />
        <text x="340" y="142" text-anchor="middle" font-family="Noto Sans, sans-serif" font-size="22" font-weight="700" fill="${text}">
          ${escapeXml((scene.sectionLabel || "CORE SYSTEM").slice(0, 18))}
        </text>
        <rect x="58" y="340" width="224" height="84" rx="12" fill="#0F172A" stroke="#FFFFFF" stroke-opacity="0.2" stroke-width="1.5" />
        <text x="170" y="390" text-anchor="middle" font-family="Noto Sans, sans-serif" font-size="19" font-weight="600" fill="${text}">
          ${escapeXml((bullets[0] || "Input Signal").slice(0, 18))}
        </text>
        <rect x="398" y="340" width="224" height="84" rx="12" fill="#0F172A" stroke="${secondary}" stroke-opacity="0.55" stroke-width="1.5" />
        <text x="510" y="390" text-anchor="middle" font-family="Noto Sans, sans-serif" font-size="19" font-weight="600" fill="${text}">
          ${escapeXml((bullets[1] || "Outcome").slice(0, 18))}
        </text>
        <text x="48" y="518" font-family="JetBrains Mono, monospace" font-size="20" fill="${muted}">
          SYSTEM ARCHITECTURE \xB7 SCENE ${String(idx + 1).padStart(2, "0")}
        </text>
      </g>
    `;
  }
  return `
    <g transform="translate(1140, 210)">
      <rect x="0" y="0" width="680" height="580" rx="20" fill="${surface}" fill-opacity="0.92" stroke="${accent}" stroke-opacity="0.35" stroke-width="2" />
      <path d="M0 410 Q 170 330 340 390 T 680 350 L 680 580 L 0 580 Z" fill="${accent}" fill-opacity="0.14" />
      <path d="M0 460 Q 210 400 420 445 T 680 420 L 680 580 L 0 580 Z" fill="${secondary}" fill-opacity="0.16" />
      <circle cx="480" cy="175" r="78" fill="${accent}" fill-opacity="0.22" stroke="${accent}" stroke-width="2.5" />
      <rect x="52" y="64" width="280" height="12" rx="6" fill="${accent}" />
      <text x="52" y="132" font-family="Noto Sans, sans-serif" font-size="26" font-weight="700" fill="${text}">
        ${escapeXml((scene.shotType || "CINEMATIC").toUpperCase())} FRAMING
      </text>
      <text x="52" y="170" font-family="Noto Sans, sans-serif" font-size="19" fill="${muted}">
        ${escapeXml((scene.lighting || "Studio Key Lighting").slice(0, 38))}
      </text>
      <text x="52" y="520" font-family="JetBrains Mono, monospace" font-size="20" fill="${muted}">
        ${escapeXml(type.replace(/_/g, " ").toUpperCase())} \xB7 SCENE ${String(idx + 1).padStart(2, "0")}
      </text>
    </g>
  `;
}
function buildSceneSvg(scene, videoTitle, totalScenes) {
  const preset = resolveVisualStylePreset(scene.visualStyle);
  const accent = /^#[0-9a-fA-F]{6}$/.test(scene.accentColor || "") ? scene.accentColor : preset.accent;
  const secondary = preset.secondaryAccent;
  const titleLines = wrapLines(scene.onScreenText || scene.sectionLabel, 26, 3);
  const conceptLines = wrapLines(scene.visualConcept || "", 50, 2);
  const bullets = (scene.bulletPoints || []).slice(0, 3);
  const safeArt = sanitizeSvgFragment(scene.svgArtwork);
  const progressWidth = Math.round((scene.sceneIndex + 1) / Math.max(1, totalScenes) * 1760);
  const focalStage = safeArt ? `<g transform="translate(1140, 210)">
        <rect x="0" y="0" width="680" height="580" rx="22" fill="${preset.surface}" fill-opacity="0.9" stroke="${accent}" stroke-opacity="0.25" stroke-width="2" />
        ${safeArt}
      </g>` : buildGraphicTypeArt(scene, preset.surface, accent, secondary, preset.text, preset.muted);
  const bulletsSvg = bullets.map((b, idx) => {
    const y = 620 + idx * 62;
    return `
        <g transform="translate(100, ${y})">
          <rect x="0" y="-26" width="12" height="12" rx="2" fill="${accent}" />
          <text x="30" y="-12" font-family="Noto Sans, sans-serif" font-size="28" font-weight="600" fill="${preset.text}">
            ${escapeXml(b.slice(0, 56))}
          </text>
        </g>
      `;
  }).join("\n");
  const statBadge = scene.statHighlight ? `
      <g transform="translate(100, 488)">
        <rect x="0" y="0" width="440" height="68" rx="10" fill="${accent}" fill-opacity="0.16" stroke="${accent}" stroke-width="2" />
        <text x="24" y="44" font-family="JetBrains Mono, monospace" font-size="28" font-weight="700" fill="${preset.text}">
          ${escapeXml(scene.statHighlight.slice(0, 28))}
        </text>
      </g>
    ` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${preset.bgPrimary}" />
      <stop offset="100%" stop-color="${preset.bgSecondary}" />
    </linearGradient>
    <radialGradient id="glow" cx="76%" cy="38%" r="55%">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.20" />
      <stop offset="100%" stop-color="${accent}" stop-opacity="0" />
    </radialGradient>
  </defs>

  <rect width="1920" height="1080" fill="url(#bgGrad)" />
  <rect width="1920" height="1080" fill="url(#glow)" />
  ${buildStyleMotifLayer(preset.id, accent, secondary)}

  <!-- Top editorial bar -->
  <text x="100" y="102" font-family="JetBrains Mono, monospace" font-size="21" font-weight="700" fill="${accent}" letter-spacing="2">
    ${String(scene.sceneIndex + 1).padStart(2, "0")} / ${escapeXml(scene.sectionLabel.toUpperCase().slice(0, 34))}
  </text>
  <text x="1820" y="102" text-anchor="end" font-family="Noto Sans, sans-serif" font-size="21" font-weight="500" fill="${preset.muted}">
    ${escapeXml(videoTitle.slice(0, 56))}
  </text>
  <line x1="100" y1="132" x2="1820" y2="132" stroke="#FFFFFF" stroke-opacity="0.12" stroke-width="1.5" />

  <!-- Main Headline -->
  ${titleLines.map(
    (line, i) => `
    <text x="100" y="${246 + i * 74}" font-family="Noto Sans, sans-serif" font-size="60" font-weight="800" fill="${preset.text}">
      ${escapeXml(line)}
    </text>`
  ).join("")}

  <!-- Visual Direction -->
  ${conceptLines.map(
    (line, i) => `
    <text x="100" y="${412 + titleLines.length * 36 + i * 36}" font-family="Noto Sans, sans-serif" font-size="24" font-weight="400" fill="${preset.muted}">
      ${escapeXml(line)}
    </text>`
  ).join("")}

  ${statBadge}
  ${bulletsSvg}
  ${focalStage}

  <!-- Bottom chapter rail -->
  <rect x="80" y="994" width="1760" height="6" rx="3" fill="#FFFFFF" fill-opacity="0.12" />
  <rect x="80" y="994" width="${progressWidth}" height="6" rx="3" fill="${accent}" />
</svg>`;
}
function buildLowerThirdOverlaySvg(params) {
  const preset = resolveVisualStylePreset(params.visualStyle);
  const title = escapeXml(params.title.slice(0, 44));
  const subtitle = escapeXml(params.subtitle.slice(0, 58));
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <g transform="translate(88, 868)">
    <rect x="0" y="0" width="760" height="104" rx="10" fill="${preset.bgPrimary}" fill-opacity="0.88" stroke="#FFFFFF" stroke-opacity="0.18" stroke-width="1.5" />
    <rect x="0" y="0" width="8" height="104" rx="4" fill="${preset.accent}" />
    <text x="32" y="45" font-family="Noto Sans, sans-serif" font-size="28" font-weight="800" fill="${preset.text}">
      ${title}
    </text>
    <text x="32" y="80" font-family="JetBrains Mono, monospace" font-size="18" font-weight="500" fill="${preset.muted}">
      ${subtitle}
    </text>
  </g>
</svg>`;
}
function buildIntroOutroCardSvg(params) {
  const preset = resolveVisualStylePreset(params.visualStyle);
  const kicker = params.mode === "intro" ? (params.channelTitle || "STUDIO PRODUCTION").toUpperCase() : "UP NEXT & KEY TAKEAWAY";
  const lines = wrapLines(params.title, 26, 2);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <defs>
    <linearGradient id="cardBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${preset.bgPrimary}" />
      <stop offset="100%" stop-color="${preset.bgSecondary}" />
    </linearGradient>
    <radialGradient id="cardGlow" cx="50%" cy="48%" r="50%">
      <stop offset="0%" stop-color="${preset.accent}" stop-opacity="0.24" />
      <stop offset="100%" stop-color="${preset.accent}" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="1920" height="1080" fill="url(#cardBg)" />
  <rect width="1920" height="1080" fill="url(#cardGlow)" />
  ${buildStyleMotifLayer(preset.id, preset.accent, preset.secondaryAccent)}
  <text x="960" y="370" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="24" font-weight="700" fill="${preset.accent}" letter-spacing="4">
    ${escapeXml(kicker.slice(0, 48))}
  </text>
  ${lines.map(
    (line, idx) => `
    <text x="960" y="${475 + idx * 88}" text-anchor="middle" font-family="Noto Sans, sans-serif" font-size="72" font-weight="900" fill="${preset.text}">
      ${escapeXml(line)}
    </text>`
  ).join("")}
  <rect x="860" y="${490 + lines.length * 80}" width="200" height="5" rx="2.5" fill="${preset.accent}" />
  <text x="960" y="${555 + lines.length * 80}" text-anchor="middle" font-family="Noto Sans, sans-serif" font-size="28" fill="${preset.muted}">
    ${escapeXml(params.subtitle.slice(0, 82))}
  </text>
</svg>`;
}
function buildThumbnailSvg(spec) {
  const preset = resolveVisualStylePreset(spec.visualStyle);
  const bg = /^#[0-9a-fA-F]{6}$/.test(spec.backgroundColor) ? spec.backgroundColor : preset.bgPrimary;
  const accent = /^#[0-9a-fA-F]{6}$/.test(spec.primaryColor) ? spec.primaryColor : preset.accent;
  const headlineLines = wrapLines(spec.headline.toUpperCase(), 14, 3);
  const safeFocal = sanitizeSvgFragment(spec.focalSvg);
  const style = spec.compositionStyle || "bold_split";
  const defaultFocal = `
    <circle cx="228" cy="230" r="148" fill="${accent}" fill-opacity="0.18" stroke="${accent}" stroke-width="5" />
    <circle cx="228" cy="230" r="92" fill="none" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="3" stroke-dasharray="10 8" />
    <path d="M196 172 L296 230 L196 288 Z" fill="#FFFFFF" />
  `;
  if (style === "stat_spotlight") {
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
  <defs>
    <linearGradient id="thumbBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${bg}" />
      <stop offset="100%" stop-color="#05070C" />
    </linearGradient>
    <radialGradient id="thumbGlow" cx="50%" cy="35%" r="60%">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.42" />
      <stop offset="100%" stop-color="${accent}" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#thumbBg)" />
  <rect width="1280" height="720" fill="url(#thumbGlow)" />
  <rect x="28" y="28" width="1224" height="664" rx="18" fill="none" stroke="${accent}" stroke-opacity="0.65" stroke-width="4" />
  <rect x="64" y="56" width="1152" height="62" rx="8" fill="${accent}" />
  <text x="92" y="96" font-family="JetBrains Mono, monospace" font-size="26" font-weight="800" fill="#FFFFFF">
    ${escapeXml(spec.badgeText.toUpperCase().slice(0, 26))}${spec.channelTitle ? ` \xB7 ${escapeXml(spec.channelTitle.toUpperCase().slice(0, 22))}` : ""}
  </text>
  ${headlineLines.map(
      (line, i) => `
    <text x="64" y="${248 + i * 114}" font-family="Noto Sans, sans-serif" font-size="96" font-weight="900" fill="#FFFFFF" letter-spacing="-1">
      ${escapeXml(line)}
    </text>`
    ).join("")}
  <text x="64" y="644" font-family="Noto Sans, sans-serif" font-size="34" font-weight="700" fill="#E2E8F0">
    ${escapeXml(spec.sublabel.slice(0, 44))}
  </text>
  <g transform="translate(770, 148)">
    <rect x="0" y="0" width="446" height="476" rx="22" fill="#0B1120" fill-opacity="0.88" stroke="${accent}" stroke-opacity="0.6" stroke-width="3" />
    ${safeFocal || defaultFocal}
  </g>
</svg>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
  <defs>
    <linearGradient id="thumbBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${bg}" />
      <stop offset="100%" stop-color="#05070C" />
    </linearGradient>
    <radialGradient id="thumbGlow" cx="76%" cy="50%" r="55%">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.45" />
      <stop offset="100%" stop-color="${accent}" stop-opacity="0" />
    </radialGradient>
  </defs>

  <rect width="1280" height="720" fill="url(#thumbBg)" />
  <rect width="1280" height="720" fill="url(#thumbGlow)" />
  <polygon points="720,0 1280,0 1280,720 640,720" fill="#000000" fill-opacity="0.35" />
  <rect x="20" y="20" width="1240" height="680" rx="20" fill="none" stroke="${accent}" stroke-opacity="0.48" stroke-width="4" />

  <rect x="64" y="64" width="${Math.min(480, Math.max(190, spec.badgeText.length * 20 + 56))}" height="56" rx="8" fill="${accent}" />
  <text x="92" y="102" font-family="JetBrains Mono, monospace" font-size="26" font-weight="800" fill="#FFFFFF">
    ${escapeXml(spec.badgeText.toUpperCase().slice(0, 22))}
  </text>

  ${headlineLines.map(
    (line, i) => `
    <text x="64" y="${238 + i * 116}" font-family="Noto Sans, sans-serif" font-size="94" font-weight="900" fill="#FFFFFF" letter-spacing="-1">
      ${escapeXml(line)}
    </text>`
  ).join("")}

  <text x="64" y="636" font-family="Noto Sans, sans-serif" font-size="34" font-weight="700" fill="#E2E8F0">
    ${escapeXml(spec.sublabel.slice(0, 42))}
  </text>

  <g transform="translate(760, 120)">
    <rect x="0" y="0" width="456" height="480" rx="24" fill="#111827" fill-opacity="0.88" stroke="#FFFFFF" stroke-opacity="0.2" stroke-width="3" />
    ${safeFocal || defaultFocal}
  </g>
</svg>`;
}
function renderSvgFileToPng(svgContent, outputPath, width) {
  const resvg = new Resvg(svgContent, {
    fitTo: {
      mode: "width",
      value: width
    },
    font: {
      loadSystemFonts: true,
      defaultFontFamily: "Noto Sans"
    }
  });
  const rendered = resvg.render();
  const pngBuffer = rendered.asPng();
  fs2.writeFileSync(outputPath, pngBuffer);
}

// server/media.ts
var execFileAsync = promisify(execFile);
function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto4.createHash("sha256");
    const stream = fs3.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", (err) => {
      stream.destroy();
      reject(err);
    });
  });
}
function computeNarrationHash(narration, voiceName, voiceStyle) {
  return crypto4.createHash("sha256").update(`${voiceName}
${voiceStyle}
${String(narration ?? "").trim()}`, "utf8").digest("hex").slice(0, 16);
}
function resolveSceneAssetFilename(scene, ext) {
  const safeId = typeof scene.sceneId === "string" && /^[a-zA-Z0-9_-]{3,80}$/.test(scene.sceneId) ? scene.sceneId : String(scene.sceneIndex ?? 0);
  return `scene_${safeId}.${ext}`;
}
function resolveSceneAssetFile(projectId, scene, ext) {
  const stableName = resolveSceneAssetFilename(scene, ext);
  const stablePath = resolveSafeProjectFile(projectId, stableName);
  if (!fs3.existsSync(stablePath) && typeof scene.sceneIndex === "number") {
    const legacyName = `scene_${scene.sceneIndex}.${ext}`;
    const legacyPath = resolveSafeProjectFile(projectId, legacyName);
    if (fs3.existsSync(legacyPath)) {
      fs3.copyFileSync(legacyPath, stablePath);
    }
  }
  return { filename: stableName, filePath: stablePath };
}
async function probeMedia(filePath) {
  if (!fs3.existsSync(filePath)) {
    throw new Error(`Media file not found: ${path2.basename(filePath)}`);
  }
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "quiet",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    filePath
  ]);
  const parsed = JSON.parse(stdout);
  const videoStream = parsed.streams?.find((s) => s.codec_type === "video");
  const audioStream = parsed.streams?.find((s) => s.codec_type === "audio");
  let fps = 0;
  if (videoStream?.r_frame_rate) {
    const [num, den] = videoStream.r_frame_rate.split("/").map(Number);
    if (num && den) fps = Math.round(num / den * 100) / 100;
  }
  return {
    durationSec: Number(parsed.format?.duration ?? 0),
    sizeBytes: Number(parsed.format?.size ?? fs3.statSync(filePath).size),
    bitrateBps: Number(parsed.format?.bit_rate ?? 0),
    videoCodec: videoStream?.codec_name ?? "",
    width: Number(videoStream?.width ?? 0),
    height: Number(videoStream?.height ?? 0),
    fps,
    pixelFormat: videoStream?.pix_fmt ?? "",
    audioCodec: audioStream?.codec_name ?? "",
    sampleRate: Number(audioStream?.sample_rate ?? 0),
    channels: Number(audioStream?.channels ?? 0),
    videoDurationSec: videoStream?.duration ? Number(videoStream.duration) : void 0,
    audioDurationSec: audioStream?.duration ? Number(audioStream.duration) : void 0
  };
}
async function measureIntegratedLoudness(filePath) {
  try {
    const { stderr } = await execFileAsync(
      "ffmpeg",
      ["-nostats", "-i", filePath, "-filter_complex", "ebur128", "-f", "null", "-"],
      { maxBuffer: 16 * 1024 * 1024 }
    );
    const matches = [
      ...stderr.matchAll(/Integrated loudness:\s*\n?\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)
    ];
    if (matches.length > 0) {
      return Number(matches[matches.length - 1][1]);
    }
    return null;
  } catch {
    return null;
  }
}
async function measureAudioVolumeStats(filePath) {
  try {
    const { stderr } = await execFileAsync(
      "ffmpeg",
      ["-nostats", "-i", filePath, "-af", "volumedetect", "-f", "null", "-"],
      { maxBuffer: 16 * 1024 * 1024 }
    );
    const meanMatch = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    const maxMatch = stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    return {
      meanVolumeDb: meanMatch ? Number(meanMatch[1]) : null,
      maxVolumeDb: maxMatch ? Number(maxMatch[1]) : null
    };
  } catch {
    return { meanVolumeDb: null, maxVolumeDb: null };
  }
}
async function detectBlackIntervals(filePath, minDurationSec = 0.6) {
  try {
    const { stderr } = await execFileAsync(
      "ffmpeg",
      [
        "-nostats",
        "-i",
        filePath,
        "-vf",
        `blackdetect=d=${minDurationSec}:pix_th=0.08`,
        "-an",
        "-f",
        "null",
        "-"
      ],
      { maxBuffer: 16 * 1024 * 1024 }
    );
    const intervals = [];
    const regex = /black_start:(\d+(?:\.\d+)?)\s+black_end:(\d+(?:\.\d+)?)\s+black_duration:(\d+(?:\.\d+)?)/g;
    for (const m of stderr.matchAll(regex)) {
      intervals.push({
        start: Number(m[1]),
        end: Number(m[2]),
        duration: Number(m[3])
      });
    }
    return intervals;
  } catch {
    return [];
  }
}
async function detectFrozenIntervals(filePath, minDurationSec = 2.8) {
  try {
    const { stderr } = await execFileAsync(
      "ffmpeg",
      [
        "-nostats",
        "-i",
        filePath,
        "-vf",
        `freezedetect=n=0.0002:d=${minDurationSec}`,
        "-an",
        "-f",
        "null",
        "-"
      ],
      { maxBuffer: 16 * 1024 * 1024 }
    );
    const intervals = [];
    const lines = stderr.split(/\r?\n/);
    let curStart = null;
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
async function validateWavAudio(filePath) {
  if (!fs3.existsSync(filePath)) {
    return {
      valid: false,
      durationSec: 0,
      sampleRate: 0,
      meanVolumeDb: null,
      maxVolumeDb: null,
      reason: "Audio file does not exist."
    };
  }
  const stat = fs3.statSync(filePath);
  if (stat.size < 1e3) {
    return {
      valid: false,
      durationSec: 0,
      sampleRate: 0,
      meanVolumeDb: null,
      maxVolumeDb: null,
      reason: "Audio file is too small or empty."
    };
  }
  const probe = await probeMedia(filePath);
  if (!probe.audioCodec || probe.durationSec < 0.5 || probe.sampleRate < 8e3) {
    return {
      valid: false,
      durationSec: probe.durationSec,
      sampleRate: probe.sampleRate,
      meanVolumeDb: null,
      maxVolumeDb: null,
      reason: `Invalid audio stream (${probe.audioCodec || "none"}, ${probe.durationSec.toFixed(2)}s @ ${probe.sampleRate}Hz).`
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
      reason: "FFmpeg failed to analyze audio volume."
    };
  }
  if (stats.maxVolumeDb < -55) {
    return {
      valid: false,
      durationSec: probe.durationSec,
      sampleRate: probe.sampleRate,
      meanVolumeDb: stats.meanVolumeDb,
      maxVolumeDb: stats.maxVolumeDb,
      reason: `Audio track is silent or corrupted (peak ${stats.maxVolumeDb} dB).`
    };
  }
  return {
    valid: true,
    durationSec: probe.durationSec,
    sampleRate: probe.sampleRate,
    meanVolumeDb: stats.meanVolumeDb,
    maxVolumeDb: stats.maxVolumeDb
  };
}
async function validateUploadedAudioAsset(buf, declaredExt) {
  const idToken = crypto4.randomBytes(6).toString("hex");
  const tmpIn = path2.join(os.tmpdir(), `yt_audio_${idToken}.${declaredExt}`);
  const tmpOut = path2.join(os.tmpdir(), `yt_audio_${idToken}_norm.wav`);
  fs3.writeFileSync(tmpIn, buf);
  try {
    const probe = await probeMedia(tmpIn);
    if (!probe.audioCodec || probe.durationSec < 2 || probe.sampleRate < 8e3) {
      throw new Error("Uploaded audio track is empty, corrupted, or under 2 seconds.");
    }
    const ok = await verifyVideoDecodeIntegrity(tmpIn);
    if (!ok) {
      throw new Error("Uploaded audio failed FFmpeg decode verification.");
    }
    await execFileAsync("ffmpeg", [
      "-y",
      "-i",
      tmpIn,
      "-ar",
      "48000",
      "-ac",
      "2",
      "-c:a",
      "pcm_s16le",
      tmpOut
    ]);
    return {
      durationSec: probe.durationSec,
      normalizedPathBuf: fs3.readFileSync(tmpOut)
    };
  } finally {
    fs3.rmSync(tmpIn, { force: true });
    fs3.rmSync(tmpOut, { force: true });
  }
}
async function validateUploadedImageAsset(buf, kind, declaredMime) {
  const isPng = buf.byteLength >= 8 && buf[0] === 137 && buf[1] === 80 && buf[2] === 78 && buf[3] === 71 && buf[4] === 13 && buf[5] === 10 && buf[6] === 26 && buf[7] === 10;
  const isJpg = buf.byteLength >= 3 && buf[0] === 255 && buf[1] === 216 && buf[2] === 255;
  if (!isPng && !isJpg) {
    throw new Error("Unsupported or spoofed image file signature. Upload a valid PNG or JPEG image.");
  }
  if (declaredMime === "image/png" && !isPng) {
    throw new Error("Uploaded file signature does not match a valid PNG image.");
  }
  if (declaredMime === "image/jpeg" && !isJpg) {
    throw new Error("Uploaded file signature does not match a valid JPEG image.");
  }
  const inputExt = isJpg ? "jpg" : "png";
  const idToken = crypto4.randomBytes(6).toString("hex");
  const tmpFile = path2.join(os.tmpdir(), `yt_upload_${idToken}.${inputExt}`);
  const normPngFile = path2.join(os.tmpdir(), `yt_upload_${idToken}_norm.png`);
  fs3.writeFileSync(tmpFile, buf);
  try {
    const probe = await probeMedia(tmpFile);
    if (probe.width <= 0 || probe.height <= 0) {
      throw new Error("Unable to read image dimensions. File may be corrupted.");
    }
    const decodeOk = await verifyVideoDecodeIntegrity(tmpFile);
    if (!decodeOk) {
      throw new Error("Image file failed FFmpeg decode verification and appears corrupted.");
    }
    if (kind === "thumbnail" && (probe.width < 1280 || probe.height < 720)) {
      throw new Error(
        `Thumbnail dimensions (${probe.width}x${probe.height}) are too small. YouTube requires at least 1280x720.`
      );
    }
    if (kind === "scene" && (probe.width < 640 || probe.height < 360)) {
      throw new Error(
        `Scene image dimensions (${probe.width}x${probe.height}) are too small. Minimum is 640x360.`
      );
    }
    if (kind === "scene") {
      await execFileAsync("ffmpeg", [
        "-y",
        "-i",
        tmpFile,
        "-vf",
        "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease",
        "-frames:v",
        "1",
        "-c:v",
        "png",
        normPngFile
      ]);
      const normProbe = await probeMedia(normPngFile);
      const normalizedBuffer = fs3.readFileSync(normPngFile);
      if (normalizedBuffer.byteLength < 8 || normalizedBuffer[0] !== 137 || normalizedBuffer[1] !== 80 || normalizedBuffer[2] !== 78 || normalizedBuffer[3] !== 71 || normProbe.width <= 0 || normProbe.height <= 0) {
        throw new Error("Failed to normalize scene visual into a valid PNG.");
      }
      return {
        width: normProbe.width,
        height: normProbe.height,
        ext: "png",
        normalizedBuffer
      };
    }
    return { width: probe.width, height: probe.height, ext: inputExt, normalizedBuffer: buf };
  } finally {
    fs3.rmSync(tmpFile, { force: true });
    fs3.rmSync(normPngFile, { force: true });
  }
}
async function verifyVideoDecodeIntegrity(filePath) {
  try {
    const { stderr } = await execFileAsync(
      "ffmpeg",
      ["-v", "error", "-i", filePath, "-f", "null", "-"],
      { maxBuffer: 16 * 1024 * 1024 }
    );
    return stderr.trim().length === 0;
  } catch {
    return false;
  }
}
function writeSubtitleExports(projectId, timeline, config) {
  const assText = buildAssSubtitlesFromTimeline(timeline, config.captionConfig);
  const srtText = buildSrtSubtitlesFromTimeline(timeline);
  const vttText = buildVttSubtitlesFromTimeline(timeline);
  const assPath = resolveSafeProjectFile(projectId, "subtitles.ass");
  const srtPath = resolveSafeProjectFile(projectId, "subtitles.srt");
  const vttPath = resolveSafeProjectFile(projectId, "subtitles.vtt");
  fs3.writeFileSync(assPath, assText, "utf-8");
  fs3.writeFileSync(srtPath, srtText, "utf-8");
  fs3.writeFileSync(vttPath, vttText, "utf-8");
  return { assPath, srtPath, vttPath, cueCount: timeline.captions.length };
}
function getZoompanExpr(motion, frames) {
  switch (motion) {
    case "zoom_out":
      return `zoompan=z='if(lte(on,1),1.10,max(1.0,zoom-0.0007))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30`;
    case "pan_left":
      return `zoompan=z='1.08':x='max(0,(iw-iw/zoom)*(1-on/${frames}))':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30`;
    case "pan_right":
      return `zoompan=z='1.08':x='min(iw-iw/zoom,(iw-iw/zoom)*(on/${frames}))':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30`;
    case "zoom_in":
    default:
      return `zoompan=z='min(zoom+0.0007,1.10)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30`;
  }
}
function getColorGradeFilter(grade, visualStyle) {
  const effective = grade === "auto" ? resolveVisualStylePreset(visualStyle).defaultColorGrade : grade;
  switch (effective) {
    case "cinematic_warm":
      return "eq=contrast=1.05:saturation=1.08,colorbalance=rs=0.04:gs=0.01:bs=-0.04:rh=0.03:bh=-0.03";
    case "cool_documentary":
      return "eq=contrast=1.04:saturation=0.97,colorbalance=rs=-0.03:bs=0.05";
    case "high_contrast":
      return "eq=contrast=1.09:saturation=1.10";
    case "archival_sepia":
      return "eq=contrast=1.04:saturation=0.72,colorbalance=rs=0.08:gs=0.04:bs=-0.09";
    case "none":
    default:
      return null;
  }
}
function formatTimestamp(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor(s % 3600 / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}
async function renderIntroOrOutroSegment(params) {
  const projectDir = getProjectDir(params.projectId);
  const pngName = `card_${params.mode}.png`;
  const mp4Name = `seg_card_${params.mode}.mp4`;
  const pngPath = resolveSafeProjectFile(params.projectId, pngName);
  const svg = buildIntroOutroCardSvg({
    mode: params.mode,
    title: params.title,
    subtitle: params.subtitle,
    channelTitle: params.channelTitle,
    visualStyle: params.config.visualStyle
  });
  renderSvgFileToPng(svg, pngPath, 1920);
  const frames = Math.max(36, Math.round(params.durationSec * 30));
  const fadeOutSt = Math.max(0.2, Number((params.durationSec - 0.35).toFixed(2)));
  const zoompan = getZoompanExpr(params.mode === "intro" ? "zoom_in" : "zoom_out", frames);
  await execFileAsync(
    "ffmpeg",
    [
      "-y",
      "-i",
      pngName,
      "-f",
      "lavfi",
      "-i",
      `aevalsrc=0.0004*sin(2*PI*220*t)*exp(-2*t):s=48000:d=${params.durationSec}`,
      "-filter_complex",
      `[0:v]scale=1920:1080,${zoompan},fade=t=in:st=0:d=0.35,fade=t=out:st=${fadeOutSt}:d=0.35,format=yuv420p[v];[1:a]aresample=48000,pan=stereo|c0=c0|c1=c0,atrim=0:${params.durationSec}[a]`,
      "-map",
      "[v]",
      "-map",
      "[a]",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-r",
      "30",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-t",
      String(params.durationSec),
      mp4Name
    ],
    { cwd: projectDir }
  );
  return mp4Name;
}
async function renderSingleSceneSegment(params) {
  const { projectId, videoTitle, totalScenes, scene, segmentPlan, config } = params;
  const projectDir = getProjectDir(projectId);
  const sceneId = scene.sceneId || `sc_${scene.sceneIndex}`;
  const { filename: audioFilename, filePath: audioFile } = resolveSceneAssetFile(projectId, scene, "wav");
  const { filename: imageFilename, filePath: imageFile } = resolveSceneAssetFile(projectId, scene, "png");
  const segmentFilename = `seg_${sceneId}.mp4`;
  const segmentFile = resolveSafeProjectFile(projectId, segmentFilename);
  const audioValidation = await validateWavAudio(audioFile);
  if (!audioValidation.valid) {
    throw new Error(
      `Invalid voiceover audio for scene ${scene.sceneIndex + 1}: ${audioValidation.reason || "Generate voiceovers first."}`
    );
  }
  if (!fs3.existsSync(imageFile)) {
    const svg = buildSceneSvg(
      {
        ...scene,
        visualStyle: config.visualStyle
      },
      videoTitle,
      totalScenes
    );
    renderSvgFileToPng(svg, imageFile, 1920);
  }
  const audioDur = Math.max(1.5, audioValidation.durationSec);
  const pausePad = Math.min(0.8, Math.max(0.25, (config.audioMixConfig.sentencePauseMs || 200) / 1e3 + 0.2));
  const sceneDur = Number((audioDur + pausePad).toFixed(2));
  const frames = Math.max(45, Math.round(sceneDur * 30));
  const transition = segmentPlan.transitionType || "crossfade";
  const transDur = transition === "cut" ? 0 : Math.min(0.45, Math.max(0.18, (segmentPlan.transitionDurationSec || 0.4) / 2));
  const fadeOutStart = Math.max(0.2, Number((sceneDur - Math.max(0.18, transDur)).toFixed(2)));
  const audioFadeOutStart = Math.max(0.2, Number((sceneDur - 0.08).toFixed(2)));
  const zoompan = getZoompanExpr(scene.cameraMotion, frames);
  const gradeFilter = getColorGradeFilter(config.colorGrade, config.visualStyle);
  const grainFilter = config.filmGrain && config.grainIntensity > 0 ? `noise=alls=${Math.min(8, Math.round(config.grainIntensity))}:allf=t` : null;
  const visualChainParts = [
    "scale=1920:1080:force_original_aspect_ratio=increase",
    "crop=1920:1080",
    zoompan
  ];
  if (gradeFilter) visualChainParts.push(gradeFilter);
  if (grainFilter) visualChainParts.push(grainFilter);
  if (transition !== "cut") {
    visualChainParts.push(`fade=t=in:st=0:d=${transDur.toFixed(2)}`);
    visualChainParts.push(`fade=t=out:st=${fadeOutStart}:d=${transDur.toFixed(2)}`);
  }
  let lowerThirdPngName = null;
  if (segmentPlan.lowerThirdWindow) {
    lowerThirdPngName = `lt_${sceneId}.png`;
    const ltPath = resolveSafeProjectFile(projectId, lowerThirdPngName);
    const ltSvg = buildLowerThirdOverlaySvg({
      title: segmentPlan.lowerThirdWindow.title,
      subtitle: segmentPlan.lowerThirdWindow.subtitle,
      visualStyle: config.visualStyle
    });
    renderSvgFileToPng(ltSvg, ltPath, 1920);
  }
  const inputs = ["-y", "-i", imageFilename, "-i", audioFilename];
  if (lowerThirdPngName) {
    inputs.push("-i", lowerThirdPngName);
  }
  const ltRelStart = 0.35;
  const ltRelEnd = Math.max(ltRelStart + 0.8, Number((sceneDur - 0.35).toFixed(2)));
  let filterComplex = `[0:v]${visualChainParts.join(",")}[basev];`;
  if (lowerThirdPngName) {
    filterComplex += `[2:v]format=rgba[lt];[basev][lt]overlay=0:0:enable='between(t,${ltRelStart},${ltRelEnd})',format=yuv420p[v];`;
  } else {
    filterComplex += `[basev]format=yuv420p[v];`;
  }
  if (config.audioMixConfig.transitionSfxEnabled && transition !== "cut" && scene.sceneIndex > 0) {
    const sfxGain = Math.min(0.25, Math.max(0.02, config.audioMixConfig.transitionSfxGain || 0.08));
    filterComplex += `[1:a]aresample=48000,pan=stereo|c0=c0|c1=c0,apad=pad_dur=${pausePad.toFixed(2)},atrim=0:${sceneDur},afade=t=in:st=0:d=0.04,afade=t=out:st=${audioFadeOutStart}:d=0.06[narr];aevalsrc=${(sfxGain * 0.18).toFixed(4)}*sin(2*PI*(320-140*t)*t)*exp(-7*t):s=48000:d=0.35,pan=stereo|c0=c0|c1=c0,apad=pad_dur=${sceneDur},atrim=0:${sceneDur}[sfx];[narr][sfx]amix=inputs=2:duration=first:weights=1 0.5[a]`;
  } else {
    filterComplex += `[1:a]aresample=48000,pan=stereo|c0=c0|c1=c0,apad=pad_dur=${pausePad.toFixed(2)},atrim=0:${sceneDur},afade=t=in:st=0:d=0.04,afade=t=out:st=${audioFadeOutStart}:d=0.06[a]`;
  }
  await execFileAsync(
    "ffmpeg",
    [
      ...inputs,
      "-filter_complex",
      filterComplex,
      "-map",
      "[v]",
      "-map",
      "[a]",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-r",
      "30",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-t",
      String(sceneDur),
      segmentFilename
    ],
    { cwd: projectDir, maxBuffer: 16 * 1024 * 1024 }
  );
  if (!fs3.existsSync(segmentFile)) {
    throw new Error(`Failed to render segment for scene ${scene.sceneIndex + 1}`);
  }
  return {
    segmentFilename,
    audioFilename,
    imageFilename,
    durationSec: sceneDur
  };
}
async function concatenateChunksAndMaster(params) {
  const {
    projectId,
    segmentFilenames,
    chunkSize,
    burnCaptions,
    ambientBed,
    customAudioFilename,
    config,
    totalDurationEstimateSec
  } = params;
  const projectDir = getProjectDir(projectId);
  if (!segmentFilenames.length) {
    throw new Error("No video segments provided for concatenation.");
  }
  const effectiveChunkSize = Math.max(4, chunkSize || 12);
  const chunkFiles = [];
  if (segmentFilenames.length <= effectiveChunkSize) {
    const concatList = segmentFilenames.map((n) => `file '${n}'`).join("\n") + "\n";
    fs3.writeFileSync(resolveSafeProjectFile(projectId, "concat.txt"), concatList, "utf-8");
    await execFileAsync(
      "ffmpeg",
      ["-y", "-f", "concat", "-safe", "0", "-i", "concat.txt", "-c", "copy", "concat_raw.mp4"],
      { cwd: projectDir, maxBuffer: 16 * 1024 * 1024 }
    );
  } else {
    for (let c = 0; c < segmentFilenames.length; c += effectiveChunkSize) {
      const slice = segmentFilenames.slice(c, c + effectiveChunkSize);
      const chunkIdx = Math.floor(c / effectiveChunkSize);
      const chunkTxt = `concat_chunk_${chunkIdx}.txt`;
      const chunkOut = `chunk_${chunkIdx}.mp4`;
      fs3.writeFileSync(
        resolveSafeProjectFile(projectId, chunkTxt),
        slice.map((n) => `file '${n}'`).join("\n") + "\n",
        "utf-8"
      );
      await execFileAsync(
        "ffmpeg",
        ["-y", "-f", "concat", "-safe", "0", "-i", chunkTxt, "-c", "copy", chunkOut],
        { cwd: projectDir, maxBuffer: 16 * 1024 * 1024 }
      );
      chunkFiles.push(chunkOut);
    }
    fs3.writeFileSync(
      resolveSafeProjectFile(projectId, "concat.txt"),
      chunkFiles.map((n) => `file '${n}'`).join("\n") + "\n",
      "utf-8"
    );
    await execFileAsync(
      "ffmpeg",
      ["-y", "-f", "concat", "-safe", "0", "-i", "concat.txt", "-c", "copy", "concat_raw.mp4"],
      { cwd: projectDir, maxBuffer: 16 * 1024 * 1024 }
    );
  }
  const masterName = "master.mp4";
  const masterFile = resolveSafeProjectFile(projectId, masterName);
  const rawProbe = await probeMedia(resolveSafeProjectFile(projectId, "concat_raw.mp4"));
  const totalDur = Number(Math.max(1, rawProbe.durationSec || totalDurationEstimateSec).toFixed(2));
  const vFilter = burnCaptions ? "[0:v]ass=subtitles.ass,format=yuv420p[vout]" : "[0:v]format=yuv420p[vout]";
  const hasCustomAudio = Boolean(customAudioFilename) && fs3.existsSync(resolveSafeProjectFile(projectId, customAudioFilename));
  if (ambientBed || hasCustomAudio) {
    const musicVol = Math.min(0.4, Math.max(0.05, config.audioMixConfig.musicVolume || 0.16));
    const ducking = config.audioMixConfig.duckingEnabled !== false;
    const bedInputs = hasCustomAudio ? ["-stream_loop", "-1", "-t", String(totalDur), "-i", customAudioFilename] : [
      "-f",
      "lavfi",
      "-i",
      `aevalsrc=0.016*sin(2*PI*110*t)+0.011*sin(2*PI*164.81*t)+0.007*sin(2*PI*220*t):s=48000:d=${totalDur}`
    ];
    const bedPrep = hasCustomAudio ? `[1:a]aresample=48000,pan=stereo|c0=c0|c1=c1,volume=${musicVol.toFixed(2)},afade=t=in:st=0:d=1.5,afade=t=out:st=${Math.max(0, totalDur - 2)}:d=2[bed]` : `[1:a]lowpass=f=420,afade=t=in:st=0:d=1.5,afade=t=out:st=${Math.max(0, totalDur - 2)}:d=2,pan=stereo|c0=c0|c1=c0[bed]`;
    const audioGraph = ducking ? `${bedPrep};[0:a]asplit=2[narr][sc];[bed][sc]sidechaincompress=threshold=0.02:ratio=6:attack=40:release=350[ducked];[narr][ducked]amix=inputs=2:duration=first:weights=1 ${hasCustomAudio ? "1" : "0.42"},alimiter=limit=0.95,loudnorm=I=-14:TP=-1.5:LRA=11[aout]` : `${bedPrep};[0:a][bed]amix=inputs=2:duration=first:weights=1 ${hasCustomAudio ? "0.6" : "0.35"},alimiter=limit=0.95,loudnorm=I=-14:TP=-1.5:LRA=11[aout]`;
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-i",
        "concat_raw.mp4",
        ...bedInputs,
        "-filter_complex",
        `${vFilter};${audioGraph}`,
        "-map",
        "[vout]",
        "-map",
        "[aout]",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "19",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-movflags",
        "+faststart",
        masterName
      ],
      { cwd: projectDir, maxBuffer: 32 * 1024 * 1024 }
    );
  } else {
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-i",
        "concat_raw.mp4",
        ...burnCaptions ? ["-vf", "ass=subtitles.ass"] : [],
        "-af",
        "alimiter=limit=0.95,loudnorm=I=-14:TP=-1.5:LRA=11",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "19",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-movflags",
        "+faststart",
        masterName
      ],
      { cwd: projectDir, maxBuffer: 32 * 1024 * 1024 }
    );
  }
  const finalProbe = await probeMedia(masterFile);
  const hash = await computeFileSha256(masterFile);
  return { masterFile, durationSec: finalProbe.durationSec, hash, chunkFiles };
}
async function synthesizeProjectVideo(params) {
  const { projectId, videoTitle, scenes, burnCaptions, ambientBed } = params;
  if (!scenes.length) {
    throw new Error("Cannot render video without script scenes.");
  }
  const config = normalizeProductionConfig(
    params.productionConfig ?? DEFAULT_PRODUCTION_CONFIG,
    params.visualStyle
  );
  const { scenes: stableScenes } = ensureScenesHaveStableIds(scenes, { projectId });
  addLog(
    "video_render",
    `Starting Stage 2 cinematic 1080p MP4 synthesis (${config.visualStyle}) for ${stableScenes.length} scenes`,
    "info",
    projectId
  );
  const measuredAudioDurationsSec = {};
  for (const scene of stableScenes) {
    const { filePath: wavPath } = resolveSceneAssetFile(projectId, scene, "wav");
    const check = await validateWavAudio(wavPath);
    if (!check.valid) {
      throw new Error(
        `Invalid voiceover audio for scene ${scene.sceneIndex + 1}: ${check.reason || "Generate voiceovers first."}`
      );
    }
    const pausePad = Math.min(0.8, Math.max(0.25, (config.audioMixConfig.sentencePauseMs || 200) / 1e3 + 0.2));
    measuredAudioDurationsSec[scene.sceneId] = Number((Math.max(1.5, check.durationSec) + pausePad).toFixed(2));
  }
  const timeline = buildProjectTimeline({
    scenes: stableScenes,
    config,
    measuredAudioDurationsSec
  });
  writeSubtitleExports(projectId, timeline, config);
  const segmentFilenames = [];
  if (config.introCard) {
    segmentFilenames.push(
      await renderIntroOrOutroSegment({
        projectId,
        mode: "intro",
        title: videoTitle,
        subtitle: stableScenes[0]?.sectionLabel || "Feature Presentation",
        channelTitle: params.channelTitle,
        durationSec: config.introDurationSec,
        config
      })
    );
  }
  const chapters = [];
  const updatedScenes = [];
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
      config
    });
    segmentFilenames.push(rendered.segmentFilename);
    chapters.push({
      timestamp: formatTimestamp(segPlan.startSec),
      label: scene.sectionLabel || `Part ${i + 1}`
    });
    updatedScenes.push({
      ...scene,
      sceneIndex: i,
      audioPath: `/api/projects/${projectId}/assets/${rendered.audioFilename}?v=${assetStamp}`,
      imagePath: `/api/projects/${projectId}/assets/${rendered.imageFilename}?v=${assetStamp}`,
      durationSec: rendered.durationSec,
      voiceStatus: "ready",
      voiceError: void 0
    });
  }
  if (config.outroCard) {
    segmentFilenames.push(
      await renderIntroOrOutroSegment({
        projectId,
        mode: "outro",
        title: "Thanks for Watching",
        subtitle: videoTitle,
        channelTitle: params.channelTitle,
        durationSec: config.outroDurationSec,
        config
      })
    );
  }
  const master = await concatenateChunksAndMaster({
    projectId,
    segmentFilenames,
    chunkSize: config.chunkSize,
    burnCaptions,
    ambientBed,
    customAudioFilename: params.customAudioFilename,
    config,
    totalDurationEstimateSec: timeline.totalDurationSec
  });
  addLog(
    "video_render",
    `Master MP4 rendered (${master.durationSec.toFixed(1)}s, chunks: ${timeline.chunkCount}, hash: ${master.hash.slice(0, 12)})`,
    "success",
    projectId
  );
  return {
    videoPath: `/api/projects/${projectId}/video`,
    videoHash: master.hash,
    durationSec: master.durationSec,
    chapters,
    scenes: updatedScenes,
    burnCaptions,
    timeline
  };
}
async function validateVideoQuality(params) {
  const { projectId, seo, thumbnailFilename, sceneCount = 0, scenes, expectedTimelineDurationSec } = params;
  const masterFile = resolveSafeProjectFile(projectId, "master.mp4");
  const checks = [];
  if (!fs3.existsSync(masterFile)) {
    return {
      passed: false,
      checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
      probe: null,
      loudnessLufs: null,
      checks: [
        {
          id: "video_exists",
          label: "Master MP4 File",
          status: "fail",
          actual: "Missing",
          requirement: "Rendered MP4 file required"
        }
      ]
    };
  }
  const [probe, loudnessLufs, volumeStats, streamClean, blackIntervals, frozenIntervals] = await Promise.all([
    probeMedia(masterFile),
    measureIntegratedLoudness(masterFile),
    measureAudioVolumeStats(masterFile),
    verifyVideoDecodeIntegrity(masterFile),
    detectBlackIntervals(masterFile, 0.6),
    detectFrozenIntervals(masterFile, 2.8)
  ]);
  checks.push({
    id: "stream_integrity",
    label: "MP4 Playability & Decode Integrity",
    status: streamClean && probe.sizeBytes > 5e4 ? "pass" : "fail",
    actual: streamClean ? "Zero decode errors" : "Corrupt or unreadable frames",
    requirement: "Playable H.264/AAC MP4 with zero decode errors"
  });
  checks.push({
    id: "resolution",
    label: "Video Resolution (1080p HD)",
    status: probe.width === 1920 && probe.height === 1080 ? "pass" : "fail",
    actual: `${probe.width}x${probe.height}`,
    requirement: "1920x1080 required"
  });
  checks.push({
    id: "video_codec",
    label: "Video Codec & Pixel Format",
    status: probe.videoCodec === "h264" && probe.pixelFormat === "yuv420p" ? "pass" : "warn",
    actual: `${probe.videoCodec || "none"} / ${probe.pixelFormat || "none"}`,
    requirement: "h264 / yuv420p"
  });
  checks.push({
    id: "fps",
    label: "Frame Rate",
    status: probe.fps >= 24 && probe.fps <= 60 ? "pass" : "fail",
    actual: `${probe.fps} fps`,
    requirement: "24 - 60 fps"
  });
  checks.push({
    id: "black_frames",
    label: "Black Frame Inspection",
    status: blackIntervals.length === 0 ? "pass" : "fail",
    actual: blackIntervals.length === 0 ? "No prolonged black intervals (>= 0.6s)" : `${blackIntervals.length} black interval(s), max ${Math.max(...blackIntervals.map((b) => b.duration)).toFixed(2)}s`,
    requirement: "Zero unexpected black-frame intervals >= 0.6s"
  });
  checks.push({
    id: "frozen_frames",
    label: "Motion & Frozen Frame Check",
    status: frozenIntervals.length === 0 ? "pass" : "fail",
    actual: frozenIntervals.length === 0 ? "Continuous visual motion verified" : `${frozenIntervals.length} frozen interval(s), max ${Math.max(...frozenIntervals.map((f) => f.duration)).toFixed(2)}s`,
    requirement: "Zero static frozen intervals >= 2.8s"
  });
  checks.push({
    id: "audio_stream",
    label: "Audio Stream & Sample Rate",
    status: probe.audioCodec === "aac" && probe.sampleRate >= 44100 && probe.channels >= 1 ? "pass" : "fail",
    actual: probe.audioCodec ? `${probe.audioCodec} @ ${probe.sampleRate} Hz (${probe.channels}ch)` : "No audio stream",
    requirement: "AAC @ >= 44100 Hz"
  });
  const isSilentAudio = loudnessLufs === null || loudnessLufs < -50;
  checks.push({
    id: "loudness",
    label: "Non-Silent Audio & Loudness (LUFS)",
    status: isSilentAudio ? "fail" : loudnessLufs >= -20 && loudnessLufs <= -10 ? "pass" : "warn",
    actual: loudnessLufs !== null ? isSilentAudio ? `${loudnessLufs.toFixed(1)} LUFS (Silent)` : `${loudnessLufs.toFixed(1)} LUFS` : "Silent / Unmeasurable",
    requirement: "Non-silent audio, target -16 to -12 LUFS"
  });
  const isClipped = volumeStats.maxVolumeDb !== null && volumeStats.maxVolumeDb >= -0.05;
  checks.push({
    id: "audio_clipping",
    label: "Audio Peak & Clipping Safety",
    status: volumeStats.maxVolumeDb === null ? "warn" : isClipped ? "fail" : "pass",
    actual: volumeStats.maxVolumeDb !== null ? `Peak ${volumeStats.maxVolumeDb.toFixed(1)} dB (${isClipped ? "Clipped" : "Clean"})` : "Peak unmeasurable",
    requirement: "Peak strictly below 0.0 dBFS (no digital clipping)"
  });
  const streamDriftSec = probe.videoDurationSec !== void 0 && probe.audioDurationSec !== void 0 ? Math.abs(probe.videoDurationSec - probe.audioDurationSec) : 0;
  checks.push({
    id: "av_sync",
    label: "Audio / Video Stream Sync",
    status: streamDriftSec <= 1.5 ? "pass" : "fail",
    actual: `${streamDriftSec.toFixed(2)}s stream duration delta`,
    requirement: "Video and audio tracks synchronized within 1.5s"
  });
  const durationSyncOk = !expectedTimelineDurationSec || expectedTimelineDurationSec <= 0 || Math.abs(probe.durationSec - expectedTimelineDurationSec) <= Math.max(2.5, expectedTimelineDurationSec * 0.05);
  checks.push({
    id: "duration",
    label: "Duration, Timeline Sync & File Size",
    status: probe.durationSec >= 5 && probe.durationSec <= 21600 && probe.sizeBytes > 5e4 && durationSyncOk ? "pass" : "fail",
    actual: `${probe.durationSec.toFixed(1)}s (${(probe.sizeBytes / 1024 / 1024).toFixed(2)} MB)${expectedTimelineDurationSec ? ` vs ${expectedTimelineDurationSec.toFixed(1)}s planned` : ""}`,
    requirement: ">= 5.0s, matches planned timeline duration, non-empty faststart MP4"
  });
  const expectedSceneTotal = scenes?.length ?? sceneCount;
  if (expectedSceneTotal > 0) {
    let missingAssets = 0;
    if (scenes && scenes.length > 0) {
      for (const scene of scenes) {
        const { filePath: imgFile } = resolveSceneAssetFile(projectId, scene, "png");
        const { filePath: wavFile } = resolveSceneAssetFile(projectId, scene, "wav");
        if (!fs3.existsSync(imgFile) || !fs3.existsSync(wavFile)) {
          missingAssets++;
        }
      }
    } else {
      for (let i = 0; i < expectedSceneTotal; i++) {
        const imgFile = resolveSafeProjectFile(projectId, `scene_${i}.png`);
        const wavFile = resolveSafeProjectFile(projectId, `scene_${i}.wav`);
        if (!fs3.existsSync(imgFile) || !fs3.existsSync(wavFile)) {
          missingAssets++;
        }
      }
    }
    checks.push({
      id: "scene_assets",
      label: "Scene Visual & Audio Assets",
      status: missingAssets === 0 ? "pass" : "fail",
      actual: missingAssets === 0 ? `All ${expectedSceneTotal}/${expectedSceneTotal} scenes present` : `${missingAssets} missing assets`,
      requirement: `All ${expectedSceneTotal} scene images and voiceovers present`
    });
  }
  const assFile = resolveSafeProjectFile(projectId, "subtitles.ass");
  let cueCount = 0;
  let lastCueEndSec = 0;
  if (fs3.existsSync(assFile)) {
    const assText = fs3.readFileSync(assFile, "utf-8");
    const dialogues = assText.match(/^Dialogue:.*$/gm) || [];
    cueCount = dialogues.length;
    for (const d of dialogues) {
      const parts = d.split(",");
      if (parts[2]) {
        const [h, m, s] = parts[2].split(":").map(Number);
        if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
          lastCueEndSec = Math.max(lastCueEndSec, h * 3600 + m * 60 + s);
        }
      }
    }
  }
  const captionsAligned = cueCount > 0 && lastCueEndSec <= probe.durationSec + 1.5;
  checks.push({
    id: "captions",
    label: "Synchronized Captions Track",
    status: captionsAligned && (expectedSceneTotal === 0 || cueCount >= expectedSceneTotal) ? "pass" : "warn",
    actual: cueCount > 0 ? `${cueCount} cues (ends ${lastCueEndSec.toFixed(1)}s / video ${probe.durationSec.toFixed(1)}s)` : "No caption cues found",
    requirement: "Timed ASS/SRT/VTT subtitle cues synced within video duration"
  });
  let thumbOk = false;
  let thumbActual = "No thumbnail selected";
  const cleanThumbName = thumbnailFilename.split(/[?#]/)[0].trim();
  if (cleanThumbName) {
    const thumbFile = resolveSafeProjectFile(projectId, cleanThumbName);
    if (fs3.existsSync(thumbFile)) {
      const thumbStat = fs3.statSync(thumbFile);
      const thumbProbe = await probeMedia(thumbFile);
      thumbOk = thumbProbe.width >= 1280 && thumbProbe.height >= 720 && thumbStat.size <= 2 * 1024 * 1024;
      thumbActual = `${thumbProbe.width}x${thumbProbe.height} (${(thumbStat.size / 1024).toFixed(0)} KB)`;
    }
  }
  checks.push({
    id: "thumbnail",
    label: "Thumbnail Dimensions & Size",
    status: thumbOk ? "pass" : "fail",
    actual: thumbActual,
    requirement: ">= 1280x720, <= 2 MB"
  });
  const titleLen = (seo.title || "").trim().length;
  const descLen = (seo.description || "").trim().length;
  const tagsTotalLen = (seo.tags || []).join(",").length;
  checks.push({
    id: "seo_title",
    label: "SEO Title Compliance",
    status: titleLen >= 10 && titleLen <= 100 ? "pass" : "fail",
    actual: `${titleLen} chars`,
    requirement: "10 - 100 chars"
  });
  checks.push({
    id: "seo_metadata",
    label: "Description & Tags Budget",
    status: descLen >= 40 && tagsTotalLen <= 500 ? "pass" : "fail",
    actual: `Desc ${descLen} chars \xB7 Tags ${tagsTotalLen}/500 chars`,
    requirement: "Desc >= 40 chars, Tags <= 500 chars"
  });
  const passed = checks.every((c) => c.status !== "fail");
  return {
    passed,
    checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
    probe,
    loudnessLufs,
    checks
  };
}

// server/providers.ts
import { execFile as execFile2 } from "node:child_process";
import crypto5 from "node:crypto";
import fs4 from "node:fs";
import { promisify as promisify2 } from "node:util";
import { GoogleGenAI as GoogleGenAI2 } from "@google/genai";
var execFileAsync2 = promisify2(execFile2);
async function writeNormalizedScenePng(buf, outPath) {
  const isPng = buf.byteLength >= 8 && buf[0] === 137 && buf[1] === 80 && buf[2] === 78 && buf[3] === 71;
  if (isPng) {
    fs4.writeFileSync(outPath, buf);
    return;
  }
  const tmpIn = `${outPath}.raw_${Date.now()}.tmp`;
  fs4.writeFileSync(tmpIn, buf);
  try {
    await execFileAsync2("ffmpeg", ["-y", "-i", tmpIn, "-frames:v", "1", outPath]);
  } finally {
    fs4.rmSync(tmpIn, { force: true });
  }
}
function getProviderRegistryStatus() {
  const settings = getAppSettings();
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const hasGemini = Boolean(geminiKey && geminiKey !== "MY_GEMINI_API_KEY");
  const hasPexels = Boolean(process.env.PEXELS_API_KEY?.trim());
  const hasPixabay = Boolean(process.env.PIXABAY_API_KEY?.trim());
  return [
    {
      id: "procedural_vector",
      label: "Procedural Cinematic Vector Graphics (Local Fallback)",
      kind: "visual",
      available: true,
      requiresPaidApproval: false,
      paidApproved: true,
      credentialsConfigured: true,
      estimatedCostPerUnitUsd: 0,
      provenanceLabel: "Procedural SVG Motion Graphics (@resvg/resvg-js)",
      statusMessage: "Always available offline. Generates style-matched vector scenes, not AI photography."
    },
    {
      id: "user_upload",
      label: "User-Uploaded Scene Media (PNG/JPG)",
      kind: "visual",
      available: true,
      requiresPaidApproval: false,
      paidApproved: true,
      credentialsConfigured: true,
      estimatedCostPerUnitUsd: 0,
      provenanceLabel: "User-Provided Media Asset",
      statusMessage: "Ready for direct PNG/JPEG uploads normalized to 16:9 studio assets."
    },
    {
      id: "pexels_stock",
      label: "Pexels Licensed Stock Media API",
      kind: "visual",
      available: hasPexels,
      requiresPaidApproval: false,
      paidApproved: true,
      credentialsConfigured: hasPexels,
      estimatedCostPerUnitUsd: 0,
      provenanceLabel: "Pexels Stock License (Attribution Recorded)",
      statusMessage: hasPexels ? "Configured via PEXELS_API_KEY." : "Unavailable: PEXELS_API_KEY is not configured in environment secrets."
    },
    {
      id: "pixabay_stock",
      label: "Pixabay Licensed Stock Media API",
      kind: "visual",
      available: hasPixabay,
      requiresPaidApproval: false,
      paidApproved: true,
      credentialsConfigured: hasPixabay,
      estimatedCostPerUnitUsd: 0,
      provenanceLabel: "Pixabay Content License (Attribution Recorded)",
      statusMessage: hasPixabay ? "Configured via PIXABAY_API_KEY." : "Unavailable: PIXABAY_API_KEY is not configured in environment secrets."
    },
    {
      id: "gemini_image",
      label: "Gemini AI Image Generation (gemini-3.1-flash-lite-image)",
      kind: "visual",
      available: hasGemini && settings.allowPaidImageProvider,
      requiresPaidApproval: true,
      paidApproved: settings.allowPaidImageProvider,
      credentialsConfigured: hasGemini,
      estimatedCostPerUnitUsd: 0.04,
      provenanceLabel: "AI-Generated Image (Gemini Image Model)",
      statusMessage: !hasGemini ? "Unavailable: GEMINI_API_KEY missing." : settings.allowPaidImageProvider ? "Enabled by user paid-provider preference; executes only on explicit image request." : "Gated: Paid image generation requires explicit opt-in in Settings."
    },
    {
      id: "gemini_video",
      label: "Gemini AI Video Clips (gemini-omni-1.2-flash)",
      kind: "visual",
      available: hasGemini && settings.allowPaidVideoProvider,
      requiresPaidApproval: true,
      paidApproved: settings.allowPaidVideoProvider,
      credentialsConfigured: hasGemini,
      estimatedCostPerUnitUsd: 0.25,
      provenanceLabel: "AI-Generated Video Clip (Gemini Omni Flash)",
      statusMessage: !hasGemini ? "Unavailable: GEMINI_API_KEY missing." : settings.allowPaidVideoProvider ? "Enabled by user paid-provider preference; executes only on explicit video clip request." : "Gated: Paid AI video generation requires explicit opt-in in Settings."
    },
    {
      id: "procedural_ambient",
      label: "FFmpeg Synthesized Ambient Bed & SFX (Original)",
      kind: "audio",
      available: true,
      requiresPaidApproval: false,
      paidApproved: true,
      credentialsConfigured: true,
      estimatedCostPerUnitUsd: 0,
      provenanceLabel: "Original Procedural Audio Synthesis (Royalty-Free)",
      statusMessage: "Always available. Synthesizes non-copyrighted ambient underscore & ducked transitions."
    },
    {
      id: "user_audio_upload",
      label: "User-Uploaded Licensed Background Track",
      kind: "audio",
      available: true,
      requiresPaidApproval: false,
      paidApproved: true,
      credentialsConfigured: true,
      estimatedCostPerUnitUsd: 0,
      provenanceLabel: "User-Supplied Licensed Audio Track",
      statusMessage: "Supports MP3/WAV background track uploads with automatic voice ducking."
    }
  ];
}
function recordProviderRun(params) {
  const id = `prun_${Date.now()}_${crypto5.randomBytes(3).toString("hex")}`;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(
    `INSERT INTO asset_provider_runs (
      id, project_id, scene_id, provider, asset_kind, status, asset_path,
      estimated_cost_usd, actual_cost_usd, provenance, license_info, error_message, retry_count,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.projectId,
    params.sceneId || "",
    params.provider,
    params.assetKind || "visual",
    params.status,
    params.assetPath || "",
    Number(params.estimatedCostUsd ?? 0),
    Number(params.actualCostUsd ?? 0),
    params.provenance || "",
    params.licenseInfo || "",
    params.errorMessage || "",
    Number(params.retryCount ?? 0),
    now,
    now
  );
  return db.prepare(`SELECT * FROM asset_provider_runs WHERE id = ?`).get(id);
}
function getProjectProviderRuns(projectId) {
  const runs = db.prepare(
    `SELECT * FROM asset_provider_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 100`
  ).all(projectId);
  const totalEstimatedCostUsd = Number(
    runs.reduce((acc, r) => acc + Number(r.estimated_cost_usd || 0), 0).toFixed(4)
  );
  const totalActualCostUsd = Number(
    runs.reduce((acc, r) => acc + Number(r.actual_cost_usd || 0), 0).toFixed(4)
  );
  return { runs, totalEstimatedCostUsd, totalActualCostUsd };
}
async function generateSceneVisualWithProvider(params) {
  const requested = params.requestedProvider || "procedural_vector";
  const sceneId = params.scene.sceneId || `sc_${params.scene.sceneIndex}`;
  const outFilename = `scene_${sceneId}.png`;
  const outPath = resolveSafeProjectFile(params.projectId, outFilename);
  const publicUrl = `/api/projects/${params.projectId}/assets/${outFilename}?v=${Date.now()}`;
  const settings = getAppSettings();
  const fetchFn = params.fetchImpl || fetch;
  const runProcedural = (reason) => {
    const svg = buildSceneSvg(
      {
        sceneIndex: params.scene.sceneIndex,
        sectionLabel: params.scene.sectionLabel,
        onScreenText: params.scene.onScreenText,
        visualConcept: params.scene.visualConcept,
        graphicType: params.scene.graphicType || "scene_illustration",
        statHighlight: params.scene.statHighlight,
        bulletPoints: params.scene.bulletPoints,
        accentColor: params.scene.accentColor,
        svgArtwork: params.scene.svgArtwork,
        shotType: params.scene.shotType,
        lighting: params.scene.lighting,
        environment: params.scene.environment,
        colorPalette: params.scene.colorPalette,
        visualStyle: params.visualStyle
      },
      params.projectTitle,
      params.totalScenes
    );
    renderSvgFileToPng(svg, outPath, 1920);
    const isFallback = requested !== "procedural_vector";
    const provenance = isFallback ? `Procedural Vector Motion Graphics (Fallback after ${requested}: ${reason || "unavailable"})` : "Procedural Vector Motion Graphics (@resvg/resvg-js)";
    recordProviderRun({
      projectId: params.projectId,
      sceneId,
      provider: "procedural_vector",
      assetKind: "visual",
      status: isFallback ? "fallback" : "completed",
      assetPath: publicUrl,
      estimatedCostUsd: 0,
      actualCostUsd: 0,
      provenance,
      licenseInfo: "Locally generated original SVG artwork \u2014 not AI photography"
    });
    return {
      ok: true,
      providerUsed: "procedural_vector",
      requestedProvider: requested,
      usedFallback: isFallback,
      assetPath: outPath,
      publicUrl,
      provenance,
      licenseInfo: "Locally generated original SVG artwork \u2014 not AI photography",
      ...reason ? { error: reason } : {}
    };
  };
  if (requested === "procedural_vector") {
    return runProcedural();
  }
  if (requested === "user_upload") {
    if (fs4.existsSync(outPath) && params.scene.isCustomImage) {
      return {
        ok: true,
        providerUsed: "user_upload",
        requestedProvider: requested,
        usedFallback: false,
        assetPath: outPath,
        publicUrl: params.scene.imagePath || publicUrl,
        provenance: "User-Provided Media Asset",
        licenseInfo: "User supplied asset"
      };
    }
    const err = "No uploaded custom image exists for this scene yet.";
    recordProviderRun({
      projectId: params.projectId,
      sceneId,
      provider: "user_upload",
      status: "failed",
      errorMessage: err
    });
    if (params.allowFallbackToProcedural) return runProcedural(err);
    return {
      ok: false,
      providerUsed: "user_upload",
      requestedProvider: requested,
      usedFallback: false,
      assetPath: "",
      publicUrl: "",
      provenance: "",
      licenseInfo: "",
      error: err
    };
  }
  if (requested === "pexels_stock") {
    const key = process.env.PEXELS_API_KEY?.trim();
    if (!key) {
      const err = "Pexels API key (PEXELS_API_KEY) is not configured.";
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: "pexels_stock",
        status: "unavailable",
        errorMessage: err
      });
      if (params.allowFallbackToProcedural) return runProcedural(err);
      return {
        ok: false,
        providerUsed: "pexels_stock",
        requestedProvider: requested,
        usedFallback: false,
        assetPath: "",
        publicUrl: "",
        provenance: "",
        licenseInfo: "",
        error: err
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
      const data = await searchRes.json();
      const photo = data.photos?.[0];
      const imageUrl = photo?.src?.landscape || photo?.src?.large2x || photo?.src?.original;
      if (!photo || !imageUrl) {
        throw new Error("Pexels search returned zero matching landscape photos.");
      }
      const imgRes = await fetchFn(imageUrl);
      if (!imgRes.ok) {
        throw new Error(`Failed downloading Pexels photo (${imgRes.status})`);
      }
      const buf = Buffer.from(await imgRes.arrayBuffer());
      if (buf.byteLength < 1024) {
        throw new Error("Downloaded Pexels image was unexpectedly empty.");
      }
      await writeNormalizedScenePng(buf, outPath);
      const licenseInfo = `Pexels Free License \xB7 Photographer: ${photo.photographer || "Unknown"} (${photo.url || "pexels.com"})`;
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: "pexels_stock",
        status: "completed",
        assetPath: publicUrl,
        provenance: `Pexels Stock Photo (${photo.url || "pexels.com"})`,
        licenseInfo
      });
      return {
        ok: true,
        providerUsed: "pexels_stock",
        requestedProvider: requested,
        usedFallback: false,
        assetPath: outPath,
        publicUrl,
        provenance: `Pexels Stock Photo (${photo.url || "pexels.com"})`,
        licenseInfo
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: "pexels_stock",
        status: "failed",
        errorMessage: msg
      });
      addLog("provider", `Pexels stock fetch failed for scene ${sceneId}: ${msg}`, "warn", params.projectId);
      if (params.allowFallbackToProcedural) return runProcedural(msg);
      return {
        ok: false,
        providerUsed: "pexels_stock",
        requestedProvider: requested,
        usedFallback: false,
        assetPath: "",
        publicUrl: "",
        provenance: "",
        licenseInfo: "",
        error: msg
      };
    }
  }
  if (requested === "pixabay_stock") {
    const key = process.env.PIXABAY_API_KEY?.trim();
    if (!key) {
      const err = "Pixabay API key (PIXABAY_API_KEY) is not configured.";
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: "pixabay_stock",
        status: "unavailable",
        errorMessage: err
      });
      if (params.allowFallbackToProcedural) return runProcedural(err);
      return {
        ok: false,
        providerUsed: "pixabay_stock",
        requestedProvider: requested,
        usedFallback: false,
        assetPath: "",
        publicUrl: "",
        provenance: "",
        licenseInfo: "",
        error: err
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
      const data = await res.json();
      const hit = data.hits?.[0];
      if (!hit?.largeImageURL) throw new Error("Pixabay returned zero matching landscape photos.");
      const imgRes = await fetchFn(hit.largeImageURL);
      if (!imgRes.ok) throw new Error(`Failed downloading Pixabay image (${imgRes.status})`);
      const buf = Buffer.from(await imgRes.arrayBuffer());
      await writeNormalizedScenePng(buf, outPath);
      const licenseInfo = `Pixabay License \xB7 Creator: ${hit.user || "Unknown"} (${hit.pageURL || "pixabay.com"})`;
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: "pixabay_stock",
        status: "completed",
        assetPath: publicUrl,
        provenance: `Pixabay Stock Photo (${hit.pageURL || "pixabay.com"})`,
        licenseInfo
      });
      return {
        ok: true,
        providerUsed: "pixabay_stock",
        requestedProvider: requested,
        usedFallback: false,
        assetPath: outPath,
        publicUrl,
        provenance: `Pixabay Stock Photo (${hit.pageURL || "pixabay.com"})`,
        licenseInfo
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: "pixabay_stock",
        status: "failed",
        errorMessage: msg
      });
      if (params.allowFallbackToProcedural) return runProcedural(msg);
      return {
        ok: false,
        providerUsed: "pixabay_stock",
        requestedProvider: requested,
        usedFallback: false,
        assetPath: "",
        publicUrl: "",
        provenance: "",
        licenseInfo: "",
        error: msg
      };
    }
  }
  if (requested === "gemini_image") {
    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    if (!geminiKey || geminiKey === "MY_GEMINI_API_KEY") {
      const err = "GEMINI_API_KEY is not configured for AI image generation.";
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: "gemini_image",
        status: "unavailable",
        errorMessage: err
      });
      if (params.allowFallbackToProcedural) return runProcedural(err);
      return {
        ok: false,
        providerUsed: "gemini_image",
        requestedProvider: requested,
        usedFallback: false,
        assetPath: "",
        publicUrl: "",
        provenance: "",
        licenseInfo: "",
        error: err
      };
    }
    if (!settings.allowPaidImageProvider || !params.explicitPaidPermission) {
      const err = "Paid AI image generation requires both Settings opt-in (allowPaidImageProvider) and explicit per-request confirmation.";
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: "gemini_image",
        status: "unavailable",
        errorMessage: err
      });
      if (params.allowFallbackToProcedural) return runProcedural(err);
      return {
        ok: false,
        providerUsed: "gemini_image",
        requestedProvider: requested,
        usedFallback: false,
        assetPath: "",
        publicUrl: "",
        provenance: "",
        licenseInfo: "",
        error: err
      };
    }
    try {
      const ai = new GoogleGenAI2({
        apiKey: geminiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } }
      });
      const prompt = [
        `Create a 16:9 widescreen frame in ${params.visualStyle.replace(/_/g, " ")} style.`,
        `Subject: ${params.scene.subjectDescription || params.scene.visualConcept}.`,
        `Environment: ${params.scene.environment || "Clean cinematic studio framing"}.`,
        `Lighting: ${params.scene.lighting || "Dramatic key light"}.`,
        `Shot type: ${params.scene.shotType || "medium"}, Composition: ${params.scene.composition || "rule of thirds"}.`,
        `Avoid text overlays, watermarks, or borders.`
      ].join(" ");
      const response = await ai.models.generateContent({
        model: "gemini-3.1-flash-lite-image",
        contents: { parts: [{ text: prompt }] },
        config: {
          imageConfig: { aspectRatio: "16:9" }
        }
      });
      let imageBytes = null;
      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.inlineData?.data) {
          imageBytes = Buffer.from(part.inlineData.data, "base64");
          break;
        }
      }
      if (!imageBytes || imageBytes.byteLength < 1024) {
        throw new Error("Gemini image model returned no inline image data.");
      }
      await writeNormalizedScenePng(imageBytes, outPath);
      const provenance = "AI-Generated Image via gemini-3.1-flash-lite-image";
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: "gemini_image",
        status: "completed",
        assetPath: publicUrl,
        estimatedCostUsd: 0.04,
        actualCostUsd: 0.04,
        provenance,
        licenseInfo: "Generated by configured Gemini API key with explicit user approval"
      });
      return {
        ok: true,
        providerUsed: "gemini_image",
        requestedProvider: requested,
        usedFallback: false,
        assetPath: outPath,
        publicUrl,
        provenance,
        licenseInfo: "Generated by configured Gemini API key with explicit user approval"
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      recordProviderRun({
        projectId: params.projectId,
        sceneId,
        provider: "gemini_image",
        status: "failed",
        errorMessage: msg
      });
      if (params.allowFallbackToProcedural) return runProcedural(msg);
      return {
        ok: false,
        providerUsed: "gemini_image",
        requestedProvider: requested,
        usedFallback: false,
        assetPath: "",
        publicUrl: "",
        provenance: "",
        licenseInfo: "",
        error: msg
      };
    }
  }
  const videoErr = "AI video clip generation (gemini-omni-1.2-flash) is gated and not active for direct static image synthesis.";
  recordProviderRun({
    projectId: params.projectId,
    sceneId,
    provider: requested,
    status: "unavailable",
    errorMessage: videoErr
  });
  if (params.allowFallbackToProcedural) return runProcedural(videoErr);
  return {
    ok: false,
    providerUsed: requested,
    requestedProvider: requested,
    usedFallback: false,
    assetPath: "",
    publicUrl: "",
    provenance: "",
    licenseInfo: "",
    error: videoErr
  };
}

// server/renderJobs.ts
import crypto6 from "node:crypto";
import fs5 from "node:fs";
var activeProjectRenders = /* @__PURE__ */ new Set();
function mapRenderJobRow(row) {
  let completedChunks = [];
  let segmentStates = [];
  let timeline = {};
  try {
    completedChunks = JSON.parse(String(row.completed_chunks_json || "[]"));
  } catch {
    completedChunks = [];
  }
  try {
    segmentStates = JSON.parse(String(row.segment_states_json || "[]"));
  } catch {
    segmentStates = [];
  }
  try {
    timeline = JSON.parse(String(row.timeline_json || "{}"));
  } catch {
    timeline = {};
  }
  return {
    id: String(row.id),
    project_id: String(row.project_id),
    status: String(row.status),
    total_segments: Number(row.total_segments || 0),
    completed_segments: Number(row.completed_segments || 0),
    failed_segment_index: Number(row.failed_segment_index ?? -1),
    current_stage: String(row.current_stage || ""),
    burn_captions: Boolean(row.burn_captions),
    ambient_bed: Boolean(row.ambient_bed),
    chunk_size: Number(row.chunk_size || 12),
    completedChunks,
    segmentStates,
    timeline,
    last_error: String(row.last_error || ""),
    cancel_requested: Boolean(row.cancel_requested),
    started_at: String(row.started_at || ""),
    completed_at: String(row.completed_at || ""),
    created_at: String(row.created_at || ""),
    updated_at: String(row.updated_at || "")
  };
}
function getRenderJob(jobId) {
  const row = db.prepare(`SELECT * FROM render_jobs WHERE id = ?`).get(jobId);
  return row ? mapRenderJobRow(row) : null;
}
function listProjectRenderJobs(projectId) {
  const rows = db.prepare(`SELECT * FROM render_jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 15`).all(projectId);
  return rows.map(mapRenderJobRow);
}
function cancelRenderJob(jobId) {
  const existing = getRenderJob(jobId);
  if (!existing) return null;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  if (existing.status === "queued" || existing.status === "planning" || existing.status === "rendering" || existing.status === "concatenating" || existing.status === "finalizing") {
    db.prepare(
      `UPDATE render_jobs SET cancel_requested = 1, current_stage = 'cancelling', updated_at = ? WHERE id = ?`
    ).run(now, jobId);
    addLog("video_render", `Cancellation requested for render job ${jobId}`, "warn", existing.project_id);
  }
  return getRenderJob(jobId);
}
function isCancelRequested(jobId) {
  const row = db.prepare(`SELECT cancel_requested FROM render_jobs WHERE id = ?`).get(jobId);
  return Boolean(row?.cancel_requested);
}
function createRenderJobRecord(params) {
  const config = normalizeProductionConfig(params.productionConfig, params.visualStyle);
  const { scenes: stableScenes } = ensureScenesHaveStableIds(params.scenes, {
    projectId: params.projectId
  });
  const timeline = buildProjectTimeline({ scenes: stableScenes, config });
  const segmentStates = stableScenes.map((s, idx) => ({
    sceneId: s.sceneId,
    sceneIndex: idx,
    sectionLabel: s.sectionLabel || `Scene ${idx + 1}`,
    status: "pending",
    segmentFilename: `seg_${s.sceneId}.mp4`,
    durationSec: 0
  }));
  const jobId = `rjob_${Date.now()}_${crypto6.randomBytes(3).toString("hex")}`;
  const now = (/* @__PURE__ */ new Date()).toISOString();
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
  return getRenderJob(jobId);
}
async function runRenderJobPipeline(jobId) {
  const initialJob = getRenderJob(jobId);
  if (!initialJob) {
    throw new Error(`Render job ${jobId} not found.`);
  }
  const projectId = initialJob.project_id;
  if (activeProjectRenders.has(projectId)) {
    throw new Error("Another render job is already active for this project.");
  }
  activeProjectRenders.add(projectId);
  const startedAt = initialJob.started_at || (/* @__PURE__ */ new Date()).toISOString();
  const updateJob = (patch) => {
    const sets = ["updated_at = ?"];
    const vals = [(/* @__PURE__ */ new Date()).toISOString()];
    if (patch.status !== void 0) {
      sets.push("status = ?");
      vals.push(patch.status);
    }
    if (patch.completed_segments !== void 0) {
      sets.push("completed_segments = ?");
      vals.push(patch.completed_segments);
    }
    if (patch.failed_segment_index !== void 0) {
      sets.push("failed_segment_index = ?");
      vals.push(patch.failed_segment_index);
    }
    if (patch.current_stage !== void 0) {
      sets.push("current_stage = ?");
      vals.push(patch.current_stage);
    }
    if (patch.completedChunks !== void 0) {
      sets.push("completed_chunks_json = ?");
      vals.push(JSON.stringify(patch.completedChunks));
    }
    if (patch.segmentStates !== void 0) {
      sets.push("segment_states_json = ?");
      vals.push(JSON.stringify(patch.segmentStates));
    }
    if (patch.timeline !== void 0) {
      sets.push("timeline_json = ?");
      vals.push(JSON.stringify(patch.timeline));
    }
    if (patch.last_error !== void 0) {
      sets.push("last_error = ?");
      vals.push(patch.last_error);
    }
    if (patch.completed_at !== void 0) {
      sets.push("completed_at = ?");
      vals.push(patch.completed_at);
    }
    vals.push(jobId);
    db.prepare(`UPDATE render_jobs SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
  };
  try {
    db.prepare(`UPDATE render_jobs SET status = 'planning', started_at = ?, last_error = '', updated_at = ? WHERE id = ?`).run(
      startedAt,
      (/* @__PURE__ */ new Date()).toISOString(),
      jobId
    );
    const project = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(projectId);
    if (!project) {
      throw new Error("Project not found.");
    }
    const rawScenes = JSON.parse(String(project.script_json || "[]"));
    if (!rawScenes.length) {
      throw new Error("Project has no script scenes to render.");
    }
    const { scenes: stableScenes } = ensureScenesHaveStableIds(rawScenes, { projectId });
    let prodConfigRaw = {};
    try {
      prodConfigRaw = JSON.parse(String(project.production_config_json || "{}"));
    } catch {
      prodConfigRaw = {};
    }
    const config = normalizeProductionConfig(
      prodConfigRaw,
      String(project.visual_style || "cinematic_documentary")
    );
    const measuredAudioDurationsSec = {};
    for (let i = 0; i < stableScenes.length; i++) {
      const scene = stableScenes[i];
      const { filePath: wavPath } = resolveSceneAssetFile(projectId, scene, "wav");
      const check = await validateWavAudio(wavPath);
      if (!check.valid) {
        throw new Error(
          `Scene ${i + 1} audio invalid: ${check.reason || "Generate voiceovers before rendering."}`
        );
      }
      const pausePad = Math.min(
        0.8,
        Math.max(0.25, (config.audioMixConfig.sentencePauseMs || 200) / 1e3 + 0.2)
      );
      measuredAudioDurationsSec[scene.sceneId] = Number(
        (Math.max(1.5, check.durationSec) + pausePad).toFixed(2)
      );
    }
    const timeline = buildProjectTimeline({
      scenes: stableScenes,
      config,
      measuredAudioDurationsSec
    });
    writeSubtitleExports(projectId, timeline, config);
    const priorStatesMap = new Map(
      (initialJob.segmentStates || []).map((st) => [st.sceneId, st])
    );
    const segmentStates = stableScenes.map((s, idx) => {
      const prev = priorStatesMap.get(s.sceneId);
      return {
        sceneId: s.sceneId,
        sceneIndex: idx,
        sectionLabel: s.sectionLabel || `Scene ${idx + 1}`,
        status: prev?.status === "completed" ? "completed" : "pending",
        segmentFilename: `seg_${s.sceneId}.mp4`,
        durationSec: prev?.durationSec || 0
      };
    });
    updateJob({
      status: "rendering",
      current_stage: "rendering_segments",
      segmentStates,
      timeline
    });
    const channelRow = db.prepare(`SELECT channel_title FROM youtube_accounts LIMIT 1`).get();
    const segmentFilenamesToConcat = [];
    if (config.introCard) {
      segmentFilenamesToConcat.push(
        await renderIntroOrOutroSegment({
          projectId,
          mode: "intro",
          title: String(project.title),
          subtitle: stableScenes[0]?.sectionLabel || "Feature Presentation",
          channelTitle: channelRow?.channel_title,
          durationSec: config.introDurationSec,
          config
        })
      );
    }
    const assetStamp = Date.now();
    const updatedScenes = [...stableScenes];
    let completedCount = 0;
    for (let i = 0; i < stableScenes.length; i++) {
      if (isCancelRequested(jobId)) {
        updateJob({
          status: "cancelled",
          current_stage: "cancelled",
          completed_segments: completedCount,
          segmentStates,
          last_error: "Render cancelled by user. Completed segments remain saved on disk."
        });
        return getRenderJob(jobId);
      }
      const scene = stableScenes[i];
      const segState = segmentStates[i];
      const segFile = resolveSafeProjectFile(projectId, segState.segmentFilename);
      let alreadyValid = false;
      if (segState.status === "completed" && fs5.existsSync(segFile)) {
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
        const { filename: audioFilename } = resolveSceneAssetFile(projectId, scene, "wav");
        const { filename: imageFilename } = resolveSceneAssetFile(projectId, scene, "png");
        updatedScenes[i] = {
          ...scene,
          sceneIndex: i,
          audioPath: `/api/projects/${projectId}/assets/${audioFilename}?v=${assetStamp}`,
          imagePath: `/api/projects/${projectId}/assets/${imageFilename}?v=${assetStamp}`,
          durationSec: segState.durationSec,
          voiceStatus: "ready"
        };
        segmentFilenamesToConcat.push(segState.segmentFilename);
        updateJob({
          completed_segments: completedCount,
          current_stage: `verified_segment_${i + 1}_of_${stableScenes.length}`,
          segmentStates
        });
        continue;
      }
      segState.status = "rendering";
      segState.error = void 0;
      updateJob({
        current_stage: `rendering_scene_${i + 1}_of_${stableScenes.length}`,
        segmentStates
      });
      try {
        const rendered = await renderSingleSceneSegment({
          projectId,
          videoTitle: String(project.title),
          totalScenes: stableScenes.length,
          scene,
          segmentPlan: timeline.segments[i],
          config
        });
        segState.status = "completed";
        segState.durationSec = rendered.durationSec;
        completedCount++;
        segmentFilenamesToConcat.push(rendered.segmentFilename);
        updatedScenes[i] = {
          ...scene,
          sceneIndex: i,
          audioPath: `/api/projects/${projectId}/assets/${rendered.audioFilename}?v=${assetStamp}`,
          imagePath: `/api/projects/${projectId}/assets/${rendered.imageFilename}?v=${assetStamp}`,
          durationSec: rendered.durationSec,
          voiceStatus: "ready",
          voiceError: void 0
        };
        updateJob({
          completed_segments: completedCount,
          segmentStates
        });
      } catch (segErr) {
        const msg = segErr instanceof Error ? segErr.message : String(segErr);
        segState.status = "failed";
        segState.error = msg;
        updateJob({
          status: "failed",
          failed_segment_index: i,
          completed_segments: completedCount,
          current_stage: `failed_at_scene_${i + 1}`,
          segmentStates,
          last_error: msg
        });
        addLog("video_render", `Render job ${jobId} failed on scene ${i + 1}: ${msg}`, "error", projectId);
        return getRenderJob(jobId);
      }
    }
    if (isCancelRequested(jobId)) {
      updateJob({
        status: "cancelled",
        current_stage: "cancelled",
        completed_segments: completedCount,
        segmentStates,
        last_error: "Render cancelled before final master concatenation."
      });
      return getRenderJob(jobId);
    }
    if (config.outroCard) {
      segmentFilenamesToConcat.push(
        await renderIntroOrOutroSegment({
          projectId,
          mode: "outro",
          title: "Thanks for Watching",
          subtitle: String(project.title),
          channelTitle: channelRow?.channel_title,
          durationSec: config.outroDurationSec,
          config
        })
      );
    }
    updateJob({
      status: "concatenating",
      current_stage: "chunked_concat_and_audio_mix"
    });
    const customAudioPath = String(project.custom_audio_path || "").trim();
    const customAudioFilename = customAudioPath ? customAudioPath.split(/[?#]/)[0].split("/").pop() : void 0;
    const master = await concatenateChunksAndMaster({
      projectId,
      segmentFilenames: segmentFilenamesToConcat,
      chunkSize: config.chunkSize,
      burnCaptions: initialJob.burn_captions,
      ambientBed: initialJob.ambient_bed,
      customAudioFilename,
      config,
      totalDurationEstimateSec: timeline.totalDurationSec
    });
    updateJob({
      status: "finalizing",
      current_stage: "running_quality_assurance",
      completedChunks: timeline.chunks.map((c) => c.chunkIndex)
    });
    let seo = {};
    try {
      seo = JSON.parse(String(project.seo_json || "{}"));
    } catch {
      seo = {};
    }
    const thumbPath = String(project.thumbnail_path || "");
    const thumbFilename = thumbPath ? thumbPath.split(/[?#]/)[0].split("/").pop() || "" : "";
    const qa = await validateVideoQuality({
      projectId,
      seo,
      thumbnailFilename: thumbFilename,
      sceneCount: updatedScenes.length,
      scenes: updatedScenes,
      expectedTimelineDurationSec: timeline.totalDurationSec
    });
    const nextStatus = qa.passed ? "ready_for_approval" : "qa_attention";
    const chapters = timeline.segments.map((seg, idx) => ({
      timestamp: formatTimestamp(seg.startSec),
      label: updatedScenes[idx]?.sectionLabel || `Part ${idx + 1}`
    }));
    if (seo.description && !seo.description.includes("00:00") && chapters.length > 0) {
      const chapterBlock = chapters.map((c) => `${c.timestamp} ${c.label}`).join("\n");
      seo.description = `${seo.description.trim()}

Chapters:
${chapterBlock}`;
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
      (/* @__PURE__ */ new Date()).toISOString(),
      projectId
    );
    updateJob({
      status: "completed",
      completed_segments: stableScenes.length,
      failed_segment_index: -1,
      current_stage: "completed",
      segmentStates,
      timeline,
      last_error: "",
      completed_at: (/* @__PURE__ */ new Date()).toISOString()
    });
    addLog(
      "video_render",
      `Render job ${jobId} completed (${master.durationSec.toFixed(1)}s, QA: ${qa.passed ? "PASS" : "NEEDS REVIEW"})`,
      qa.passed ? "success" : "warn",
      projectId
    );
    return getRenderJob(jobId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    updateJob({
      status: "failed",
      current_stage: "failed",
      last_error: msg
    });
    addLog("video_render", `Render job ${jobId} failed: ${msg}`, "error", projectId);
    return getRenderJob(jobId);
  } finally {
    activeProjectRenders.delete(projectId);
  }
}
function startBackgroundRenderJob(jobId) {
  setImmediate(() => {
    void runRenderJobPipeline(jobId).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      addLog("video_render", `Background render job ${jobId} crashed: ${msg}`, "error");
    });
  });
}

// server/youtube.ts
import crypto7 from "node:crypto";
import fs6 from "node:fs";
import path3 from "node:path";
var YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/youtube.force-ssl",
  "https://www.googleapis.com/auth/yt-analytics.readonly"
];
var oauthStates = /* @__PURE__ */ new Map();
var activeUploadJobs = /* @__PURE__ */ new Set();
var UploadConflictError = class extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 409;
    this.name = "UploadConflictError";
  }
};
function isUploadActive(jobId) {
  return activeUploadJobs.has(jobId);
}
function extractAssetFilenameFromUrlPath(assetPath) {
  const withoutQueryOrHash = String(assetPath ?? "").split(/[?#]/)[0].trim();
  if (!withoutQueryOrHash) {
    throw new Error("Empty asset path.");
  }
  const normalizedSegments = withoutQueryOrHash.replace(/\\/g, "/").split("/").filter(Boolean);
  const lastSegment = normalizedSegments[normalizedSegments.length - 1] ?? "";
  if (!lastSegment || lastSegment === "." || lastSegment === ".." || !/^[a-zA-Z0-9._-]+$/.test(lastSegment)) {
    throw new Error(`Invalid asset filename in path: ${assetPath}`);
  }
  return lastSegment;
}
function resolveProjectThumbnailFile(projectId, thumbnailPath) {
  const thumbName = extractAssetFilenameFromUrlPath(thumbnailPath);
  const resolved = resolveSafeProjectFile(projectId, thumbName);
  if (!fs6.existsSync(resolved)) {
    throw new Error(`Resolved thumbnail file does not exist on disk: ${thumbName}`);
  }
  return resolved;
}
function isYouTubeOAuthConfigured() {
  const clientId = process.env.YOUTUBE_CLIENT_ID?.trim();
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET?.trim();
  return Boolean(clientId && clientSecret);
}
function getAppBaseUrl(requestOrigin) {
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl && envUrl !== "MY_APP_URL" && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/+$/, "");
  }
  if (requestOrigin && /^https?:\/\//i.test(requestOrigin)) {
    return requestOrigin.replace(/\/+$/, "");
  }
  return "http://localhost:3000";
}
function normalizeOrigin(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}
function getOAuthCallbackUrls(requestOrigin) {
  const base = getAppBaseUrl(requestOrigin);
  return {
    activeRedirectUri: `${base}/auth/youtube/callback`,
    devUrl: `${base}/auth/youtube/callback`,
    sharedUrl: process.env.SHARED_APP_URL ? `${process.env.SHARED_APP_URL.replace(/\/+$/, "")}/auth/youtube/callback` : null
  };
}
function createYouTubeAuthUrl(requestOrigin, openerOriginOverride) {
  const clientId = process.env.YOUTUBE_CLIENT_ID?.trim();
  if (!clientId) {
    throw new Error(
      "YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET are not configured in environment secrets."
    );
  }
  if (!isTokenEncryptionConfigured()) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY must be configured (at least 16 characters) before connecting YouTube OAuth so tokens are encrypted at rest."
    );
  }
  const now = Date.now();
  for (const [key, val] of oauthStates.entries()) {
    if (now - val.createdAt > 10 * 60 * 1e3) oauthStates.delete(key);
  }
  const { activeRedirectUri } = getOAuthCallbackUrls(requestOrigin);
  const openerOrigin = (openerOriginOverride ? normalizeOrigin(openerOriginOverride) : null) || (requestOrigin ? normalizeOrigin(requestOrigin) : null) || normalizeOrigin(activeRedirectUri) || "http://localhost:3000";
  const state = crypto7.randomBytes(24).toString("hex");
  oauthStates.set(state, { createdAt: now, redirectUri: activeRedirectUri, openerOrigin });
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: activeRedirectUri,
    response_type: "code",
    scope: YOUTUBE_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}
function consumeOAuthStateOrigin(state) {
  if (!state) return null;
  const entry = oauthStates.get(state);
  if (!entry) return null;
  oauthStates.delete(state);
  return entry.openerOrigin;
}
async function handleYouTubeOAuthCallback(code, state) {
  const stateEntry = oauthStates.get(state);
  if (!stateEntry) {
    throw new Error("Invalid or expired OAuth state parameter.");
  }
  oauthStates.delete(state);
  if (!isTokenEncryptionConfigured()) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY is required on the server to encrypt YouTube OAuth tokens."
    );
  }
  const clientId = process.env.YOUTUBE_CLIENT_ID?.trim();
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error("YouTube OAuth client credentials are missing on the server.");
  }
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: stateEntry.redirectUri,
      grant_type: "authorization_code"
    })
  });
  const tokenData = await tokenRes.json();
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(
      tokenData.error_description || tokenData.error || "Failed to exchange OAuth authorization code."
    );
  }
  const chanRes = await fetch(
    "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true",
    {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    }
  );
  recordQuotaUsage("channels.list", 1);
  const chanData = await chanRes.json();
  if (!chanRes.ok || !chanData.items?.length) {
    throw new Error(
      chanData.error?.message || "No YouTube channel found for this Google account. Create a YouTube channel first."
    );
  }
  const ch = chanData.items[0];
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const expiryMs = Date.now() + Number(tokenData.expires_in ?? 3600) * 1e3;
  const existing = db.prepare(`SELECT refresh_token FROM youtube_accounts WHERE id = 'primary'`).get();
  let plaintextRefresh = tokenData.refresh_token || "";
  if (!plaintextRefresh && existing?.refresh_token) {
    try {
      plaintextRefresh = decryptToken(existing.refresh_token).plaintext;
    } catch {
      plaintextRefresh = "";
    }
  }
  const encryptedAccess = encryptToken(tokenData.access_token);
  const encryptedRefresh = plaintextRefresh ? encryptToken(plaintextRefresh) : "";
  db.prepare(
    `INSERT INTO youtube_accounts (
      id, channel_id, channel_title, channel_handle, channel_thumbnail,
      subscriber_count, video_count, view_count, access_token, refresh_token,
      token_expiry, scopes, updated_at
    ) VALUES ('primary', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      channel_id = excluded.channel_id,
      channel_title = excluded.channel_title,
      channel_handle = excluded.channel_handle,
      channel_thumbnail = excluded.channel_thumbnail,
      subscriber_count = excluded.subscriber_count,
      video_count = excluded.video_count,
      view_count = excluded.view_count,
      access_token = excluded.access_token,
      refresh_token = CASE WHEN excluded.refresh_token != '' THEN excluded.refresh_token ELSE youtube_accounts.refresh_token END,
      token_expiry = excluded.token_expiry,
      scopes = excluded.scopes,
      updated_at = excluded.updated_at`
  ).run(
    ch.id,
    ch.snippet?.title ?? "YouTube Channel",
    ch.snippet?.customUrl ?? "",
    ch.snippet?.thumbnails?.medium?.url ?? ch.snippet?.thumbnails?.default?.url ?? "",
    Number(ch.statistics?.subscriberCount ?? 0),
    Number(ch.statistics?.videoCount ?? 0),
    Number(ch.statistics?.viewCount ?? 0),
    encryptedAccess,
    encryptedRefresh,
    expiryMs,
    tokenData.scope ?? YOUTUBE_SCOPES.join(" "),
    nowIso
  );
  addLog("youtube_oauth", `Connected YouTube channel with encrypted OAuth tokens: ${ch.snippet?.title ?? ch.id}`, "success");
  return {
    channelId: ch.id,
    channelTitle: ch.snippet?.title ?? "YouTube Channel",
    targetOrigin: stateEntry.openerOrigin
  };
}
function getConnectedChannelSummary() {
  const row = db.prepare(
    `SELECT channel_id, channel_title, channel_handle, channel_thumbnail,
              subscriber_count, video_count, view_count, access_token, refresh_token,
              token_expiry, scopes, updated_at
       FROM youtube_accounts WHERE id = 'primary'`
  ).get();
  if (!row) return null;
  let needsReconnect = false;
  let tokenError;
  const tokenEncrypted = isTokenEncrypted(row.access_token) && (!row.refresh_token || isTokenEncrypted(row.refresh_token));
  try {
    if (row.access_token) decryptToken(row.access_token);
    if (row.refresh_token) decryptToken(row.refresh_token);
  } catch (err) {
    needsReconnect = true;
    tokenError = err instanceof Error ? err.message : "Unable to decrypt stored OAuth tokens.";
  }
  return {
    channel_id: row.channel_id,
    channel_title: row.channel_title,
    channel_handle: row.channel_handle,
    channel_thumbnail: row.channel_thumbnail,
    subscriber_count: row.subscriber_count,
    video_count: row.video_count,
    view_count: row.view_count,
    token_expiry: row.token_expiry,
    scopes: row.scopes,
    updated_at: row.updated_at,
    tokenEncrypted,
    needsReconnect,
    tokenError
  };
}
function disconnectYouTubeChannel() {
  db.prepare(`DELETE FROM youtube_accounts WHERE id = 'primary'`).run();
  addLog("youtube_oauth", "Disconnected YouTube channel", "info");
}
async function getValidAccessToken() {
  const row = db.prepare(`SELECT access_token, refresh_token, token_expiry FROM youtube_accounts WHERE id = 'primary'`).get();
  if (!row) {
    throw new Error("No YouTube channel connected. Connect your YouTube account first.");
  }
  const decAccess = decryptToken(row.access_token);
  const decRefresh = decryptToken(row.refresh_token);
  if (isTokenEncryptionConfigured() && (decAccess.wasLegacyPlaintext || decAccess.usedPreviousKey || decRefresh.plaintext && (decRefresh.wasLegacyPlaintext || decRefresh.usedPreviousKey))) {
    db.prepare(
      `UPDATE youtube_accounts SET access_token = ?, refresh_token = ?, updated_at = ? WHERE id = 'primary'`
    ).run(
      encryptToken(decAccess.plaintext),
      decRefresh.plaintext ? encryptToken(decRefresh.plaintext) : "",
      (/* @__PURE__ */ new Date()).toISOString()
    );
  }
  if (Date.now() < row.token_expiry - 5 * 60 * 1e3) {
    return decAccess.plaintext;
  }
  if (!decRefresh.plaintext) {
    throw new Error("YouTube access token expired and no refresh token is stored. Please reconnect.");
  }
  const clientId = process.env.YOUTUBE_CLIENT_ID?.trim();
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error("YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET missing for token refresh.");
  }
  const refreshRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: decRefresh.plaintext,
      grant_type: "refresh_token"
    })
  });
  const data = await refreshRes.json();
  if (!refreshRes.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || "Failed to refresh YouTube access token.");
  }
  const newExpiry = Date.now() + Number(data.expires_in ?? 3600) * 1e3;
  const storedAccess = isTokenEncryptionConfigured() ? encryptToken(data.access_token) : data.access_token;
  db.prepare(
    `UPDATE youtube_accounts SET access_token = ?, token_expiry = ?, updated_at = ? WHERE id = 'primary'`
  ).run(storedAccess, newExpiry, (/* @__PURE__ */ new Date()).toISOString());
  addLog("youtube_oauth", "Refreshed YouTube OAuth access token automatically", "info");
  return data.access_token;
}
async function refreshChannelStats() {
  const token = await getValidAccessToken();
  const res = await fetch(
    "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true",
    { headers: { Authorization: `Bearer ${token}` } }
  );
  recordQuotaUsage("channels.list", 1);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`YouTube channels.list failed (${res.status}): ${text}`);
  }
  const data = await res.json();
  const ch = data.items?.[0];
  if (ch) {
    db.prepare(
      `UPDATE youtube_accounts SET
        channel_title = ?, channel_handle = ?, channel_thumbnail = ?,
        subscriber_count = ?, video_count = ?, view_count = ?, updated_at = ?
       WHERE id = 'primary'`
    ).run(
      ch.snippet?.title ?? "YouTube Channel",
      ch.snippet?.customUrl ?? "",
      ch.snippet?.thumbnails?.medium?.url ?? "",
      Number(ch.statistics?.subscriberCount ?? 0),
      Number(ch.statistics?.videoCount ?? 0),
      Number(ch.statistics?.viewCount ?? 0),
      (/* @__PURE__ */ new Date()).toISOString()
    );
  }
  return getConnectedChannelSummary();
}
async function uploadThumbnailToYouTube(videoId, thumbnailFilePath) {
  const cleanFilePath = path3.resolve(thumbnailFilePath);
  if (!fs6.existsSync(cleanFilePath)) {
    throw new Error(`Thumbnail file not found for YouTube upload: ${path3.basename(cleanFilePath)}`);
  }
  const token = await getValidAccessToken();
  const bytes = fs6.readFileSync(cleanFilePath);
  const lower = cleanFilePath.toLowerCase();
  const contentType = lower.endsWith(".jpg") || lower.endsWith(".jpeg") ? "image/jpeg" : "image/png";
  const res = await fetch(
    `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": contentType,
        "Content-Length": String(bytes.byteLength)
      },
      body: bytes
    }
  );
  recordQuotaUsage("thumbnails.set", 50);
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`YouTube thumbnail upload failed (${res.status}): ${errText}`);
  }
  return {
    uploaded: true,
    filePath: cleanFilePath,
    bytes: bytes.byteLength,
    contentType
  };
}
async function runResumableUpload(jobId) {
  if (activeUploadJobs.has(jobId)) {
    throw new UploadConflictError(`Upload job ${jobId} is already running.`);
  }
  activeUploadJobs.add(jobId);
  let claimedProjectId = "";
  try {
    const claim = withTransaction((trx) => {
      const job2 = trx.prepare(`SELECT * FROM upload_jobs WHERE id = ?`).get(jobId);
      if (!job2) {
        throw new Error("Upload job not found");
      }
      if (job2.status === "uploading") {
        throw new UploadConflictError(`Upload job ${jobId} is already in progress.`);
      }
      if (job2.youtube_video_id && (job2.status === "uploaded" || job2.status === "published" || job2.status === "scheduled")) {
        throw new UploadConflictError(
          `Duplicate upload blocked: video already uploaded as ${job2.youtube_video_id}`
        );
      }
      const project2 = trx.prepare(`SELECT * FROM projects WHERE id = ?`).get(job2.project_id);
      if (!project2) throw new Error("Project not found");
      if (project2.approved_for_upload !== 1) {
        throw new Error("Upload blocked: explicit user approval of preview is required first.");
      }
      const qa = JSON.parse(project2.qa_json || "{}");
      if (!qa.passed) {
        throw new Error("Upload blocked: video must pass quality validation first.");
      }
      if (job2.visibility !== "private" && job2.visibility !== "unlisted") {
        throw new Error("Initial upload must be Private or Unlisted. Publishing requires separate approval.");
      }
      const quota = getQuotaStatus();
      if (quota.remaining < 1650 && !job2.resumable_session_uri) {
        throw new Error(
          `Insufficient daily YouTube API quota (${quota.remaining} units left; upload requires 1,650 units).`
        );
      }
      const masterFile2 = resolveSafeProjectFile(project2.id, "master.mp4");
      if (!fs6.existsSync(masterFile2)) {
        throw new Error("Master MP4 file does not exist.");
      }
      const totalBytes2 = fs6.statSync(masterFile2).size;
      const seo2 = JSON.parse(project2.seo_json || "{}");
      const updateRes = trx.prepare(
        `UPDATE upload_jobs SET status = 'uploading', total_bytes = ?, last_error = '', updated_at = ?
           WHERE id = ? AND status != 'uploading'`
      ).run(totalBytes2, (/* @__PURE__ */ new Date()).toISOString(), jobId);
      if (updateRes.changes !== 1) {
        throw new UploadConflictError(`Upload job ${jobId} could not be claimed exclusively.`);
      }
      return { job: job2, project: project2, masterFile: masterFile2, totalBytes: totalBytes2, seo: seo2 };
    });
    const { job, project, masterFile, totalBytes, seo } = claim;
    claimedProjectId = project.id;
    try {
      const token = await getValidAccessToken();
      let sessionUri = job.resumable_session_uri;
      let startOffset = 0;
      if (!sessionUri) {
        const initRes = await fetch(
          "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json; charset=UTF-8",
              "X-Upload-Content-Length": String(totalBytes),
              "X-Upload-Content-Type": "video/mp4"
            },
            body: JSON.stringify({
              snippet: {
                title: (seo.title || project.title).slice(0, 100),
                description: seo.description || project.title,
                tags: seo.tags || [],
                categoryId: seo.categoryId || "28",
                defaultLanguage: seo.defaultLanguage || "en"
              },
              status: {
                privacyStatus: job.visibility,
                selfDeclaredMadeForKids: false
              }
            })
          }
        );
        recordQuotaUsage("videos.insert", 1600);
        if (!initRes.ok) {
          const errBody = await initRes.text();
          throw new Error(`YouTube resumable upload init failed (${initRes.status}): ${errBody}`);
        }
        const location = initRes.headers.get("location");
        if (!location) {
          throw new Error("YouTube did not return a resumable upload session URI.");
        }
        sessionUri = location;
        db.prepare(`UPDATE upload_jobs SET resumable_session_uri = ?, updated_at = ? WHERE id = ?`).run(
          sessionUri,
          (/* @__PURE__ */ new Date()).toISOString(),
          jobId
        );
        addLog(
          "youtube_upload",
          `Initiated resumable upload session (${(totalBytes / 1024 / 1024).toFixed(2)} MB)`,
          "info",
          project.id
        );
      } else {
        const probeRes = await fetch(sessionUri, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Range": `bytes */${totalBytes}`,
            "Content-Length": "0"
          }
        });
        if (probeRes.status === 308) {
          const range = probeRes.headers.get("range");
          if (range) {
            const match = range.match(/bytes=0-(\d+)/);
            if (match) startOffset = Number(match[1]) + 1;
          }
        } else if (probeRes.status === 200 || probeRes.status === 201) {
          const doneJson = await probeRes.json();
          db.prepare(
            `UPDATE upload_jobs SET youtube_video_id = ?, bytes_uploaded = ?, status = 'uploaded', updated_at = ? WHERE id = ?`
          ).run(doneJson.id, totalBytes, (/* @__PURE__ */ new Date()).toISOString(), jobId);
          return;
        }
      }
      const CHUNK_SIZE = 4 * 1024 * 1024;
      const fd = fs6.openSync(masterFile, "r");
      let uploadedVideoId = "";
      try {
        while (startOffset < totalBytes) {
          const end = Math.min(totalBytes - 1, startOffset + CHUNK_SIZE - 1);
          const chunkLen = end - startOffset + 1;
          const buffer = Buffer.allocUnsafe(chunkLen);
          fs6.readSync(fd, buffer, 0, chunkLen, startOffset);
          const freshToken = await getValidAccessToken();
          const chunkRes = await fetch(sessionUri, {
            method: "PUT",
            headers: {
              Authorization: `Bearer ${freshToken}`,
              "Content-Type": "video/mp4",
              "Content-Length": String(chunkLen),
              "Content-Range": `bytes ${startOffset}-${end}/${totalBytes}`
            },
            body: buffer
          });
          if (chunkRes.status === 308) {
            const range = chunkRes.headers.get("range");
            if (range) {
              const m = range.match(/bytes=0-(\d+)/);
              startOffset = m ? Number(m[1]) + 1 : end + 1;
            } else {
              startOffset = end + 1;
            }
            db.prepare(`UPDATE upload_jobs SET bytes_uploaded = ?, updated_at = ? WHERE id = ?`).run(
              startOffset,
              (/* @__PURE__ */ new Date()).toISOString(),
              jobId
            );
          } else if (chunkRes.status === 200 || chunkRes.status === 201) {
            const videoJson = await chunkRes.json();
            uploadedVideoId = videoJson.id;
            startOffset = totalBytes;
            db.prepare(
              `UPDATE upload_jobs SET youtube_video_id = ?, bytes_uploaded = ?, status = 'uploaded', updated_at = ? WHERE id = ?`
            ).run(uploadedVideoId, totalBytes, (/* @__PURE__ */ new Date()).toISOString(), jobId);
            break;
          } else {
            const errText = await chunkRes.text();
            throw new Error(`Chunk upload failed (${chunkRes.status}): ${errText}`);
          }
        }
      } finally {
        fs6.closeSync(fd);
      }
      if (uploadedVideoId) {
        addLog(
          "youtube_upload",
          `Video uploaded to YouTube as ${job.visibility} (ID: ${uploadedVideoId})`,
          "success",
          project.id
        );
        if (project.thumbnail_path) {
          try {
            const thumbFile = resolveProjectThumbnailFile(project.id, project.thumbnail_path);
            const thumbResult = await uploadThumbnailToYouTube(uploadedVideoId, thumbFile);
            db.prepare(`UPDATE upload_jobs SET thumbnail_uploaded = 1, updated_at = ? WHERE id = ?`).run(
              (/* @__PURE__ */ new Date()).toISOString(),
              jobId
            );
            addLog(
              "youtube_upload",
              `Custom thumbnail uploaded (${path3.basename(thumbResult.filePath)}, ${thumbResult.bytes} bytes) on YouTube video ${uploadedVideoId}`,
              "success",
              project.id
            );
          } catch (thumbErr) {
            const msg = thumbErr instanceof Error ? thumbErr.message : String(thumbErr);
            db.prepare(
              `UPDATE upload_jobs SET thumbnail_uploaded = 0, last_error = ?, updated_at = ? WHERE id = ?`
            ).run(`Video uploaded (${uploadedVideoId}), thumbnail failed: ${msg}`, (/* @__PURE__ */ new Date()).toISOString(), jobId);
            addLog("youtube_upload", `Thumbnail upload failed for ${uploadedVideoId}: ${msg}`, "error", project.id);
          }
        } else {
          addLog("youtube_upload", `Project has no thumbnail_path configured for ${uploadedVideoId}`, "warn", project.id);
        }
        db.prepare(`UPDATE projects SET status = 'uploaded', updated_at = ? WHERE id = ?`).run(
          (/* @__PURE__ */ new Date()).toISOString(),
          project.id
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      db.prepare(
        `UPDATE upload_jobs SET status = 'failed', retry_count = retry_count + 1, last_error = ?, updated_at = ? WHERE id = ?`
      ).run(msg, (/* @__PURE__ */ new Date()).toISOString(), jobId);
      addLog("youtube_upload", `Upload error: ${msg}`, "error", claimedProjectId);
      throw err;
    }
  } finally {
    activeUploadJobs.delete(jobId);
  }
}
async function publishOrScheduleYouTubeVideo(jobId, params) {
  if (!params.explicitPublishApproval) {
    throw new Error("Explicit separate approval is required before publishing or scheduling.");
  }
  const job = db.prepare(`SELECT * FROM upload_jobs WHERE id = ?`).get(jobId);
  if (!job || !job.youtube_video_id) {
    throw new Error("Video must be uploaded to YouTube first before publishing or scheduling.");
  }
  const token = await getValidAccessToken();
  const isScheduled = Boolean(params.publishAt);
  if (isScheduled) {
    const dt = new Date(params.publishAt);
    if (Number.isNaN(dt.getTime()) || dt.getTime() <= Date.now() + 6e4) {
      throw new Error("Scheduled publish time must be a valid future ISO timestamp.");
    }
  }
  const statusPayload = {
    privacyStatus: isScheduled ? "private" : params.visibility,
    selfDeclaredMadeForKids: false
  };
  if (isScheduled && params.publishAt) {
    statusPayload.publishAt = new Date(params.publishAt).toISOString();
  }
  const res = await fetch("https://www.googleapis.com/youtube/v3/videos?part=status", {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      id: job.youtube_video_id,
      status: statusPayload
    })
  });
  recordQuotaUsage("videos.update", 50);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`YouTube videos.update failed (${res.status}): ${text}`);
  }
  const newStatus = isScheduled ? "scheduled" : params.visibility === "public" ? "published" : "uploaded";
  const storedVis = isScheduled ? "scheduled" : params.visibility;
  const storedPublishAt = isScheduled && params.publishAt ? new Date(params.publishAt).toISOString() : "";
  db.prepare(
    `UPDATE upload_jobs SET visibility = ?, publish_at = ?, publish_approved = 1, status = ?, updated_at = ? WHERE id = ?`
  ).run(storedVis, storedPublishAt, newStatus, (/* @__PURE__ */ new Date()).toISOString(), jobId);
  db.prepare(`UPDATE projects SET status = ?, updated_at = ? WHERE id = ?`).run(
    newStatus,
    (/* @__PURE__ */ new Date()).toISOString(),
    job.project_id
  );
  addLog(
    "youtube_publish",
    isScheduled ? `Scheduled YouTube video ${job.youtube_video_id} for ${storedPublishAt}` : `Updated YouTube video ${job.youtube_video_id} visibility to ${params.visibility}`,
    "success",
    job.project_id
  );
  return {
    youtubeVideoId: job.youtube_video_id,
    status: newStatus,
    visibility: storedVis,
    publishAt: storedPublishAt
  };
}
async function fetchYouTubeAnalytics(days = 28) {
  const channel = getConnectedChannelSummary();
  if (!channel) {
    return { connected: false, channel: null, daily: [], recentVideos: [] };
  }
  const token = await getValidAccessToken();
  const endDate = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - days * 86400 * 1e3).toISOString().slice(0, 10);
  let daily = [];
  try {
    const analyticsUrl = new URL("https://youtubeanalytics.googleapis.com/v2/reports");
    analyticsUrl.searchParams.set("ids", "channel==MINE");
    analyticsUrl.searchParams.set("startDate", startDate);
    analyticsUrl.searchParams.set("endDate", endDate);
    analyticsUrl.searchParams.set(
      "metrics",
      "views,estimatedMinutesWatched,averageViewDuration,likes,comments,subscribersGained"
    );
    analyticsUrl.searchParams.set("dimensions", "day");
    analyticsUrl.searchParams.set("sort", "day");
    const aRes = await fetch(analyticsUrl.toString(), {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (aRes.ok) {
      const aData = await aRes.json();
      daily = (aData.rows ?? []).map((r) => ({
        date: r[0],
        views: r[1] ?? 0,
        estimatedMinutesWatched: r[2] ?? 0,
        averageViewDuration: r[3] ?? 0,
        likes: r[4] ?? 0,
        comments: r[5] ?? 0,
        subscribersGained: r[6] ?? 0
      }));
    }
  } catch {
  }
  let recentVideos = [];
  const chRes = await fetch(
    "https://www.googleapis.com/youtube/v3/channels?part=contentDetails&mine=true",
    { headers: { Authorization: `Bearer ${token}` } }
  );
  recordQuotaUsage("channels.list", 1);
  if (chRes.ok) {
    const chJson = await chRes.json();
    const uploadsPlaylistId = chJson.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (uploadsPlaylistId) {
      const plRes = await fetch(
        `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&maxResults=12&playlistId=${encodeURIComponent(uploadsPlaylistId)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      recordQuotaUsage("playlistItems.list", 1);
      if (plRes.ok) {
        const plJson = await plRes.json();
        const ids = (plJson.items ?? []).map((i) => i.contentDetails?.videoId).filter((id) => Boolean(id));
        if (ids.length) {
          const vRes = await fetch(
            `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,status&id=${encodeURIComponent(ids.join(","))}`,
            { headers: { Authorization: `Bearer ${token}` } }
          );
          recordQuotaUsage("videos.list", 1);
          if (vRes.ok) {
            const vJson = await vRes.json();
            recentVideos = (vJson.items ?? []).map((v) => ({
              videoId: v.id,
              title: v.snippet?.title ?? "Untitled",
              publishedAt: v.snippet?.publishedAt ?? "",
              thumbnailUrl: v.snippet?.thumbnails?.medium?.url ?? "",
              privacyStatus: v.status?.privacyStatus ?? "private",
              views: Number(v.statistics?.viewCount ?? 0),
              likes: Number(v.statistics?.likeCount ?? 0),
              comments: Number(v.statistics?.commentCount ?? 0)
            }));
          }
        }
      }
    }
  }
  return {
    connected: true,
    channel,
    daily,
    recentVideos
  };
}
var schedulerStarted = false;
function startBackgroundScheduler() {
  if (schedulerStarted) return;
  schedulerStarted = true;
  setInterval(async () => {
    try {
      const channel = getConnectedChannelSummary();
      if (!channel || channel.needsReconnect) return;
      const dueScheduled = db.prepare(
        `SELECT id, project_id, youtube_video_id, publish_at FROM upload_jobs
           WHERE status = 'scheduled' AND publish_at != '' AND youtube_video_id != ''`
      ).all();
      for (const job of dueScheduled) {
        if (new Date(job.publish_at).getTime() <= Date.now()) {
          const token = await getValidAccessToken();
          const res = await fetch(
            `https://www.googleapis.com/youtube/v3/videos?part=status&id=${encodeURIComponent(job.youtube_video_id)}`,
            { headers: { Authorization: `Bearer ${token}` } }
          );
          recordQuotaUsage("videos.list", 1);
          if (res.ok) {
            const data = await res.json();
            const currentPriv = data.items?.[0]?.status?.privacyStatus;
            if (currentPriv === "public") {
              db.prepare(`UPDATE upload_jobs SET status = 'published', visibility = 'public', updated_at = ? WHERE id = ?`).run(
                (/* @__PURE__ */ new Date()).toISOString(),
                job.id
              );
              db.prepare(`UPDATE projects SET status = 'published', updated_at = ? WHERE id = ?`).run(
                (/* @__PURE__ */ new Date()).toISOString(),
                job.project_id
              );
              addLog("scheduler", `Scheduled video ${job.youtube_video_id} is now public on YouTube`, "success", job.project_id);
            }
          }
        }
      }
    } catch {
    }
  }, 3e4);
}

// server.ts
var app = express();
var PORT = 3e3;
app.set("trust proxy", true);
app.use(express.json({ limit: "12mb" }));
var authRateLimiter = createRateLimiter({
  windowMs: 6e4,
  max: Math.max(1, Number(process.env.AUTH_RATE_LIMIT_MAX || 20)),
  keyPrefix: "auth"
});
var apiRateLimiter = createRateLimiter({
  windowMs: 6e4,
  max: Math.max(1, Number(process.env.API_RATE_LIMIT_MAX || 240)),
  keyPrefix: "api"
});
app.use("/api", apiRateLimiter);
function checkBinaryAvailable(bin) {
  try {
    execFileSync(bin, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
function getRequestOrigin(req) {
  const proto = req.headers["x-forwarded-proto"] || req.protocol || "http";
  const host = req.headers["x-forwarded-host"] || req.get("host") || `localhost:${PORT}`;
  return `${proto.split(",")[0].trim()}://${host.split(",")[0].trim()}`;
}
function parseProjectRow(row) {
  const rawScript = JSON.parse(row.script_json || "[]");
  const { scenes } = ensureScenesHaveStableIds(Array.isArray(rawScript) ? rawScript : []);
  const visualStyle = String(row.visual_style || "cinematic_documentary");
  let rawProdConfig = {};
  try {
    rawProdConfig = JSON.parse(row.production_config_json || "{}");
  } catch {
    rawProdConfig = {};
  }
  let timeline = {};
  try {
    timeline = JSON.parse(row.timeline_json || "{}");
  } catch {
    timeline = {};
  }
  return {
    ...row,
    visual_style: visualStyle,
    productionConfig: normalizeProductionConfig(rawProdConfig, visualStyle),
    timeline,
    custom_audio_path: String(row.custom_audio_path || ""),
    script: scenes,
    seo: JSON.parse(row.seo_json || "{}"),
    qa: JSON.parse(row.qa_json || "{}"),
    thumbnailVariants: JSON.parse(row.thumbnail_variants_json || "[]"),
    approvedForUpload: row.approved_for_upload === 1
  };
}
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    ffmpegAvailable: checkBinaryAvailable("ffmpeg"),
    ffprobeAvailable: checkBinaryAvailable("ffprobe"),
    authConfigured: isAuthConfigured()
  });
});
app.get("/api/auth/status", (req, res) => {
  const auth = authenticateRequest(req);
  res.json({
    authenticated: auth.authenticated,
    authConfigured: isAuthConfigured(),
    authMode: getAuthMode()
  });
});
app.post("/api/auth/setup", authRateLimiter, (req, res) => {
  try {
    const password = String(req.body?.password ?? "");
    setupInitialAdminPassword(password);
    const session = createSession(req, res);
    addLog("auth", "Initial workspace admin password configured", "info");
    res.status(201).json({
      authenticated: true,
      authConfigured: true,
      authMode: getAuthMode(),
      token: session.token,
      expiresAt: session.expiresAt
    });
  } catch (err) {
    if (err instanceof AuthConflictError) {
      res.status(403).json({ error: err.message });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/auth/login", authRateLimiter, (req, res) => {
  if (!isAuthConfigured()) {
    res.status(400).json({ error: "Workspace password is not configured yet. Complete initial setup first." });
    return;
  }
  const password = String(req.body?.password ?? "");
  if (!verifyAdminPassword(password)) {
    res.status(401).json({ error: "Invalid workspace password." });
    return;
  }
  const session = createSession(req, res);
  res.json({
    authenticated: true,
    authConfigured: true,
    authMode: getAuthMode(),
    token: session.token,
    expiresAt: session.expiresAt
  });
});
app.post("/api/auth/logout", (req, res) => {
  invalidateSession(req, res);
  res.json({ authenticated: false });
});
app.use("/api", requireAuth, csrfProtection);
app.get("/api/settings", (req, res) => {
  const origin = getRequestOrigin(req);
  const geminiConfigured = Boolean(
    process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== "MY_GEMINI_API_KEY"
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
      ffmpegAvailable: checkBinaryAvailable("ffmpeg"),
      ffprobeAvailable: checkBinaryAvailable("ffprobe"),
      callbacks: getOAuthCallbackUrls(origin),
      registry: getProviderRegistryStatus()
    },
    visualStyles: Object.values(VISUAL_STYLE_PRESETS)
  });
});
app.get("/api/providers", (_req, res) => {
  res.json({
    providers: getProviderRegistryStatus(),
    visualStyles: Object.values(VISUAL_STYLE_PRESETS)
  });
});
app.patch("/api/settings", (req, res) => {
  try {
    const body = req.body ?? {};
    const updated = updateAppSettings({
      defaultVoiceName: typeof body.defaultVoiceName === "string" ? body.defaultVoiceName : void 0,
      defaultVoiceStyle: typeof body.defaultVoiceStyle === "string" ? body.defaultVoiceStyle : void 0,
      defaultFormat: typeof body.defaultFormat === "string" ? body.defaultFormat : void 0,
      defaultDurationSec: typeof body.defaultDurationSec === "number" ? body.defaultDurationSec : void 0,
      defaultTone: typeof body.defaultTone === "string" ? body.defaultTone : void 0,
      defaultBurnCaptions: typeof body.defaultBurnCaptions === "boolean" ? body.defaultBurnCaptions : void 0,
      defaultAmbientBed: typeof body.defaultAmbientBed === "boolean" ? body.defaultAmbientBed : void 0,
      defaultVisibility: body.defaultVisibility === "private" || body.defaultVisibility === "unlisted" ? body.defaultVisibility : void 0,
      defaultVisualStyle: typeof body.defaultVisualStyle === "string" ? body.defaultVisualStyle : void 0,
      allowPaidImageProvider: typeof body.allowPaidImageProvider === "boolean" ? body.allowPaidImageProvider : void 0,
      allowPaidVideoProvider: typeof body.allowPaidVideoProvider === "boolean" ? body.allowPaidVideoProvider : void 0
    });
    addLog("settings", "Updated studio production default settings", "info");
    res.json({ settings: updated, providers: getProviderRegistryStatus() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/logs", (req, res) => {
  const projectId = typeof req.query.projectId === "string" ? req.query.projectId : "";
  const rows = projectId ? db.prepare(`SELECT * FROM job_logs WHERE project_id = ? ORDER BY id DESC LIMIT 60`).all(projectId) : db.prepare(`SELECT * FROM job_logs ORDER BY id DESC LIMIT 100`).all();
  res.json({ logs: rows });
});
app.get("/api/history", (_req, res) => {
  const projects = db.prepare(`SELECT * FROM projects ORDER BY updated_at DESC`).all();
  const projectSummaries = projects.map((row) => {
    const verCountRow = db.prepare(`SELECT COUNT(*) AS cnt FROM script_versions WHERE project_id = ?`).get(row.id);
    const latestUpload = db.prepare(`SELECT * FROM upload_jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1`).get(row.id);
    return {
      ...parseProjectRow(row),
      scriptVersionCount: Number(verCountRow?.cnt ?? 0),
      latestUpload: latestUpload ?? null
    };
  });
  const uploads = db.prepare(
    `SELECT u.*, p.title as project_title, p.niche as project_niche
       FROM upload_jobs u
       LEFT JOIN projects p ON u.project_id = p.id
       ORDER BY u.updated_at DESC`
  ).all();
  const logs = db.prepare(`SELECT * FROM job_logs ORDER BY id DESC LIMIT 80`).all();
  res.json({
    projects: projectSummaries,
    uploads,
    logs
  });
});
app.get("/api/research", (_req, res) => {
  const rows = db.prepare(`SELECT * FROM research_sessions ORDER BY created_at DESC LIMIT 20`).all();
  res.json({
    sessions: rows.map((r) => ({
      id: r.id,
      niche: r.niche,
      region: r.region,
      goal: r.goal,
      summary: r.summary,
      topics: JSON.parse(r.topics_json || "[]"),
      sources: JSON.parse(r.sources_json || "[]"),
      createdAt: r.created_at
    }))
  });
});
app.post("/api/research", async (req, res) => {
  try {
    const niche = String(req.body?.niche ?? "").trim();
    const region = String(req.body?.region ?? "US").trim();
    const goal = String(req.body?.goal ?? "high-retention educational growth").trim();
    if (!niche || niche.length < 2) {
      res.status(400).json({ error: "Please enter a valid niche or subject." });
      return;
    }
    addLog("research", `Running Google Search-grounded niche research for "${niche}"`, "info");
    const result = await researchTrendingTopics(niche, region, goal);
    const id = `res_${crypto8.randomBytes(6).toString("hex")}`;
    const now = (/* @__PURE__ */ new Date()).toISOString();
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
      "research",
      `Discovered ${result.topics.length} trending topics with ${result.sources.length} web sources`,
      "success"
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
        createdAt: now
      }
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog("research", `Research failed: ${msg}`, "error");
    res.status(500).json({ error: msg });
  }
});
app.post("/api/ideas", async (req, res) => {
  try {
    const niche = String(req.body?.niche ?? "").trim();
    const topicContext = String(req.body?.topicContext ?? "").trim();
    const count = Math.min(6, Math.max(2, Number(req.body?.count ?? 4)));
    if (!niche || !topicContext) {
      res.status(400).json({ error: "Both niche and topicContext are required." });
      return;
    }
    const ideas = await generateVideoIdeas(niche, topicContext, count);
    res.json({ ideas });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});
app.get("/api/saved-ideas", (_req, res) => {
  const rows = db.prepare(`SELECT * FROM saved_ideas ORDER BY created_at DESC LIMIT 100`).all();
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
      targetKeywords: JSON.parse(r.target_keywords_json || "[]"),
      estimatedRuntimeSec: Number(r.estimated_runtime_sec ?? 60),
      createdAt: r.created_at
    }))
  });
});
app.post("/api/saved-ideas", (req, res) => {
  try {
    const title = String(req.body?.title ?? "").trim();
    const niche = String(req.body?.niche ?? "").trim();
    if (!title || !niche) {
      res.status(400).json({ error: "Title and niche are required to save an idea." });
      return;
    }
    const id = `idea_${crypto8.randomBytes(6).toString("hex")}`;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const topic = String(req.body?.topic ?? title).trim();
    const hook = String(req.body?.hook ?? "").trim();
    const angle = String(req.body?.angle ?? "").trim();
    const format = String(req.body?.format ?? "educational").trim();
    const rationale = String(req.body?.rationale ?? "").trim();
    const keywords = Array.isArray(req.body?.targetKeywords) ? req.body.targetKeywords : [];
    const runtime = Math.min(21600, Math.max(15, Number(req.body?.estimatedRuntimeSec ?? 60) || 60));
    db.prepare(
      `INSERT INTO saved_ideas (id, niche, topic, title, hook, angle, format, rationale, target_keywords_json, estimated_runtime_sec, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, niche, topic, title, hook, angle, format, rationale, JSON.stringify(keywords), runtime, now);
    addLog("research", `Saved video idea "${title}"`, "info");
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
        createdAt: now
      }
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.delete("/api/saved-ideas/:id", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    db.prepare(`DELETE FROM saved_ideas WHERE id = ?`).run(id);
    res.json({ deleted: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/projects", (_req, res) => {
  const rows = db.prepare(`SELECT * FROM projects ORDER BY updated_at DESC`).all();
  const projects = rows.map((row) => {
    const latestUpload = db.prepare(`SELECT * FROM upload_jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1`).get(row.id);
    return {
      ...parseProjectRow(row),
      latestUpload: latestUpload ?? null
    };
  });
  res.json({ projects });
});
app.post("/api/projects", (req, res) => {
  try {
    const defaults = getAppSettings();
    const title = String(req.body?.title ?? "").trim();
    const niche = String(req.body?.niche ?? "").trim();
    const topic = String(req.body?.topic ?? title).trim();
    const hook = String(req.body?.hook ?? "").trim();
    const angle = String(req.body?.angle ?? "").trim();
    const format = String(req.body?.format ?? defaults.defaultFormat).trim();
    const voiceName = String(req.body?.voiceName ?? defaults.defaultVoiceName).trim();
    const voiceStyle = String(req.body?.voiceStyle ?? defaults.defaultVoiceStyle).trim();
    const visualStyle = String(req.body?.visualStyle ?? defaults.defaultVisualStyle ?? "cinematic_documentary").trim();
    const prodConfig = normalizeProductionConfig(req.body?.productionConfig, visualStyle);
    if (!title || !niche) {
      res.status(400).json({ error: "Project title and niche are required." });
      return;
    }
    const id = `proj_${crypto8.randomBytes(6).toString("hex")}`;
    const now = (/* @__PURE__ */ new Date()).toISOString();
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
    addLog("project", `Created video project "${title}" (${prodConfig.visualStyle})`, "info", id);
    const created = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.status(201).json({ project: parseProjectRow(created) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/projects/:id", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const uploads = db.prepare(`SELECT * FROM upload_jobs WHERE project_id = ? ORDER BY created_at DESC`).all(id);
    const logs = db.prepare(`SELECT * FROM job_logs WHERE project_id = ? ORDER BY id DESC LIMIT 40`).all(id);
    const versions = db.prepare(
      `SELECT id, version_number, source, format, target_duration_sec, tone, created_at
         FROM script_versions WHERE project_id = ? ORDER BY version_number DESC LIMIT 20`
    ).all(id);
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
        totalActualCostUsd: providerLedger.totalActualCostUsd
      }
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/projects/:id/versions", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const versions = db.prepare(
      `SELECT id, project_id, version_number, source, format, target_duration_sec, tone, script_json, created_at
         FROM script_versions WHERE project_id = ? ORDER BY version_number DESC LIMIT 20`
    ).all(id);
    res.json({
      versions: versions.map((v) => ({
        ...v,
        sceneCount: (() => {
          try {
            return JSON.parse(String(v.script_json || "[]")).length;
          } catch {
            return 0;
          }
        })()
      }))
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/projects/:id/versions/:versionId/restore", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const versionId = assertSafeId(String(req.params.versionId));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const ver = db.prepare(`SELECT * FROM script_versions WHERE id = ? AND project_id = ?`).get(versionId, id);
    if (!ver) {
      res.status(404).json({ error: "Script version not found" });
      return;
    }
    const parsedScenes = JSON.parse(String(ver.script_json || "[]"));
    if (!Array.isArray(parsedScenes) || parsedScenes.length === 0) {
      res.status(400).json({ error: "Stored script version contains no valid scenes." });
      return;
    }
    const { scenes: stableScenes } = ensureScenesHaveStableIds(parsedScenes, { projectId: id });
    const stamp = Date.now();
    const restoredScenes = stableScenes.map((scene, idx) => {
      const { filename: imgName, filePath: imgPath } = resolveSceneAssetFile(id, scene, "png");
      const isCustom = Boolean(scene.isCustomImage);
      if (!isCustom || !fs7.existsSync(imgPath)) {
        renderSvgFileToPng(buildSceneSvg({ ...scene, sceneIndex: idx }, row.title, stableScenes.length), imgPath, 1920);
      }
      const { filename: wavName, filePath: wavPath } = resolveSceneAssetFile(id, scene, "wav");
      const hasWav = fs7.existsSync(wavPath);
      return {
        ...scene,
        sceneIndex: idx,
        imagePath: `/api/projects/${id}/assets/${imgName}?v=${stamp}`,
        audioPath: hasWav ? `/api/projects/${id}/assets/${wavName}?v=${stamp}` : void 0,
        voiceStatus: hasWav ? scene.voiceStatus === "failed" ? "failed" : "ready" : "pending"
      };
    });
    db.prepare(
      `UPDATE projects SET script_json = ?, format = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`
    ).run(
      JSON.stringify(restoredScenes),
      String(ver.format || row.format || "educational"),
      (/* @__PURE__ */ new Date()).toISOString(),
      id
    );
    addLog("script", `Restored script version #${ver.version_number}`, "info", id);
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.patch("/api/projects/:id", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const existing = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const body = req.body ?? {};
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : existing.title;
    const hook = typeof body.hook === "string" ? body.hook.trim() : existing.hook;
    const angle = typeof body.angle === "string" ? body.angle.trim() : existing.angle;
    const format = typeof body.format === "string" && body.format.trim() ? body.format.trim() : existing.format;
    const voiceName = typeof body.voiceName === "string" ? body.voiceName : existing.voice_name;
    const voiceStyle = typeof body.voiceStyle === "string" ? body.voiceStyle : existing.voice_style;
    let scriptJson = existing.script_json;
    if (Array.isArray(body.script)) {
      const { scenes: stableInput } = ensureScenesHaveStableIds(body.script, {
        projectId: id
      });
      const normalized = stableInput.map((s, idx) => {
        const expectedHash = computeNarrationHash(s.narration, voiceName, voiceStyle);
        const { filename: wavName, filePath: wavPath } = resolveSceneAssetFile(id, s, "wav");
        const { filename: imgName, filePath: imgPath } = resolveSceneAssetFile(id, s, "png");
        const hasWav = fs7.existsSync(wavPath);
        const isStaleVoice = Boolean(s.voiceNarrationHash && s.voiceNarrationHash !== expectedHash);
        return {
          ...s,
          sceneIndex: idx,
          imagePath: fs7.existsSync(imgPath) ? s.imagePath?.includes(imgName) ? s.imagePath : `/api/projects/${id}/assets/${imgName}?v=${Date.now()}` : s.imagePath,
          audioPath: hasWav ? s.audioPath?.includes(wavName) ? s.audioPath : `/api/projects/${id}/assets/${wavName}?v=${Date.now()}` : void 0,
          voiceStatus: !hasWav ? "pending" : isStaleVoice ? "pending" : s.voiceStatus ?? "ready"
        };
      });
      scriptJson = JSON.stringify(normalized);
      if (normalized.length > 0 && body.saveVersionSnapshot === true) {
        saveScriptVersion({
          projectId: id,
          scriptJson,
          source: "manual_edit",
          format,
          targetDurationSec: 60,
          tone: voiceStyle
        });
      }
    }
    const seoJson = body.seo && typeof body.seo === "object" ? JSON.stringify(body.seo) : existing.seo_json;
    let selectedThumbIdx = Number(existing.selected_thumbnail_index ?? 0);
    let thumbnailPath = existing.thumbnail_path;
    if (typeof body.selectedThumbnailIndex === "number") {
      selectedThumbIdx = body.selectedThumbnailIndex;
      const variants = JSON.parse(existing.thumbnail_variants_json || "[]");
      if (variants[selectedThumbIdx]?.imagePath) {
        thumbnailPath = variants[selectedThumbIdx].imagePath;
      }
    }
    const resetApproval = Array.isArray(body.script) || body.seo && typeof body.seo === "object" || typeof body.visualStyle === "string" || body.productionConfig && typeof body.productionConfig === "object" ? 0 : existing.approved_for_upload;
    let existingProdConfig = {};
    try {
      existingProdConfig = JSON.parse(String(existing.production_config_json || "{}"));
    } catch {
      existingProdConfig = {};
    }
    const nextVisualStyle = typeof body.visualStyle === "string" && body.visualStyle.trim() ? body.visualStyle.trim() : String(existing.visual_style || "cinematic_documentary");
    const mergedProdConfig = normalizeProductionConfig(
      {
        ...existingProdConfig,
        ...body.productionConfig && typeof body.productionConfig === "object" ? body.productionConfig : {}
      },
      nextVisualStyle
    );
    const parsedUpdatedScript = JSON.parse(scriptJson);
    const nextTimeline = buildProjectTimeline({
      scenes: parsedUpdatedScript,
      config: mergedProdConfig
    });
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
      (/* @__PURE__ */ new Date()).toISOString(),
      id
    );
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.delete("/api/projects/:id", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const dir = getProjectDir(id);
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(id);
    fs7.rmSync(dir, { recursive: true, force: true });
    res.json({ deleted: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/projects/:id/script", async (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const defaults = getAppSettings();
    const rawTarget = Number(req.body?.targetDurationSec ?? defaults.defaultDurationSec ?? 0);
    const targetDurationSec = !Number.isFinite(rawTarget) || rawTarget <= 0 ? 0 : Math.min(21600, Math.max(15, Math.round(rawTarget)));
    const tone = String(req.body?.tone ?? defaults.defaultTone);
    const format = String(req.body?.format ?? row.format ?? defaults.defaultFormat);
    const visualStyle = String(req.body?.visualStyle ?? row.visual_style ?? defaults.defaultVisualStyle ?? "cinematic_documentary");
    addLog(
      "script",
      `Generating ${format} script (${targetDurationSec > 0 ? `~${targetDurationSec}s` : "script-driven pacing"}, style: ${visualStyle}) with Gemini`,
      "info",
      id
    );
    const scenes = await generateVideoScript({
      title: row.title,
      niche: row.niche,
      topic: row.topic,
      angle: row.angle || row.hook || row.topic,
      format,
      targetDurationSec,
      tone,
      visualStyle
    });
    const prevScriptStr = row.script_json || "[]";
    const prevParsed = JSON.parse(prevScriptStr);
    const existingVersions = db.prepare(`SELECT COUNT(*) AS cnt FROM script_versions WHERE project_id = ?`).get(id);
    if (Array.isArray(prevParsed) && prevParsed.length > 0 && Number(existingVersions?.cnt ?? 0) === 0) {
      saveScriptVersion({
        projectId: id,
        scriptJson: prevScriptStr,
        source: "manual_edit",
        format: String(row.format || "educational"),
        targetDurationSec,
        tone
      });
    }
    const stamp = Date.now();
    const { scenes: stableGenerated } = ensureScenesHaveStableIds(scenes, { projectId: id });
    const renderedScenes = stableGenerated.map((scene, idx) => {
      const { filename, filePath } = resolveSceneAssetFile(id, scene, "png");
      const svg = buildSceneSvg(
        { ...scene, sceneIndex: idx, visualStyle },
        row.title,
        stableGenerated.length
      );
      renderSvgFileToPng(svg, filePath, 1920);
      return {
        ...scene,
        sceneIndex: idx,
        assetSource: "procedural_vector",
        assetProvider: "procedural_vector",
        imagePath: `/api/projects/${id}/assets/${filename}?v=${stamp}`,
        voiceStatus: "pending"
      };
    });
    let prodConfigRaw = {};
    try {
      prodConfigRaw = JSON.parse(String(row.production_config_json || "{}"));
    } catch {
      prodConfigRaw = {};
    }
    const prodConfig = normalizeProductionConfig(prodConfigRaw, visualStyle);
    const timeline = buildProjectTimeline({ scenes: renderedScenes, config: prodConfig });
    const newScriptJson = JSON.stringify(renderedScenes);
    const verNum = saveScriptVersion({
      projectId: id,
      scriptJson: newScriptJson,
      source: "ai_generate",
      format,
      targetDurationSec,
      tone
    });
    db.prepare(
      `UPDATE projects SET script_json = ?, format = ?, visual_style = ?, timeline_json = ?, status = 'scripted', approved_for_upload = 0, updated_at = ? WHERE id = ?`
    ).run(newScriptJson, format, prodConfig.visualStyle, JSON.stringify(timeline), (/* @__PURE__ */ new Date()).toISOString(), id);
    addLog(
      "script",
      `Saved script v${verNum} (${renderedScenes.length} scenes, ${format}, ~${timeline.totalDurationSec.toFixed(0)}s estimated)`,
      "success",
      id
    );
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated), versionNumber: verNum });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog("script", `Script generation failed (previous script preserved): ${msg}`, "error", String(req.params.id));
    res.status(500).json({ error: msg });
  }
});
app.post("/api/projects/:id/visuals", async (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const rawScenes = JSON.parse(row.script_json || "[]");
    if (!rawScenes.length) {
      res.status(400).json({ error: "Generate or add script scenes first." });
      return;
    }
    const visualStyle = String(
      req.body?.visualStyle ?? row.visual_style ?? "cinematic_documentary"
    );
    const prodConfig = normalizeProductionConfig(void 0, visualStyle);
    const requestedProvider = req.body?.provider || "procedural_vector";
    const explicitPaidPermission = Boolean(req.body?.explicitPaidPermission);
    const allowFallbackToProcedural = req.body?.allowFallbackToProcedural !== false;
    const { scenes: stableScenes } = ensureScenesHaveStableIds(rawScenes, { projectId: id });
    const updatedScenes = [];
    for (let idx = 0; idx < stableScenes.length; idx++) {
      const scene = stableScenes[idx];
      if (scene.isCustomImage && !req.body?.overwriteCustom) {
        updatedScenes.push({ ...scene, sceneIndex: idx });
        continue;
      }
      const result = await generateSceneVisualWithProvider({
        projectId: id,
        projectTitle: row.title,
        totalScenes: stableScenes.length,
        scene: { ...scene, sceneIndex: idx },
        visualStyle: prodConfig.visualStyle,
        requestedProvider,
        explicitPaidPermission,
        allowFallbackToProcedural
      });
      if (!result.ok) {
        res.status(400).json({ error: result.error || "Visual provider unavailable", result });
        return;
      }
      updatedScenes.push({
        ...scene,
        sceneIndex: idx,
        imagePath: result.publicUrl,
        assetSource: result.usedFallback ? "procedural_vector" : result.providerUsed,
        assetProvider: result.providerUsed,
        licenseAttribution: result.licenseInfo
      });
    }
    db.prepare(`UPDATE projects SET script_json = ?, visual_style = ?, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(updatedScenes),
      prodConfig.visualStyle,
      (/* @__PURE__ */ new Date()).toISOString(),
      id
    );
    addLog("visuals", `Rendered ${updatedScenes.length} 1920x1080 scene graphics (${prodConfig.visualStyle})`, "success", id);
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/projects/:id/scenes/:sceneRef/visual", async (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const sceneRef = String(req.params.sceneRef ?? "").trim();
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const rawScenes = JSON.parse(row.script_json || "[]");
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
    const visualStyle = String(req.body?.visualStyle ?? row.visual_style ?? "cinematic_documentary");
    const prodConfig = normalizeProductionConfig(void 0, visualStyle);
    const requestedProvider = req.body?.provider || "procedural_vector";
    const explicitPaidPermission = Boolean(req.body?.explicitPaidPermission);
    const allowFallbackToProcedural = Boolean(req.body?.allowFallbackToProcedural);
    const result = await generateSceneVisualWithProvider({
      projectId: id,
      projectTitle: row.title,
      totalScenes: scenes.length,
      scene: { ...scene, sceneIndex },
      visualStyle: prodConfig.visualStyle,
      requestedProvider,
      explicitPaidPermission,
      allowFallbackToProcedural
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error, result });
      return;
    }
    scenes[sceneIndex] = {
      ...scene,
      sceneIndex,
      isCustomImage: result.providerUsed === "user_upload",
      imagePath: result.publicUrl,
      assetSource: result.usedFallback ? "procedural_vector" : result.providerUsed,
      assetProvider: result.providerUsed,
      licenseAttribution: result.licenseInfo
    };
    db.prepare(`UPDATE projects SET script_json = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(scenes),
      (/* @__PURE__ */ new Date()).toISOString(),
      id
    );
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated), result });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/projects/:id/voiceovers", async (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const rawScenes = JSON.parse(row.script_json || "[]");
    if (!rawScenes.length) {
      res.status(400).json({ error: "Generate script scenes first before creating voiceovers." });
      return;
    }
    const { scenes: stableScenes } = ensureScenesHaveStableIds(rawScenes, { projectId: id });
    const voiceName = String(req.body?.voiceName ?? row.voice_name ?? "Charon");
    const voiceStyle = String(
      req.body?.voiceStyle ?? row.voice_style ?? "Clear, engaging YouTube documentary narrator"
    );
    const onlyFailed = Boolean(req.body?.onlyFailed);
    const force = Boolean(req.body?.force);
    const ttsSynth = app.locals.generateSpeechWav ?? generateSpeechWav;
    addLog(
      "voiceover",
      `${onlyFailed ? "Retrying remaining/failed" : "Synthesizing"} AI voiceovers (${voiceName}) for ${stableScenes.length} scenes`,
      "info",
      id
    );
    const workingScenes = stableScenes.map((s, idx) => ({ ...s, sceneIndex: idx }));
    let generatedCount = 0;
    for (let i = 0; i < workingScenes.length; i++) {
      const scene = workingScenes[i];
      const expectedHash = computeNarrationHash(scene.narration, voiceName, voiceStyle);
      const { filename: audioName, filePath: audioFile } = resolveSceneAssetFile(id, scene, "wav");
      const { filename: imgName, filePath: imgFile } = resolveSceneAssetFile(id, scene, "png");
      if (onlyFailed && !force && scene.voiceStatus === "ready" && scene.voiceNarrationHash === expectedHash && fs7.existsSync(audioFile)) {
        const existingCheck = await validateWavAudio(audioFile);
        if (existingCheck.valid) {
          continue;
        }
      }
      try {
        const wavBuffer = await ttsSynth(scene.narration, voiceName, voiceStyle);
        fs7.writeFileSync(audioFile, wavBuffer);
        const audioCheck = await validateWavAudio(audioFile);
        if (!audioCheck.valid) {
          throw new Error(`Scene ${i + 1} voiceover failed audio verification: ${audioCheck.reason}`);
        }
        if (!fs7.existsSync(imgFile)) {
          const svg = buildSceneSvg({ ...scene, sceneIndex: i }, row.title, workingScenes.length);
          renderSvgFileToPng(svg, imgFile, 1920);
        }
        const sceneStamp = Date.now();
        workingScenes[i] = {
          ...scene,
          sceneIndex: i,
          audioPath: `/api/projects/${id}/assets/${audioName}?v=${sceneStamp}`,
          imagePath: scene.imagePath || `/api/projects/${id}/assets/${imgName}?v=${sceneStamp}`,
          durationSec: Number((audioCheck.durationSec + 0.45).toFixed(2)),
          voiceStatus: "ready",
          voiceError: void 0,
          voiceNarrationHash: expectedHash
        };
        generatedCount++;
        db.prepare(
          `UPDATE projects SET voice_name = ?, voice_style = ?, script_json = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`
        ).run(voiceName, voiceStyle, JSON.stringify(workingScenes), (/* @__PURE__ */ new Date()).toISOString(), id);
      } catch (sceneErr) {
        const sceneMsg = sceneErr instanceof Error ? sceneErr.message : String(sceneErr);
        workingScenes[i] = {
          ...scene,
          sceneIndex: i,
          voiceStatus: "failed",
          voiceError: sceneMsg
        };
        db.prepare(
          `UPDATE projects SET voice_name = ?, voice_style = ?, script_json = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`
        ).run(voiceName, voiceStyle, JSON.stringify(workingScenes), (/* @__PURE__ */ new Date()).toISOString(), id);
        addLog(
          "voiceover",
          `Scene ${i + 1} (${scene.sceneId}) voiceover failed (completed scenes preserved): ${sceneMsg}`,
          "error",
          id
        );
        const partialRow = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
        res.status(500).json({
          error: `Scene ${i + 1} failed: ${sceneMsg}`,
          failedSceneIndex: i,
          failedSceneId: scene.sceneId,
          completedCount: workingScenes.filter((s) => s.voiceStatus === "ready").length,
          project: parseProjectRow(partialRow)
        });
        return;
      }
    }
    db.prepare(
      `UPDATE projects SET voice_name = ?, voice_style = ?, script_json = ?, status = 'voiced', approved_for_upload = 0, updated_at = ? WHERE id = ?`
    ).run(voiceName, voiceStyle, JSON.stringify(workingScenes), (/* @__PURE__ */ new Date()).toISOString(), id);
    addLog(
      "voiceover",
      `Verified WAV voiceovers across ${workingScenes.length} scenes (${generatedCount} newly synthesized)`,
      "success",
      id
    );
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog("voiceover", `Voiceover generation failed: ${msg}`, "error", String(req.params.id));
    res.status(500).json({ error: msg });
  }
});
app.post("/api/projects/:id/scenes/:sceneRef/voiceover", async (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const sceneRef = String(req.params.sceneRef ?? "").trim();
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const rawScenes = JSON.parse(row.script_json || "[]");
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
    const narration = typeof req.body?.narration === "string" && req.body.narration.trim() ? req.body.narration.trim() : scene.narration;
    const voiceName = String(req.body?.voiceName ?? row.voice_name ?? "Charon");
    const voiceStyle = String(
      req.body?.voiceStyle ?? row.voice_style ?? "Clear, engaging YouTube documentary narrator"
    );
    const ttsSynth = app.locals.generateSpeechWav ?? generateSpeechWav;
    try {
      const wavBuffer = await ttsSynth(narration, voiceName, voiceStyle);
      const { filename: audioName, filePath: audioFile } = resolveSceneAssetFile(id, scene, "wav");
      fs7.writeFileSync(audioFile, wavBuffer);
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
        voiceStatus: "ready",
        voiceError: void 0,
        voiceNarrationHash: computeNarrationHash(narration, voiceName, voiceStyle)
      };
      db.prepare(
        `UPDATE projects SET voice_name = ?, voice_style = ?, script_json = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`
      ).run(voiceName, voiceStyle, JSON.stringify(scenes), (/* @__PURE__ */ new Date()).toISOString(), id);
      addLog(
        "voiceover",
        `Regenerated WAV voiceover for Scene ${sceneIndex + 1} (${audioCheck.durationSec.toFixed(1)}s)`,
        "success",
        id
      );
      const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
      res.json({ project: parseProjectRow(updated) });
    } catch (sceneErr) {
      const msg = sceneErr instanceof Error ? sceneErr.message : String(sceneErr);
      scenes[sceneIndex] = {
        ...scene,
        sceneIndex,
        narration,
        voiceStatus: "failed",
        voiceError: msg
      };
      db.prepare(
        `UPDATE projects SET voice_name = ?, voice_style = ?, script_json = ?, updated_at = ? WHERE id = ?`
      ).run(voiceName, voiceStyle, JSON.stringify(scenes), (/* @__PURE__ */ new Date()).toISOString(), id);
      throw sceneErr;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog("voiceover", `Scene voiceover failed: ${msg}`, "error", String(req.params.id));
    res.status(500).json({ error: msg });
  }
});
app.post("/api/projects/:id/thumbnails", async (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    addLog("thumbnail", "Generating 3 high-CTR 1280x720 thumbnail concepts", "info", id);
    const visualStyle = String(row.visual_style || "cinematic_documentary");
    const channelSummary = getConnectedChannelSummary();
    const concepts = await generateThumbnailConcepts({
      title: row.title,
      niche: row.niche,
      topic: row.topic,
      visualStyle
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
        channelTitle: channelSummary?.channel_title
      });
      renderSvgFileToPng(svg, outPath, 1280);
      const probe = await probeMedia(outPath);
      if (probe.width !== 1280 || probe.height !== 720) {
        throw new Error(`Thumbnail ${idx + 1} rendered with invalid dimensions ${probe.width}x${probe.height}.`);
      }
      variants.push({
        ...spec,
        imagePath: `/api/projects/${id}/assets/${filename}?v=${stamp}`
      });
    }
    const selectedIdx = 0;
    const activePath = variants[0]?.imagePath ?? "";
    db.prepare(
      `UPDATE projects SET thumbnail_variants_json = ?, selected_thumbnail_index = ?, thumbnail_path = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`
    ).run(JSON.stringify(variants), selectedIdx, activePath, (/* @__PURE__ */ new Date()).toISOString(), id);
    addLog("thumbnail", `Created and verified ${variants.length} 1280x720 thumbnail variants`, "success", id);
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog("thumbnail", `Thumbnail generation failed: ${msg}`, "error", String(req.params.id));
    res.status(500).json({ error: msg });
  }
});
app.post("/api/projects/:id/seo", async (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const scenes = JSON.parse(row.script_json || "[]");
    let cursor = 0;
    const chapters = scenes.map((s, idx) => {
      const ch = { timestamp: formatTimestamp(cursor), label: s.sectionLabel || `Part ${idx + 1}` };
      cursor += s.durationSec ?? 12;
      return ch;
    });
    const scriptSummary = scenes.map((s) => s.narration).join(" ").slice(0, 1200);
    const seo = await generateSeoMetadata({
      title: row.title,
      niche: row.niche,
      topic: row.topic,
      chapters: chapters.length ? chapters : [{ timestamp: "00:00", label: "Introduction" }],
      scriptSummary
    });
    db.prepare(
      `UPDATE projects SET seo_json = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`
    ).run(JSON.stringify(seo), (/* @__PURE__ */ new Date()).toISOString(), id);
    addLog("seo", "Generated SEO title, timestamped description, tags, and hashtags", "success", id);
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/projects/:id/timeline", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const scenes = JSON.parse(row.script_json || "[]");
    const { scenes: stableScenes } = ensureScenesHaveStableIds(scenes, { projectId: id });
    let prodRaw = {};
    try {
      prodRaw = JSON.parse(row.production_config_json || "{}");
    } catch {
      prodRaw = {};
    }
    const config = normalizeProductionConfig(prodRaw, String(row.visual_style || "cinematic_documentary"));
    const timeline = buildProjectTimeline({ scenes: stableScenes, config });
    res.json({ timeline, productionConfig: config });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/projects/:id/timeline", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const scenes = JSON.parse(row.script_json || "[]");
    const { scenes: stableScenes } = ensureScenesHaveStableIds(scenes, { projectId: id });
    let prodRaw = {};
    try {
      prodRaw = JSON.parse(row.production_config_json || "{}");
    } catch {
      prodRaw = {};
    }
    const visualStyle = String(req.body?.visualStyle ?? row.visual_style ?? "cinematic_documentary");
    const config = normalizeProductionConfig(
      { ...prodRaw, ...req.body?.productionConfig || {} },
      visualStyle
    );
    const timeline = buildProjectTimeline({ scenes: stableScenes, config });
    writeSubtitleExports(id, timeline, config);
    db.prepare(
      `UPDATE projects SET visual_style = ?, production_config_json = ?, timeline_json = ?, updated_at = ? WHERE id = ?`
    ).run(config.visualStyle, JSON.stringify(config), JSON.stringify(timeline), (/* @__PURE__ */ new Date()).toISOString(), id);
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated), timeline });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/projects/:id/subtitles/:format", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const fmt = String(req.params.format || "").toLowerCase();
    if (fmt !== "srt" && fmt !== "vtt" && fmt !== "ass") {
      res.status(400).json({ error: "Supported subtitle formats are srt, vtt, ass." });
      return;
    }
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const scenes = JSON.parse(row.script_json || "[]");
    const { scenes: stableScenes } = ensureScenesHaveStableIds(scenes, { projectId: id });
    let prodRaw = {};
    try {
      prodRaw = JSON.parse(row.production_config_json || "{}");
    } catch {
      prodRaw = {};
    }
    const config = normalizeProductionConfig(prodRaw, String(row.visual_style || "cinematic_documentary"));
    const timeline = buildProjectTimeline({ scenes: stableScenes, config });
    const content = fmt === "srt" ? buildSrtSubtitlesFromTimeline(timeline) : fmt === "vtt" ? buildVttSubtitlesFromTimeline(timeline) : buildAssSubtitlesFromTimeline(timeline, config.captionConfig);
    const mime = fmt === "vtt" ? "text/vtt; charset=utf-8" : fmt === "srt" ? "application/x-subrip; charset=utf-8" : "text/plain; charset=utf-8";
    res.setHeader("Content-Type", mime);
    res.setHeader("Content-Disposition", `attachment; filename="subtitles_${id}.${fmt}"`);
    res.send(content);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/projects/:id/providers", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const ledger = getProjectProviderRuns(id);
    res.json({
      providers: getProviderRegistryStatus(),
      ...ledger
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/projects/:id/render", async (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const rawScenes = JSON.parse(row.script_json || "[]");
    if (!rawScenes.length) {
      res.status(400).json({ error: "Script scenes are required before rendering." });
      return;
    }
    const { scenes } = ensureScenesHaveStableIds(rawScenes, { projectId: id });
    const defaults = getAppSettings();
    const burnCaptions = req.body?.burnCaptions !== void 0 ? Boolean(req.body.burnCaptions) : defaults.defaultBurnCaptions;
    const ambientBed = req.body?.ambientBed !== void 0 ? Boolean(req.body.ambientBed) : defaults.defaultAmbientBed;
    let prodRaw = {};
    try {
      prodRaw = JSON.parse(row.production_config_json || "{}");
    } catch {
      prodRaw = {};
    }
    const visualStyle = String(req.body?.visualStyle ?? row.visual_style ?? "cinematic_documentary");
    const prodConfig = normalizeProductionConfig(
      { ...prodRaw, ...req.body?.productionConfig || {} },
      visualStyle
    );
    const voiceName = String(row.voice_name || defaults.defaultVoiceName);
    const voiceStyle = String(row.voice_style || defaults.defaultVoiceStyle);
    const ttsSynth = app.locals.generateSpeechWav ?? generateSpeechWav;
    const stamp = Date.now();
    for (let i = 0; i < scenes.length; i++) {
      const { filePath: audioFile } = resolveSceneAssetFile(id, scenes[i], "wav");
      if (!fs7.existsSync(audioFile)) {
        addLog("voiceover", `Auto-generating missing voiceover for scene ${i + 1}`, "info", id);
        const wav = await ttsSynth(scenes[i].narration, voiceName, voiceStyle);
        fs7.writeFileSync(audioFile, wav);
      }
      const { filePath: imgFile } = resolveSceneAssetFile(id, scenes[i], "png");
      if (!fs7.existsSync(imgFile)) {
        const svg = buildSceneSvg(
          { ...scenes[i], sceneIndex: i, visualStyle: prodConfig.visualStyle },
          row.title,
          scenes.length
        );
        renderSvgFileToPng(svg, imgFile, 1920);
      }
    }
    const channelSummary = getConnectedChannelSummary();
    const customAudioPath = String(row.custom_audio_path || "").trim();
    const customAudioFilename = customAudioPath ? customAudioPath.split(/[?#]/)[0].split("/").pop() : void 0;
    const build = await synthesizeProjectVideo({
      projectId: id,
      videoTitle: row.title,
      scenes,
      burnCaptions,
      ambientBed,
      productionConfig: prodConfig,
      visualStyle: prodConfig.visualStyle,
      channelTitle: channelSummary?.channel_title,
      customAudioFilename
    });
    let thumbVariants = JSON.parse(row.thumbnail_variants_json || "[]");
    let thumbPath = row.thumbnail_path || "";
    let selectedThumbIdx = Number(row.selected_thumbnail_index ?? 0);
    if (!thumbVariants.length || !thumbPath) {
      const concepts = await generateThumbnailConcepts({
        title: row.title,
        niche: row.niche,
        topic: row.topic,
        visualStyle: prodConfig.visualStyle
      });
      thumbVariants = concepts.slice(0, 3).map((spec, idx) => {
        const filename = `thumb_${idx}.png`;
        const outPath = resolveSafeProjectFile(id, filename);
        renderSvgFileToPng(
          buildThumbnailSvg({
            ...spec,
            visualStyle: prodConfig.visualStyle,
            channelTitle: channelSummary?.channel_title
          }),
          outPath,
          1280
        );
        return { ...spec, imagePath: `/api/projects/${id}/assets/${filename}?v=${stamp}` };
      });
      selectedThumbIdx = 0;
      thumbPath = thumbVariants[0]?.imagePath ?? "";
    }
    let seo = JSON.parse(row.seo_json || "{}");
    if (!seo.title || !seo.description) {
      seo = await generateSeoMetadata({
        title: row.title,
        niche: row.niche,
        topic: row.topic,
        chapters: build.chapters,
        scriptSummary: build.scenes.map((s) => s.narration).join(" ").slice(0, 1200)
      });
    }
    const thumbFilename = (thumbPath.split(/[?#]/)[0].split("/").pop() || "thumb_0.png").trim();
    const qa = await validateVideoQuality({
      projectId: id,
      seo,
      thumbnailFilename: thumbFilename,
      scenes: build.scenes,
      expectedTimelineDurationSec: build.timeline.totalDurationSec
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
      qa.passed ? "ready_for_approval" : "qa_attention",
      (/* @__PURE__ */ new Date()).toISOString(),
      id
    );
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    addLog("video_render", `Video render failed: ${msg}`, "error", String(req.params.id));
    res.status(500).json({ error: msg });
  }
});
app.post("/api/projects/:id/render-jobs", async (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const rawScenes = JSON.parse(row.script_json || "[]");
    if (!rawScenes.length) {
      res.status(400).json({ error: "Script scenes are required before starting a render job." });
      return;
    }
    const defaults = getAppSettings();
    const burnCaptions = req.body?.burnCaptions !== void 0 ? Boolean(req.body.burnCaptions) : defaults.defaultBurnCaptions;
    const ambientBed = req.body?.ambientBed !== void 0 ? Boolean(req.body.ambientBed) : defaults.defaultAmbientBed;
    let prodRaw = {};
    try {
      prodRaw = JSON.parse(row.production_config_json || "{}");
    } catch {
      prodRaw = {};
    }
    const visualStyle = String(req.body?.visualStyle ?? row.visual_style ?? "cinematic_documentary");
    const prodConfig = normalizeProductionConfig(
      { ...prodRaw, ...req.body?.productionConfig || {} },
      visualStyle
    );
    db.prepare(
      `UPDATE projects SET visual_style = ?, production_config_json = ?, updated_at = ? WHERE id = ?`
    ).run(prodConfig.visualStyle, JSON.stringify(prodConfig), (/* @__PURE__ */ new Date()).toISOString(), id);
    const job = createRenderJobRecord({
      projectId: id,
      scenes: rawScenes,
      burnCaptions,
      ambientBed,
      productionConfig: prodConfig,
      visualStyle: prodConfig.visualStyle
    });
    if (req.body?.wait === true) {
      const completedJob = await runRenderJobPipeline(job.id);
      const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
      res.json({ job: completedJob, project: parseProjectRow(updated) });
      return;
    }
    startBackgroundRenderJob(job.id);
    res.status(202).json({ job });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/projects/:id/render-jobs", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    res.json({ jobs: listProjectRenderJobs(id) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/render-jobs/:jobId", (req, res) => {
  try {
    const jobId = assertSafeId(String(req.params.jobId));
    const job = getRenderJob(jobId);
    if (!job) {
      res.status(404).json({ error: "Render job not found" });
      return;
    }
    res.json({ job });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/render-jobs/:jobId/resume", async (req, res) => {
  try {
    const jobId = assertSafeId(String(req.params.jobId));
    const existing = getRenderJob(jobId);
    if (!existing) {
      res.status(404).json({ error: "Render job not found" });
      return;
    }
    db.prepare(
      `UPDATE render_jobs SET cancel_requested = 0, status = 'queued', last_error = '', updated_at = ? WHERE id = ?`
    ).run((/* @__PURE__ */ new Date()).toISOString(), jobId);
    if (req.body?.wait === true) {
      const finished = await runRenderJobPipeline(jobId);
      const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(existing.project_id);
      res.json({ job: finished, project: parseProjectRow(updated) });
      return;
    }
    startBackgroundRenderJob(jobId);
    res.status(202).json({ job: getRenderJob(jobId) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/render-jobs/:jobId/cancel", (req, res) => {
  try {
    const jobId = assertSafeId(String(req.params.jobId));
    const job = cancelRenderJob(jobId);
    if (!job) {
      res.status(404).json({ error: "Render job not found" });
      return;
    }
    res.json({ job });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/projects/:id/validate", async (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const seo = JSON.parse(row.seo_json || "{}");
    const rawScenes = JSON.parse(row.script_json || "[]");
    const { scenes } = ensureScenesHaveStableIds(rawScenes, { projectId: id });
    const thumbPath = row.thumbnail_path || "";
    const thumbFilename = thumbPath.split(/[?#]/)[0].split("/").pop() || "";
    let expectedTimelineDurationSec;
    try {
      const t = JSON.parse(String(row.timeline_json || "{}"));
      if (typeof t.totalDurationSec === "number" && t.totalDurationSec > 0) {
        expectedTimelineDurationSec = t.totalDurationSec;
      }
    } catch {
      expectedTimelineDurationSec = void 0;
    }
    const qa = await validateVideoQuality({
      projectId: id,
      seo,
      thumbnailFilename: thumbFilename,
      scenes,
      expectedTimelineDurationSec
    });
    db.prepare(
      `UPDATE projects SET qa_json = ?, status = ?, approved_for_upload = CASE WHEN ? = 1 THEN approved_for_upload ELSE 0 END, updated_at = ? WHERE id = ?`
    ).run(JSON.stringify(qa), qa.passed ? "ready_for_approval" : "qa_attention", qa.passed ? 1 : 0, (/* @__PURE__ */ new Date()).toISOString(), id);
    addLog(
      "qa",
      `Quality validation completed: ${qa.passed ? "PASSED" : "FAILED"}`,
      qa.passed ? "success" : "warn",
      id
    );
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/projects/:id/approve", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const qa = JSON.parse(row.qa_json || "{}");
    if (!qa.passed) {
      res.status(400).json({ error: "Video must pass all critical quality validation checks before approval." });
      return;
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare(
      `UPDATE projects SET approved_for_upload = 1, approved_at = ?, status = 'approved', updated_at = ? WHERE id = ?`
    ).run(now, now, id);
    addLog("approval", "User explicitly approved preview, thumbnail, and SEO metadata for upload", "success", id);
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/projects/:id/custom-asset", async (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const kind = req.body?.kind === "scene" ? "scene" : "thumbnail";
    const sceneIndex = Number(req.body?.sceneIndex ?? 0);
    const dataUrl = String(req.body?.dataUrl ?? "");
    const match = dataUrl.match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      res.status(400).json({ error: "Only base64 PNG or JPEG images are accepted." });
      return;
    }
    const mime = match[1];
    const buf = Buffer.from(match[2], "base64");
    if (buf.byteLength > 2 * 1024 * 1024 && kind === "thumbnail") {
      res.status(400).json({ error: "YouTube thumbnails must be under 2 MB." });
      return;
    }
    if (buf.byteLength > 8 * 1024 * 1024) {
      res.status(400).json({ error: "Image must be under 8 MB." });
      return;
    }
    const validated = await validateUploadedImageAsset(buf, kind, mime);
    const stamp = Date.now();
    if (kind === "thumbnail") {
      const filename = `custom_thumb.${validated.ext}`;
      const file = resolveSafeProjectFile(id, filename);
      fs7.writeFileSync(file, validated.normalizedBuffer);
      const assetUrl = `/api/projects/${id}/assets/${filename}?v=${stamp}`;
      db.prepare(
        `UPDATE projects SET thumbnail_path = ?, selected_thumbnail_index = -1, approved_for_upload = 0, updated_at = ? WHERE id = ?`
      ).run(assetUrl, (/* @__PURE__ */ new Date()).toISOString(), id);
      addLog(
        "thumbnail",
        `Uploaded custom ${validated.width}x${validated.height} thumbnail`,
        "info",
        id
      );
    } else {
      const rawScenes = JSON.parse(row.script_json || "[]");
      const { scenes } = ensureScenesHaveStableIds(rawScenes, { projectId: id });
      const requestedSceneId = typeof req.body?.sceneId === "string" ? req.body.sceneId.trim() : "";
      let targetIdx = requestedSceneId ? scenes.findIndex((s) => s.sceneId === requestedSceneId) : Math.max(0, Math.floor(sceneIndex));
      if (targetIdx < 0 || !scenes[targetIdx]) {
        res.status(404).json({ error: "Target scene not found for custom visual upload." });
        return;
      }
      const targetScene = scenes[targetIdx];
      const { filename, filePath } = resolveSceneAssetFile(id, targetScene, "png");
      fs7.writeFileSync(filePath, validated.normalizedBuffer);
      scenes[targetIdx].isCustomImage = true;
      scenes[targetIdx].imagePath = `/api/projects/${id}/assets/${filename}?v=${stamp}`;
      scenes[targetIdx].assetSource = "user_upload";
      scenes[targetIdx].assetProvider = "user_upload";
      scenes[targetIdx].licenseAttribution = "User-supplied image asset";
      recordProviderRun({
        projectId: id,
        sceneId: targetScene.sceneId,
        provider: "user_upload",
        assetKind: "visual",
        status: "completed",
        assetPath: scenes[targetIdx].imagePath,
        provenance: "User-Provided Media Asset (Normalized PNG)",
        licenseInfo: "User supplied asset"
      });
      db.prepare(`UPDATE projects SET script_json = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`).run(
        JSON.stringify(scenes),
        (/* @__PURE__ */ new Date()).toISOString(),
        id
      );
      addLog(
        "visuals",
        `Uploaded and normalized ${validated.width}x${validated.height} PNG visual for Scene ${targetIdx + 1} (${targetScene.sceneId})`,
        "info",
        id
      );
    }
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/projects/:id/custom-audio", async (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const row = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Project not found" });
      return;
    }
    const clear = Boolean(req.body?.clear);
    if (clear) {
      db.prepare(`UPDATE projects SET custom_audio_path = '', updated_at = ? WHERE id = ?`).run(
        (/* @__PURE__ */ new Date()).toISOString(),
        id
      );
      const updated2 = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
      res.json({ project: parseProjectRow(updated2) });
      return;
    }
    const dataUrl = String(req.body?.dataUrl ?? "");
    const match = dataUrl.match(/^data:audio\/(?:mpeg|mp3|wav|x-wav);base64,([A-Za-z0-9+/=]+)$/i);
    if (!match) {
      res.status(400).json({ error: "Only base64 MP3 or WAV audio tracks are accepted." });
      return;
    }
    const declaredExt = dataUrl.toLowerCase().includes("wav") ? "wav" : "mp3";
    const buf = Buffer.from(match[1], "base64");
    if (buf.byteLength > 10 * 1024 * 1024) {
      res.status(400).json({ error: "Background audio upload must be under 10 MB." });
      return;
    }
    const validated = await validateUploadedAudioAsset(buf, declaredExt);
    const filename = "custom_bg_audio.wav";
    const outFile = resolveSafeProjectFile(id, filename);
    fs7.writeFileSync(outFile, validated.normalizedPathBuf);
    const publicUrl = `/api/projects/${id}/assets/${filename}?v=${Date.now()}`;
    recordProviderRun({
      projectId: id,
      provider: "user_audio_upload",
      assetKind: "audio",
      status: "completed",
      assetPath: publicUrl,
      provenance: "User-Supplied Licensed Background Track (48kHz WAV normalized)",
      licenseInfo: String(req.body?.licenseNote || "User supplied licensed track")
    });
    db.prepare(`UPDATE projects SET custom_audio_path = ?, approved_for_upload = 0, updated_at = ? WHERE id = ?`).run(
      publicUrl,
      (/* @__PURE__ */ new Date()).toISOString(),
      id
    );
    addLog(
      "audio",
      `Uploaded licensed background audio track (${validated.durationSec.toFixed(1)}s)`,
      "success",
      id
    );
    const updated = db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
    res.json({ project: parseProjectRow(updated) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/projects/:id/assets/:filename", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const filename = path4.basename(String(req.params.filename));
    if (!/\.(png|jpg|jpeg|wav)$/i.test(filename)) {
      res.status(400).json({ error: "Unsupported asset type" });
      return;
    }
    const filePath = resolveSafeProjectFile(id, filename);
    if (!fs7.existsSync(filePath)) {
      res.status(404).json({ error: "Asset not found" });
      return;
    }
    res.sendFile(filePath);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/projects/:id/video", (req, res) => {
  try {
    const id = assertSafeId(String(req.params.id));
    const filePath = resolveSafeProjectFile(id, "master.mp4");
    if (!fs7.existsSync(filePath)) {
      res.status(404).json({ error: "Video not rendered yet" });
      return;
    }
    const stat = fs7.statSync(filePath);
    const total = stat.size;
    const range = req.headers.range;
    if (range) {
      const rangeMatch = String(range).trim().match(/^bytes=(\d*)-(\d*)$/);
      if (!rangeMatch) {
        res.status(416).set("Content-Range", `bytes */${total}`).end();
        return;
      }
      const [, startStr, endStr] = rangeMatch;
      if (!startStr && !endStr) {
        res.status(416).set("Content-Range", `bytes */${total}`).end();
        return;
      }
      let start;
      let end;
      if (!startStr && endStr) {
        const suffixLength = Number(endStr);
        if (!Number.isInteger(suffixLength) || suffixLength <= 0 || total === 0) {
          res.status(416).set("Content-Range", `bytes */${total}`).end();
          return;
        }
        start = Math.max(0, total - suffixLength);
        end = total - 1;
      } else {
        start = Number(startStr);
        end = endStr ? Math.min(total - 1, Number(endStr)) : total - 1;
      }
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= total || end < start || end >= total) {
        res.status(416).set("Content-Range", `bytes */${total}`).end();
        return;
      }
      res.status(206).set({
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Accept-Ranges": "bytes",
        "Content-Length": String(end - start + 1),
        "Content-Type": "video/mp4"
      });
      const stream = fs7.createReadStream(filePath, { start, end });
      res.on("close", () => {
        if (!stream.destroyed) stream.destroy();
      });
      stream.on("error", () => {
        if (!res.headersSent) res.status(500).end();
        else res.end();
      });
      stream.pipe(res);
    } else {
      res.status(200).set({
        "Content-Length": String(total),
        "Content-Type": "video/mp4",
        "Accept-Ranges": "bytes"
      });
      const stream = fs7.createReadStream(filePath);
      res.on("close", () => {
        if (!stream.destroyed) stream.destroy();
      });
      stream.on("error", () => {
        if (!res.headersSent) res.status(500).end();
        else res.end();
      });
      stream.pipe(res);
    }
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/youtube/status", (req, res) => {
  const origin = getRequestOrigin(req);
  res.json({
    oauthConfigured: isYouTubeOAuthConfigured(),
    tokenEncryptionConfigured: isTokenEncryptionConfigured(),
    callbacks: getOAuthCallbackUrls(origin),
    channel: getConnectedChannelSummary(),
    quota: getQuotaStatus()
  });
});
app.get("/api/youtube/auth-url", (req, res) => {
  try {
    const origin = getRequestOrigin(req);
    const url = createYouTubeAuthUrl(origin, origin);
    res.json({ url });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
var oauthCallbackHandler = async (req, res) => {
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const oauthError = typeof req.query.error === "string" ? req.query.error : "";
  if (oauthError) {
    const targetOrigin = consumeOAuthStateOrigin(state);
    const postMsgScript = targetOrigin ? `if (window.opener) {
          window.opener.postMessage({ type: 'YOUTUBE_OAUTH_ERROR', error: ${JSON.stringify(oauthError)} }, ${JSON.stringify(targetOrigin)});
          setTimeout(() => window.close(), 1200);
        }` : "";
    res.status(400).send(`
      <html><body style="font-family:sans-serif;padding:32px;background:#0f172a;color:#f8fafc;">
        <h2>YouTube Authorization Cancelled</h2>
        <p>Error: ${oauthError.replace(/[<>&]/g, "")}</p>
        <script>${postMsgScript}</script>
      </body></html>
    `);
    return;
  }
  try {
    const channel = await handleYouTubeOAuthCallback(code, state);
    res.send(`
      <html><body style="font-family:sans-serif;padding:32px;background:#0f172a;color:#f8fafc;">
        <h2>Connected ${channel.channelTitle.replace(/[<>&]/g, "")}</h2>
        <p>YouTube authorization succeeded. Returning to AI YouTube Agent...</p>
        <script>
          if (window.opener) {
            window.opener.postMessage({ type: 'YOUTUBE_OAUTH_SUCCESS', channel: ${JSON.stringify({
      channelId: channel.channelId,
      channelTitle: channel.channelTitle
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
    const postMsgScript = fallbackOrigin ? `if (window.opener) {
          window.opener.postMessage({ type: 'YOUTUBE_OAUTH_ERROR', error: ${JSON.stringify(msg)} }, ${JSON.stringify(fallbackOrigin)});
        }` : "";
    res.status(400).send(`
      <html><body style="font-family:sans-serif;padding:32px;background:#0f172a;color:#f8fafc;">
        <h2>YouTube Connection Failed</h2>
        <p>${msg.replace(/[<>&]/g, "")}</p>
        <script>${postMsgScript}</script>
      </body></html>
    `);
  }
};
app.get(["/auth/youtube/callback", "/auth/youtube/callback/"], oauthCallbackHandler);
app.post("/api/youtube/disconnect", (_req, res) => {
  disconnectYouTubeChannel();
  res.json({ disconnected: true });
});
app.post("/api/youtube/refresh-channel", async (_req, res) => {
  try {
    const channel = await refreshChannelStats();
    res.json({ channel });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/uploads", (_req, res) => {
  const rows = db.prepare(
    `SELECT u.*, p.title as project_title, p.niche as project_niche, p.thumbnail_path as project_thumbnail
       FROM upload_jobs u
       LEFT JOIN projects p ON u.project_id = p.id
       ORDER BY u.created_at DESC`
  ).all();
  res.json({ uploads: rows, quota: getQuotaStatus() });
});
app.post("/api/uploads", (req, res) => {
  try {
    const projectId = assertSafeId(String(req.body?.projectId ?? ""));
    if (req.body?.visibility === "public") {
      res.status(400).json({
        error: "Initial upload must be Private or Unlisted. Publishing publicly requires separate explicit confirmation after upload."
      });
      return;
    }
    const visibility = req.body?.visibility === "unlisted" ? "unlisted" : "private";
    const outcome = withTransaction((trx) => {
      const project = trx.prepare(`SELECT * FROM projects WHERE id = ?`).get(projectId);
      if (!project) {
        return { kind: "error", status: 404, error: "Project not found" };
      }
      if (project.approved_for_upload !== 1) {
        return { kind: "error", status: 400, error: "Preview must be explicitly approved before uploading." };
      }
      const qa = JSON.parse(project.qa_json || "{}");
      if (!qa.passed) {
        return { kind: "error", status: 400, error: "Video must pass quality validation before uploading." };
      }
      if (!getConnectedChannelSummary()) {
        return { kind: "error", status: 400, error: "Connect a YouTube channel via OAuth 2.0 before uploading." };
      }
      const idempotencyKey = `${projectId}:${project.video_hash || "v1"}`;
      const existing = trx.prepare(`SELECT * FROM upload_jobs WHERE idempotency_key = ?`).get(idempotencyKey);
      if (existing) {
        if (existing.youtube_video_id) {
          return {
            kind: "conflict",
            error: `Duplicate upload prevented: this rendered video is already on YouTube (ID: ${existing.youtube_video_id}).`,
            job: existing
          };
        }
        if (existing.status === "uploading" || isUploadActive(existing.id)) {
          return {
            kind: "conflict",
            error: `Upload job ${existing.id} is already in progress.`,
            job: existing
          };
        }
        return { kind: "resume", job: existing };
      }
      const jobId = `upl_${crypto8.randomBytes(6).toString("hex")}`;
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const masterFile = resolveSafeProjectFile(projectId, "master.mp4");
      const totalBytes = fs7.existsSync(masterFile) ? fs7.statSync(masterFile).size : 0;
      trx.prepare(
        `INSERT INTO upload_jobs (
            id, project_id, idempotency_key, bytes_uploaded, total_bytes,
            visibility, status, created_at, updated_at
          ) VALUES (?, ?, ?, 0, ?, ?, 'queued', ?, ?)`
      ).run(jobId, projectId, idempotencyKey, totalBytes, visibility, now, now);
      const job = trx.prepare(`SELECT * FROM upload_jobs WHERE id = ?`).get(jobId);
      return { kind: "created", jobId, job };
    });
    if (outcome.kind === "error") {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    if (outcome.kind === "conflict") {
      res.status(409).json({ error: outcome.error, job: outcome.job });
      return;
    }
    if (outcome.kind === "resume") {
      runResumableUpload(outcome.job.id).catch(() => {
      });
      res.json({ job: outcome.job, resumed: true });
      return;
    }
    runResumableUpload(outcome.jobId).catch(() => {
    });
    res.status(202).json({ job: outcome.job });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/uploads/:jobId/resume", (req, res) => {
  try {
    const jobId = assertSafeId(String(req.params.jobId));
    const job = db.prepare(`SELECT * FROM upload_jobs WHERE id = ?`).get(jobId);
    if (!job) {
      res.status(404).json({ error: "Upload job not found" });
      return;
    }
    if (job.status === "uploading" || isUploadActive(jobId)) {
      res.status(409).json({ error: `Upload job ${jobId} is already active.` });
      return;
    }
    if (job.youtube_video_id && ["uploaded", "published", "scheduled"].includes(job.status)) {
      res.status(409).json({ error: `Upload job ${jobId} already completed (${job.youtube_video_id}).` });
      return;
    }
    runResumableUpload(jobId).catch(() => {
    });
    res.json({ resuming: true, jobId });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.post("/api/uploads/:jobId/publish", async (req, res) => {
  try {
    const jobId = assertSafeId(String(req.params.jobId));
    const visibility = req.body?.visibility;
    if (!["private", "unlisted", "public"].includes(visibility)) {
      res.status(400).json({ error: "Visibility must be private, unlisted, or public." });
      return;
    }
    const publishAt = typeof req.body?.publishAt === "string" && req.body.publishAt ? req.body.publishAt : void 0;
    const explicitPublishApproval = Boolean(req.body?.explicitPublishApproval);
    const result = await publishOrScheduleYouTubeVideo(jobId, {
      visibility,
      publishAt,
      explicitPublishApproval
    });
    res.json({ result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
app.get("/api/analytics", async (req, res) => {
  try {
    const days = Math.min(90, Math.max(7, Number(req.query.days ?? 28)));
    const data = await fetchYouTubeAnalytics(days);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
async function startServer() {
  reconcileInterruptedJobs();
  startBackgroundScheduler();
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path4.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path4.join(distDir, "index.html"));
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`AI YouTube Agent running on http://0.0.0.0:${PORT}`);
  });
}
if (process.env.SKIP_SERVER_LISTEN !== "1") {
  startServer();
}
export {
  app
};
