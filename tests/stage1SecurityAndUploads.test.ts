import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt_agent_stage1_test_'));
process.env.SKIP_SERVER_LISTEN = '1';
process.env.YT_AGENT_DB_PATH = path.join(tmpDir, 'test.db');
process.env.TOKEN_ENCRYPTION_KEY = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
process.env.YOUTUBE_CLIENT_ID = 'test-yt-client-id';
process.env.YOUTUBE_CLIENT_SECRET = 'test-yt-client-secret';
process.env.AUTH_RATE_LIMIT_MAX = '4';
process.env.API_RATE_LIMIT_MAX = '500';

const { app } = await import('../server.ts');
const { resetRateLimiters } = await import('../server/auth.ts');
const { encryptToken, isTokenEncrypted } = await import('../server/crypto.ts');
const { db, getProjectDir, resolveSafeProjectFile } = await import('../server/db.ts');
const {
  UploadConflictError,
  createYouTubeAuthUrl,
  extractAssetFilenameFromUrlPath,
  getConnectedChannelSummary,
  getValidAccessToken,
  resolveProjectThumbnailFile,
  runResumableUpload,
  uploadThumbnailToYouTube,
} = await import('../server/youtube.ts');
const { buildThumbnailSvg, renderSvgFileToPng } = await import('../server/svgRenderer.ts');

