import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { after } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt_agent_db_test_'));
process.env.YT_AGENT_DB_PATH = path.join(tmpDir, 'test.db');
process.env.TOKEN_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const {
  assertSafeId,
  db,
  getAppSettings,
  getProjectDir,
  migrateLegacyScenesAndAssets,
  migratePlaintextYouTubeTokens,
  reconcileInterruptedJobs,
  resolveSafeProjectFile,
  runDatabaseMigrations,
  updateAppSettings,
  withTransaction,
} = await import('../server/db.ts');
const { decryptToken, encryptToken, isTokenEncrypted } = await import('../server/crypto.ts');

after(() => {
  try {
    db.close();
  } catch {
    // Ignore close errors
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('idempotent migrations preserve existing rows and create Stage 1 schema tables', () => {
  const tmpDbPath = path.join(tmpDir, `mig_${Date.now()}.db`);
  const tmpDb = new DatabaseSync(tmpDbPath);

  try {
    tmpDb.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        niche TEXT NOT NULL,
        topic TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO projects (id, title, niche, topic, created_at, updated_at)
      VALUES ('proj_legacy1', 'Legacy Project', 'Tech', 'SQLite', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    `);

    runDatabaseMigrations(tmpDb);

    const row = tmpDb.prepare(`SELECT title FROM projects WHERE id = 'proj_legacy1'`).get() as {
      title: string;
    };
    assert.equal(row.title, 'Legacy Project');

    const tables = tmpDb
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .all() as Array<{ name: string }>;
    const names = new Set(tables.map((t) => t.name));
    assert.ok(names.has('saved_ideas'));
    assert.ok(names.has('script_versions'));
    assert.ok(names.has('app_settings'));
    assert.ok(names.has('auth_credentials'));
    assert.ok(names.has('auth_sessions'));
  } finally {
    tmpDb.close();
    fs.rmSync(tmpDbPath, { force: true });
  }
});

test('withTransaction commits atomically and rolls back cleanly on error', () => {
  const now = new Date().toISOString();
  const ideaId = `idea_tx_${Date.now()}`;

  assert.throws(() => {
    withTransaction((trx) => {
      trx
        .prepare(
          `INSERT INTO saved_ideas (id, niche, topic, title, created_at)
           VALUES (?, 'Tech', 'TX', 'Should Rollback', ?)`
        )
        .run(ideaId, now);
      throw new Error('Forced failure inside transaction');
    });
  }, /Forced failure/);

  const row = db.prepare(`SELECT id FROM saved_ideas WHERE id = ?`).get(ideaId);
  assert.equal(row, undefined);
});

test('assertSafeId and resolveSafeProjectFile block path traversal', () => {
  assert.throws(() => assertSafeId('../etc'), /Invalid resource identifier/);
  assert.throws(() => assertSafeId('a/b'), /Invalid resource identifier/);
  const safePath = resolveSafeProjectFile('proj_safe_test1', '../../evil.txt');
  assert.ok(safePath.endsWith(path.join('proj_safe_test1', 'evil.txt')));
  fs.rmSync(path.dirname(safePath), { recursive: true, force: true });
});

test('migrateLegacyScenesAndAssets assigns persistent sceneIds and copies legacy index assets', () => {
  const now = new Date().toISOString();
  const projId = `proj_leg_scene_${Date.now()}`;
  const projDir = getProjectDir(projId);

  try {
    fs.writeFileSync(path.join(projDir, 'scene_0.wav'), Buffer.from('wav-scene-0'));
    fs.writeFileSync(path.join(projDir, 'scene_0.png'), Buffer.from('png-scene-0'));

    const legacyScript = [
      {
        sceneIndex: 0,
        sectionLabel: 'Hook',
        narration: 'Legacy scene zero narration.',
        onScreenText: 'Scene Zero',
        visualConcept: 'Graphic zero',
        audioPath: `/api/projects/${projId}/assets/scene_0.wav?v=123`,
        imagePath: `/api/projects/${projId}/assets/scene_0.png?v=123`,
      },
    ];

    db.prepare(
      `INSERT INTO projects (id, title, niche, topic, script_json, created_at, updated_at)
       VALUES (?, 'Legacy Scene Proj', 'Tech', 'Migration', ?, ?, ?)`
    ).run(projId, JSON.stringify(legacyScript), now, now);

    db.prepare(
      `INSERT INTO script_versions (id, project_id, version_number, source, script_json, created_at)
       VALUES (?, ?, 1, 'ai_generate', ?, ?)`
    ).run(`sver_leg_${Date.now()}`, projId, JSON.stringify(legacyScript), now);

    const migrated = migrateLegacyScenesAndAssets(db);
    assert.ok(migrated >= 1);

    const row = db.prepare(`SELECT script_json FROM projects WHERE id = ?`).get(projId) as {
      script_json: string;
    };
    const scenes = JSON.parse(row.script_json) as Array<{
      sceneId: string;
      audioPath: string;
      imagePath: string;
    }>;
    assert.match(scenes[0].sceneId, /^sc_[0-9a-f]{12}$/);
    assert.match(scenes[0].audioPath, new RegExp(`scene_${scenes[0].sceneId}\\.wav\\?v=123$`));
    assert.match(scenes[0].imagePath, new RegExp(`scene_${scenes[0].sceneId}\\.png\\?v=123$`));

    assert.equal(
      fs.readFileSync(path.join(projDir, `scene_${scenes[0].sceneId}.wav`), 'utf8'),
      'wav-scene-0'
    );
    assert.equal(
      fs.readFileSync(path.join(projDir, `scene_${scenes[0].sceneId}.png`), 'utf8'),
      'png-scene-0'
    );
  } finally {
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(projId);
    fs.rmSync(projDir, { recursive: true, force: true });
  }
});

test('migratePlaintextYouTubeTokens encrypts plaintext tokens and preserves undecryptable rows', () => {
  const now = new Date().toISOString();
  try {
    db.prepare(
      `INSERT OR REPLACE INTO youtube_accounts (
        id, channel_id, channel_title, access_token, refresh_token, token_expiry, scopes, updated_at
      ) VALUES ('primary', 'UC_MIG', 'Migration Channel', 'ya29.plain_access', '1//plain_refresh', ?, 'youtube', ?)`
    ).run(Date.now() + 3600_000, now);

    const res1 = migratePlaintextYouTubeTokens(db);
    assert.equal(res1.migratedCount, 1);

    const row = db
      .prepare(`SELECT access_token, refresh_token FROM youtube_accounts WHERE id = 'primary'`)
      .get() as { access_token: string; refresh_token: string };
    assert.equal(isTokenEncrypted(row.access_token), true);
    assert.equal(isTokenEncrypted(row.refresh_token), true);
    assert.equal(decryptToken(row.access_token).plaintext, 'ya29.plain_access');
    assert.equal(decryptToken(row.refresh_token).plaintext, '1//plain_refresh');

    // Now simulate an account encrypted under an unknown/old lost key -> record MUST be preserved
    const wrongCipher = encryptToken('secret-with-current');
    const prevKey = process.env.TOKEN_ENCRYPTION_KEY;
    process.env.TOKEN_ENCRYPTION_KEY = 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff';
    try {
      db.prepare(`UPDATE youtube_accounts SET access_token = ? WHERE id = 'primary'`).run(wrongCipher);
      const res2 = migratePlaintextYouTubeTokens(db);
      assert.equal(res2.unreadableCount, 1);
      const preserved = db
        .prepare(`SELECT channel_id FROM youtube_accounts WHERE id = 'primary'`)
        .get() as { channel_id: string } | undefined;
      assert.equal(preserved?.channel_id, 'UC_MIG');
    } finally {
      process.env.TOKEN_ENCRYPTION_KEY = prevKey;
    }
  } finally {
    db.prepare(`DELETE FROM youtube_accounts WHERE id = 'primary'`).run();
  }
});

test('reconcileInterruptedJobs recovers mid-upload jobs after restart without losing byte offsets', () => {
  const now = new Date().toISOString();
  const projId = `proj_rec_${Date.now()}`;
  const jobId = `upl_rec_${Date.now()}`;

  try {
    db.prepare(
      `INSERT INTO projects (id, title, niche, topic, created_at, updated_at)
       VALUES (?, 'Recovery Test', 'Tech', 'Recovery', ?, ?)`
    ).run(projId, now, now);

    db.prepare(
      `INSERT INTO upload_jobs (
        id, project_id, idempotency_key, resumable_session_uri, bytes_uploaded,
        total_bytes, visibility, status, created_at, updated_at
      ) VALUES (?, ?, ?, 'https://upload.example/resumable/123', 4194304, 8388608, 'private', 'uploading', ?, ?)`
    ).run(jobId, projId, `${projId}:hash1`, now, now);

    const recoveredCount = reconcileInterruptedJobs();
    assert.ok(recoveredCount >= 1);

    const job = db.prepare(`SELECT * FROM upload_jobs WHERE id = ?`).get(jobId) as {
      status: string;
      resumable_session_uri: string;
      bytes_uploaded: number;
      last_error: string;
    };
    assert.equal(job.status, 'failed');
    assert.equal(job.resumable_session_uri, 'https://upload.example/resumable/123');
    assert.equal(job.bytes_uploaded, 4194304);
    assert.match(job.last_error, /Server restarted/);
  } finally {
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(projId);
    db.prepare(`DELETE FROM job_logs WHERE project_id = ?`).run(projId);
  }
});

test('app_settings persists studio default preferences', () => {
  const before = getAppSettings();
  try {
    const updated = updateAppSettings({
      defaultFormat: 'tutorial',
      defaultDurationSec: 90,
      defaultBurnCaptions: false,
    });
    assert.equal(updated.defaultFormat, 'tutorial');
    assert.equal(updated.defaultDurationSec, 90);
    assert.equal(updated.defaultBurnCaptions, false);
  } finally {
    updateAppSettings(before);
  }
});