let server: http.Server;
let baseUrl = '';
let authToken = '';
let authCookie = '';

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${authToken}`,
    ...extra,
  };
}

async function generateTestWav(durationSec = 1.6, freq = 360): Promise<Buffer> {
  const outPath = path.join(tmpDir, `sine_${Date.now()}_${Math.random().toString(16).slice(2)}.wav`);
  try {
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
    return fs.readFileSync(outPath);
  } finally {
    fs.rmSync(outPath, { force: true });
  }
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
    body: JSON.stringify({ password: 'Stage1MasterPassword!' }),
  });
  assert.equal(setupRes.status, 201);
  const setupJson = (await setupRes.json()) as { token: string };
  authToken = setupJson.token;
  authCookie = (setupRes.headers.get('set-cookie') || '').split(';')[0];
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
// P0-1: YouTube Thumbnail Upload Path Resolution (Query String / Fragment)
// =========================================================================
test('P0-1: strips query strings/fragments, blocks traversal, never silently skips, and uploads exact thumbnail bytes', async () => {
  const projId = `proj_p01_${Date.now()}`;
  const dir = getProjectDir(projId);
  const originalFetch = globalThis.fetch;

  try {
    assert.equal(
      extractAssetFilenameFromUrlPath(`/api/projects/${projId}/assets/thumb_1.png?v=1710000000`),
      'thumb_1.png'
    );
    assert.equal(
      extractAssetFilenameFromUrlPath(`/api/projects/${projId}/assets/custom_thumb.jpg?v=99#preview`),
      'custom_thumb.jpg'
    );
    assert.throws(
      () => extractAssetFilenameFromUrlPath(`/api/projects/${projId}/assets/..`),
      /Invalid asset filename/
    );

    const thumbPath = resolveSafeProjectFile(projId, 'thumb_1.png');
    renderSvgFileToPng(
      buildThumbnailSvg({
        id: 'thumb_1',
        headline: 'QUERY STRIPPED',
        sublabel: 'Exact Bytes',
        badgeText: 'P0-1',
        primaryColor: '#EF4444',
        backgroundColor: '#090D16',
        compositionStyle: 'bold_split',
      }),
      thumbPath,
      1280
    );

    // Works both WITH and WITHOUT query string + fragment
    const resolvedNoQuery = resolveProjectThumbnailFile(
      projId,
      `/api/projects/${projId}/assets/thumb_1.png`
    );
    const resolvedWithQuery = resolveProjectThumbnailFile(
      projId,
      `/api/projects/${projId}/assets/thumb_1.png?v=1712345678#hash`
    );
    assert.equal(resolvedNoQuery, thumbPath);
    assert.equal(resolvedWithQuery, thumbPath);

    // Missing thumbnail must explicitly throw rather than silently skipping
    assert.throws(
      () =>
        resolveProjectThumbnailFile(projId, `/api/projects/${projId}/assets/missing_thumb.png?v=1`),
      /does not exist/
    );

    // Create master.mp4 + approved project + connected encrypted OAuth account + queued upload job
    const masterFile = resolveSafeProjectFile(projId, 'master.mp4');
    const mp4Bytes = Buffer.from('fake-mp4-stream-bytes-for-upload-test');
    fs.writeFileSync(masterFile, mp4Bytes);

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (
        id, title, niche, topic, seo_json, qa_json, thumbnail_path,
        video_path, video_hash, approved_for_upload, created_at, updated_at
      ) VALUES (?, 'Thumb Regression Video', 'Tech', 'YouTube API', ?, ?, ?, ?, 'hash123', 1, ?, ?)`
    ).run(
      projId,
      JSON.stringify({ title: 'Thumb Regression Video', description: 'Desc', tags: ['test'] }),
      JSON.stringify({ passed: true }),
      `/api/projects/${projId}/assets/thumb_1.png?v=1712345678#crop`,
      `/api/projects/${projId}/video?v=1712345678`,
      now,
      now
    );

    db.prepare(
      `INSERT OR REPLACE INTO youtube_accounts (
        id, channel_id, channel_title, access_token, refresh_token, token_expiry, scopes, updated_at
      ) VALUES ('primary', 'UC_TEST_1', 'Test Channel', ?, ?, ?, 'youtube.upload', ?)`
    ).run(
      encryptToken('ya29.mock_access'),
      encryptToken('1//mock_refresh'),
      Date.now() + 3600_000,
      now
    );

    const jobId = `upl_p01_${Date.now()}`;
    db.prepare(
      `INSERT INTO upload_jobs (
        id, project_id, idempotency_key, total_bytes, visibility, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'private', 'queued', ?, ?)`
    ).run(jobId, projId, `${projId}:hash123`, mp4Bytes.byteLength, now, now);

    // Mock Google APIs for upload + thumbnail set
    let capturedThumbUrl = '';
    let capturedThumbBody: Uint8Array | null = null;
    let capturedThumbMime = '';

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable')) {
        return new Response(null, {
          status: 200,
          headers: { Location: 'https://upload.example.com/resumable/session_abc' },
        });
      }
      if (url === 'https://upload.example.com/resumable/session_abc') {
        return new Response(JSON.stringify({ id: 'yt_vid_999' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/thumbnails/set')) {
        capturedThumbUrl = url;
        capturedThumbMime = new Headers(init?.headers).get('content-type') || '';
        capturedThumbBody = init?.body ? new Uint8Array(init.body as Buffer) : null;
        return new Response(JSON.stringify({ kind: 'youtube#thumbnailSetResponse' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected external fetch in test: ${url}`);
    }) as typeof fetch;

    await runResumableUpload(jobId);

    assert.equal(capturedThumbUrl, 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=yt_vid_999');
    assert.equal(capturedThumbMime, 'image/png');
    assert.ok(capturedThumbBody);
    assert.deepEqual(Buffer.from(capturedThumbBody), fs.readFileSync(thumbPath));

    const finishedJob = db
      .prepare(`SELECT youtube_video_id, thumbnail_uploaded, status FROM upload_jobs WHERE id = ?`)
      .get(jobId) as { youtube_video_id: string; thumbnail_uploaded: number; status: string };
    assert.equal(finishedJob.youtube_video_id, 'yt_vid_999');
    assert.equal(finishedJob.thumbnail_uploaded, 1);
    assert.equal(finishedJob.status, 'uploaded');

    await assert.rejects(
      () => uploadThumbnailToYouTube('yt_vid_999', path.join(dir, 'does_not_exist.png')),
      /Thumbnail file not found/
    );
  } finally {
    globalThis.fetch = originalFetch;
    db.prepare(`DELETE FROM youtube_accounts WHERE id = 'primary'`).run();
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(projId);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =========================================================================
// P0-3: Cookie CSRF Protection, Rate Limiting & Logout Invalidation
// =========================================================================
test('P0-3: enforces CSRF origin check on cookie mutations, rate-limits auth endpoints, and invalidates logout', async () => {
  resetRateLimiters();

  // Cookie-authenticated mutation with mismatched Origin MUST return 403
  const csrfBadOrigin = await fetch(`${baseUrl}/api/settings`, {
    method: 'PATCH',
    headers: {
      Cookie: authCookie,
      Origin: 'https://evil-attacker.example',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ defaultDurationSec: 90 }),
  });
  assert.equal(csrfBadOrigin.status, 403);

  // Cookie-authenticated mutation with matching Origin succeeds
  const csrfGoodOrigin = await fetch(`${baseUrl}/api/settings`, {
    method: 'PATCH',
    headers: {
      Cookie: authCookie,
      Origin: baseUrl,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ defaultDurationSec: 75 }),
  });
  assert.equal(csrfGoodOrigin.status, 200);

  // Auth rate limiter returns 429 after AUTH_RATE_LIMIT_MAX (4) attempts
  for (let i = 0; i < 4; i++) {
    const failLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'WrongPassword!' }),
    });
    assert.equal(failLogin.status, 401);
  }
  const throttled = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'WrongPassword!' }),
  });
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('retry-after')) >= 1);

  resetRateLimiters();

  // Logout invalidates the session token
  const tempLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'Stage1MasterPassword!' }),
  });
  assert.equal(tempLogin.status, 200);
  const { token: tempToken } = (await tempLogin.json()) as { token: string };

  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tempToken}` },
  });
  assert.equal(logoutRes.status, 200);

  const afterLogout = await fetch(`${baseUrl}/api/projects`, {
    headers: { Authorization: `Bearer ${tempToken}` },
  });
  assert.equal(afterLogout.status, 401);
});

// =========================================================================
// P0-4: OAuth Token Key Rotation & No-Secret Channel Summary
// =========================================================================
test('P0-4: rotates encrypted tokens cleanly and never exposes raw tokens in channel summary', async () => {
  const oldKey = '1111111111111111111111111111111111111111111111111111111111111111';
  const newKey = '2222222222222222222222222222222222222222222222222222222222222222';
  const origPrimary = process.env.TOKEN_ENCRYPTION_KEY;
  const origPrev = process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS;

  try {
    // Encrypt with old key
    process.env.TOKEN_ENCRYPTION_KEY = oldKey;
    delete process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS;
    const oldEncAccess = encryptToken('ya29.rotated_access_token');
    const oldEncRefresh = encryptToken('1//rotated_refresh_token');

    const now = new Date().toISOString();
    db.prepare(
      `INSERT OR REPLACE INTO youtube_accounts (
        id, channel_id, channel_title, access_token, refresh_token, token_expiry, scopes, updated_at
      ) VALUES ('primary', 'UC_ROT', 'Rotation Channel', ?, ?, ?, 'youtube', ?)`
    ).run(oldEncAccess, oldEncRefresh, Date.now() + 3600_000, now);

    // Rotate to newKey while providing oldKey as TOKEN_ENCRYPTION_KEY_PREVIOUS
    process.env.TOKEN_ENCRYPTION_KEY = newKey;
    process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS = oldKey;

    const summary = getConnectedChannelSummary();
    assert.ok(summary);
    assert.equal(summary.needsReconnect, false);
    assert.equal(summary.tokenEncrypted, true);
    assert.equal('access_token' in summary, false);
    assert.equal('refresh_token' in summary, false);

    // Calling getValidAccessToken seamlessly re-encrypts DB row using newKey
    const token = await getValidAccessToken();
    assert.equal(token, 'ya29.rotated_access_token');

    delete process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS;
    const updatedRow = db
      .prepare(`SELECT access_token FROM youtube_accounts WHERE id = 'primary'`)
      .get() as { access_token: string };
    assert.equal(isTokenEncrypted(updatedRow.access_token), true);
    assert.notEqual(updatedRow.access_token, oldEncAccess);
    assert.equal(await getValidAccessToken(), 'ya29.rotated_access_token');

    // If key is lost, summary marks needsReconnect=true and preserves row without throwing
    process.env.TOKEN_ENCRYPTION_KEY = '3333333333333333333333333333333333333333333333333333333333333333';
    const brokenSummary = getConnectedChannelSummary();
    assert.ok(brokenSummary);
    assert.equal(brokenSummary.needsReconnect, true);
    assert.match(brokenSummary.tokenError || '', /Unable to decrypt/);
  } finally {
    process.env.TOKEN_ENCRYPTION_KEY = origPrimary;
    if (origPrev === undefined) delete process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS;
    else process.env.TOKEN_ENCRYPTION_KEY_PREVIOUS = origPrev;
    db.prepare(`DELETE FROM youtube_accounts WHERE id = 'primary'`).run();
  }
});

// =========================================================================
// P1-5: Concurrent & Duplicate Upload Locking (409 Conflict)
// =========================================================================
test('P1-5: prevents concurrent and duplicate uploads with 409 Conflict', async () => {
  const projId = `proj_p15_${Date.now()}`;
  const dir = getProjectDir(projId);
  const originalFetch = globalThis.fetch;

  try {
    const masterFile = resolveSafeProjectFile(projId, 'master.mp4');
    fs.writeFileSync(masterFile, Buffer.from('concurrent-upload-test-mp4'));

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (
        id, title, niche, topic, seo_json, qa_json, video_path, video_hash,
        approved_for_upload, created_at, updated_at
      ) VALUES (?, 'Upload Lock Test', 'Tech', 'Locks', '{}', '{"passed":true}', 'v.mp4', 'lockhash1', 1, ?, ?)`
    ).run(projId, now, now);

    db.prepare(
      `INSERT OR REPLACE INTO youtube_accounts (
        id, channel_id, channel_title, access_token, refresh_token, token_expiry, scopes, updated_at
      ) VALUES ('primary', 'UC_LOCK', 'Lock Channel', ?, ?, ?, 'youtube.upload', ?)`
    ).run(encryptToken('ya29.lock'), encryptToken('1//lock'), Date.now() + 3600_000, now);

    const jobId = `upl_lock_${Date.now()}`;
    db.prepare(
      `INSERT INTO upload_jobs (
        id, project_id, idempotency_key, total_bytes, visibility, status, created_at, updated_at
      ) VALUES (?, ?, ?, 26, 'private', 'queued', ?, ?)`
    ).run(jobId, projId, `${projId}:lockhash1`, now, now);

    let releaseUpload!: () => void;
    const holdPromise = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(baseUrl)) {
        return originalFetch(input, init);
      }
      if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable')) {
        await holdPromise;
        return new Response(null, {
          status: 200,
          headers: { Location: 'https://upload.example.com/resumable/lock_sess' },
        });
      }
      if (url === 'https://upload.example.com/resumable/lock_sess') {
        return new Response(JSON.stringify({ id: 'yt_vid_lock_1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const firstRun = runResumableUpload(jobId);
    // Yield a microtask so firstRun enters activeUploadJobs & claim transaction
    await new Promise((r) => setTimeout(r, 25));

    // Concurrent direct call must reject with UploadConflictError
    await assert.rejects(() => runResumableUpload(jobId), UploadConflictError);

    // Concurrent HTTP resume & POST /api/uploads must both return 409 Conflict
    const resumeConflict = await fetch(`${baseUrl}/api/uploads/${jobId}/resume`, {
      method: 'POST',
      headers: authHeaders(),
    });
    assert.equal(resumeConflict.status, 409);

    const createConflict = await fetch(`${baseUrl}/api/uploads`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ projectId: projId, visibility: 'private' }),
    });
    assert.equal(createConflict.status, 409);

    releaseUpload();
    await firstRun;

    // Duplicate upload after completion must also return 409
    const postCompleteConflict = await fetch(`${baseUrl}/api/uploads`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ projectId: projId, visibility: 'private' }),
    });
    assert.equal(postCompleteConflict.status, 409);
  } finally {
    globalThis.fetch = originalFetch;
    db.prepare(`DELETE FROM youtube_accounts WHERE id = 'primary'`).run();
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(projId);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =========================================================================
// P1-6 & P0-2: Partial TTS Persistence, Retry Remaining, & Stable Custom Upload
// =========================================================================
test('P1-6 & P0-2: preserves completed scene WAVs on mid-run TTS failure and skips them on onlyFailed retry', async () => {
  const createRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      title: 'Partial TTS & Reorder Test',
      niche: 'Engineering',
      topic: 'Resilience',
    }),
  });
  assert.equal(createRes.status, 201);
  const { project } = (await createRes.json()) as { project: { id: string } };
  const projId = project.id;

  const originalTts = app.locals.generateSpeechWav;

  try {
    const patchRes = await fetch(`${baseUrl}/api/projects/${projId}`, {
      method: 'PATCH',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        script: [
          {
            sceneIndex: 0,
            sectionLabel: 'Intro',
            narration: 'Scene zero narrates smoothly and succeeds.',
            onScreenText: 'Intro',
            visualConcept: 'Diagram 0',
          },
          {
            sceneIndex: 1,
            sectionLabel: 'Core',
            narration: 'Scene one triggers a simulated TTS transient outage.',
            onScreenText: 'Core',
            visualConcept: 'Diagram 1',
          },
          {
            sceneIndex: 2,
            sectionLabel: 'Outro',
            narration: 'Scene two completes on the retry pass.',
            onScreenText: 'Outro',
            visualConcept: 'Diagram 2',
          },
        ],
      }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()) as {
      project: { script: Array<{ sceneId: string; narration: string }> };
    };
    const [s0, s1, s2] = patched.project.script;

    const wavSample = await generateTestWav(1.6, 360);
    const ttsCallsFirst: string[] = [];
    app.locals.generateSpeechWav = async (narration: string) => {
      ttsCallsFirst.push(narration);
      if (narration.includes('simulated TTS transient outage')) {
        throw new Error('Simulated 429 TTS quota error');
      }
      return wavSample;
    };

    const failRun = await fetch(`${baseUrl}/api/projects/${projId}/voiceovers`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ voiceName: 'Charon' }),
    });
    assert.equal(failRun.status, 500);
    const failBody = (await failRun.json()) as {
      completedCount: number;
      failedSceneId: string;
      project: {
        script: Array<{ sceneId: string; voiceStatus: string; voiceError?: string; audioPath?: string }>;
      };
    };
    assert.equal(failBody.completedCount, 1);
    assert.equal(failBody.failedSceneId, s1.sceneId);
    assert.equal(failBody.project.script[0].voiceStatus, 'ready');
    assert.equal(failBody.project.script[1].voiceStatus, 'failed');
    assert.match(failBody.project.script[1].voiceError || '', /Simulated 429/);
    assert.equal(failBody.project.script[2].voiceStatus, 'pending');
    assert.ok(fs.existsSync(resolveSafeProjectFile(projId, `scene_${s0.sceneId}.wav`)));

    // Retry ONLY failed/pending scenes -> Scene 0 MUST NOT be re-synthesized
    const ttsCallsRetry: string[] = [];
    app.locals.generateSpeechWav = async (narration: string) => {
      ttsCallsRetry.push(narration);
      return wavSample;
    };

    const retryRes = await fetch(`${baseUrl}/api/projects/${projId}/voiceovers`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ voiceName: 'Charon', onlyFailed: true }),
    });
    assert.equal(retryRes.status, 200);
    assert.equal(ttsCallsRetry.length, 2);
    assert.equal(ttsCallsRetry.includes(s0.narration), false);
    assert.equal(ttsCallsRetry.includes(s1.narration), true);
    assert.equal(ttsCallsRetry.includes(s2.narration), true);

    const retryBody = (await retryRes.json()) as {
      project: { script: Array<{ sceneId: string; voiceStatus: string }> };
    };
    assert.ok(retryBody.project.script.every((s) => s.voiceStatus === 'ready'));

    // Reorder scenes so s2 is index 0, and upload custom PNG targeted by sceneId s2.sceneId
    const reorderRes = await fetch(`${baseUrl}/api/projects/${projId}`, {
      method: 'PATCH',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        script: [s2, s0],
      }),
    });
    assert.equal(reorderRes.status, 200);

    // Create tiny 640x360 PNG to test custom-asset targeted by sceneId
    const customPngPath = path.join(tmpDir, 'custom_640x360.png');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x10b981:s=640x360:d=1',
      '-frames:v',
      '1',
      customPngPath,
    ]);
    const customDataUrl = `data:image/png;base64,${fs.readFileSync(customPngPath).toString('base64')}`;
    const uploadAssetRes = await fetch(`${baseUrl}/api/projects/${projId}/custom-asset`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        kind: 'scene',
        sceneId: s2.sceneId,
        dataUrl: customDataUrl,
      }),
    });
    assert.equal(uploadAssetRes.status, 200);
    const assetJson = (await uploadAssetRes.json()) as {
      project: { script: Array<{ sceneId: string; imagePath: string }> };
    };
    assert.equal(assetJson.project.script[0].sceneId, s2.sceneId);
    assert.match(assetJson.project.script[0].imagePath, new RegExp(`scene_${s2.sceneId}\\.png`));
  } finally {
    if (originalTts === undefined) delete app.locals.generateSpeechWav;
    else app.locals.generateSpeechWav = originalTts;
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(projId);
    db.prepare(`DELETE FROM job_logs WHERE project_id = ?`).run(projId);
    fs.rmSync(getProjectDir(projId), { recursive: true, force: true });
  }
});

// =========================================================================
// P1-8: Strict HTTP Range Validation (206 / 416) & Stream Serving
// =========================================================================
test('P1-8: handles valid byte ranges with 206 and rejects invalid or out-of-bounds ranges with 416', async () => {
  const projId = `proj_range_${Date.now()}`;
  const dir = getProjectDir(projId);
  try {
    const payload = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz');
    fs.writeFileSync(resolveSafeProjectFile(projId, 'master.mp4'), payload);

    const r1 = await fetch(`${baseUrl}/api/projects/${projId}/video`, {
      headers: authHeaders({ Range: 'bytes=0-9' }),
    });
    assert.equal(r1.status, 206);
    assert.equal(r1.headers.get('content-range'), `bytes 0-9/${payload.byteLength}`);
    assert.equal(await r1.text(), '0123456789');

    const rSuffix = await fetch(`${baseUrl}/api/projects/${projId}/video`, {
      headers: authHeaders({ Range: 'bytes=-5' }),
    });
    assert.equal(rSuffix.status, 206);
    assert.equal(await rSuffix.text(), 'vwxyz');

    for (const badRange of [
      'bytes=99999-100010',
      'bytes=20-10',
      'bytes=-',
      'bytes=0-5,10-15',
      'bytes=abc-def',
      'items=0-10',
    ]) {
      const badRes = await fetch(`${baseUrl}/api/projects/${projId}/video`, {
        headers: authHeaders({ Range: badRange }),
      });
      assert.equal(badRes.status, 416, `Expected 416 for Range "${badRange}"`);
      assert.equal(badRes.headers.get('content-range'), `bytes */${payload.byteLength}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =========================================================================
// P1-9: Exact OAuth postMessage Target Origin & Zero Token Leakage
// =========================================================================
test('P1-9: OAuth callback targets exact validated origin in postMessage and never emits wildcard *', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // 1. Error callback with state created from baseUrl
    const authUrl1 = new URL(createYouTubeAuthUrl(baseUrl, baseUrl));
    const state1 = authUrl1.searchParams.get('state')!;
    const errRes = await fetch(
      `${baseUrl}/auth/youtube/callback?error=access_denied&state=${encodeURIComponent(state1)}`
    );
    assert.equal(errRes.status, 400);
    const errHtml = await errRes.text();
    assert.ok(errHtml.includes(JSON.stringify(baseUrl)));
    assert.equal(errHtml.includes(", '*')"), false);
    assert.equal(errHtml.includes(', "*")'), false);

    // 2. Successful OAuth callback mocks Google token & channel endpoints
    const authUrl2 = new URL(createYouTubeAuthUrl(baseUrl, baseUrl));
    const state2 = authUrl2.searchParams.get('state')!;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(baseUrl)) {
        return originalFetch(input, init);
      }
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({
            access_token: 'ya29.secret_oauth_token_must_not_leak',
            refresh_token: '1//secret_refresh_token_must_not_leak',
            expires_in: 3600,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'UC_ORIGIN_OK',
                snippet: { title: 'Verified Origin Channel', customUrl: '@verified' },
                statistics: { subscriberCount: '100', videoCount: '5', viewCount: '2000' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const okRes = await fetch(
      `${baseUrl}/auth/youtube/callback?code=auth_code_123&state=${encodeURIComponent(state2)}`
    );
    assert.equal(okRes.status, 200);
    const okHtml = await okRes.text();
    assert.ok(okHtml.includes('YOUTUBE_OAUTH_SUCCESS'));
    assert.ok(okHtml.includes(JSON.stringify(baseUrl)));
    assert.equal(okHtml.includes(", '*')"), false);
    assert.equal(okHtml.includes(', "*")'), false);
    assert.equal(okHtml.includes('ya29.secret_oauth_token_must_not_leak'), false);
    assert.equal(okHtml.includes('1//secret_refresh_token_must_not_leak'), false);
  } finally {
    globalThis.fetch = originalFetch;
    db.prepare(`DELETE FROM youtube_accounts WHERE id = 'primary'`).run();
  }
});
