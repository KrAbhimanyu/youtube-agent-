import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt_agent_workflow_test_'));
process.env.SKIP_SERVER_LISTEN = '1';
process.env.YT_AGENT_DB_PATH = path.join(tmpDir, 'test.db');
process.env.AUTH_RATE_LIMIT_MAX = '100';

const { app } = await import('../server.ts');
const { db, getProjectDir } = await import('../server/db.ts');

let server: http.Server;
let baseUrl = '';
let authToken = '';
let authCookie = '';
const createdProjectIds: string[] = [];
const createdIdeaIds: string[] = [];

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${authToken}`,
    ...extra,
  };
}

before(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  // Verify initial unauthenticated requests are blocked on protected routes
  for (const protectedPath of [
    '/api/projects',
    '/api/settings',
    '/api/youtube/status',
    '/api/projects/proj_missing/video',
    '/api/projects/proj_missing/assets/thumb_0.png',
  ]) {
    const res = await fetch(`${baseUrl}${protectedPath}`);
    assert.equal(res.status, 401, `Expected 401 on unauthenticated ${protectedPath}`);
  }

  // Initial setup + login session
  const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'Stage1StrongPassword!' }),
  });
  assert.equal(setupRes.status, 201);
  const setupBody = (await setupRes.json()) as { token: string; authenticated: boolean };
  assert.equal(setupBody.authenticated, true);
  assert.ok(setupBody.token);
  authToken = setupBody.token;

  const setCookie = setupRes.headers.get('set-cookie') || '';
  assert.match(setCookie, /HttpOnly/i);
  authCookie = setCookie.split(';')[0];
});

after(async () => {
  for (const id of createdProjectIds) {
    db.prepare(`DELETE FROM projects WHERE id = ?`).run(id);
    db.prepare(`DELETE FROM job_logs WHERE project_id = ?`).run(id);
    fs.rmSync(getProjectDir(id), { recursive: true, force: true });
  }
  for (const id of createdIdeaIds) {
    db.prepare(`DELETE FROM saved_ideas WHERE id = ?`).run(id);
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    db.close();
  } catch {
    // Ignore close errors
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('API health, auth guards, settings, and saved ideas endpoints work end-to-end', async () => {
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as {
    ok: boolean;
    ffmpegAvailable: boolean;
    authConfigured: boolean;
  };
  assert.equal(health.ok, true);
  assert.equal(health.ffmpegAvailable, true);
  assert.equal(health.authConfigured, true);

  // Duplicate setup must be blocked (403)
  const dupSetupRes = await fetch(`${baseUrl}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'AnotherPassword123!' }),
  });
  assert.equal(dupSetupRes.status, 403);

  const settingsRes = await fetch(`${baseUrl}/api/settings`, {
    headers: authHeaders(),
  });
  assert.equal(settingsRes.status, 200);
  const settingsData = (await settingsRes.json()) as { settings: { defaultVoiceName: string } };
  assert.ok(settingsData.settings.defaultVoiceName);

  // Also works via HttpOnly cookie alone
  const cookieSettingsRes = await fetch(`${baseUrl}/api/settings`, {
    headers: { Cookie: authCookie },
  });
  assert.equal(cookieSettingsRes.status, 200);

  const ideaRes = await fetch(`${baseUrl}/api/saved-ideas`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      niche: 'Developer Tools',
      topic: 'Local SQLite',
      title: 'Why SQLite Scales Further Than You Think',
      hook: 'Most apps never outgrow a single disk file.',
      angle: 'Concurrency and WAL benchmarks',
      format: 'educational',
      targetKeywords: ['sqlite', 'wal'],
      estimatedRuntimeSec: 60,
    }),
  });
  assert.equal(ideaRes.status, 201);
  const ideaJson = (await ideaRes.json()) as { idea: { id: string; title: string } };
  createdIdeaIds.push(ideaJson.idea.id);

  const listIdeas = (await (
    await fetch(`${baseUrl}/api/saved-ideas`, { headers: authHeaders() })
  ).json()) as {
    savedIdeas: Array<{ id: string }>;
  };
  assert.ok(listIdeas.savedIdeas.some((i) => i.id === ideaJson.idea.id));
});

test('Project creation, script version restore, approval security gate, and upload blocking', async () => {
  const createRes = await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      title: 'API Integration Test Video',
      niche: 'Engineering',
      topic: 'Testing Pipelines',
      format: 'tutorial',
    }),
  });
  assert.equal(createRes.status, 201);
  const { project } = (await createRes.json()) as { project: { id: string } };
  createdProjectIds.push(project.id);

  // Save valid script v1
  const v1Script = [
    {
      sceneIndex: 0,
      sectionLabel: 'Hook',
      narration: 'Version one narration for testing rollback safety.',
      onScreenText: 'Version One',
      visualConcept: 'Diagram',
      graphicType: 'hero_stat',
      cameraMotion: 'zoom_in',
    },
  ];
  const patch1 = await fetch(`${baseUrl}/api/projects/${project.id}`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ script: v1Script, saveVersionSnapshot: true }),
  });
  assert.equal(patch1.status, 200);
  const patch1Body = (await patch1.json()) as {
    project: { script: Array<{ sceneId: string }> };
  };
  assert.match(patch1Body.project.script[0].sceneId, /^sc_/);

  // Check version history created
  const verRes = (await (
    await fetch(`${baseUrl}/api/projects/${project.id}/versions`, { headers: authHeaders() })
  ).json()) as {
    versions: Array<{ id: string; version_number: number }>;
  };
  assert.equal(verRes.versions.length, 1);

  // Overwrite with v2 then restore v1
  await fetch(`${baseUrl}/api/projects/${project.id}`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      script: [{ ...patch1Body.project.script[0], narration: 'Version two edited text.' }],
      saveVersionSnapshot: true,
    }),
  });

  const restoreRes = await fetch(
    `${baseUrl}/api/projects/${project.id}/versions/${verRes.versions[0].id}/restore`,
    { method: 'POST', headers: authHeaders() }
  );
  assert.equal(restoreRes.status, 200);
  const restored = (await restoreRes.json()) as {
    project: { script: Array<{ narration: string; sceneId: string }> };
  };
  assert.equal(restored.project.script[0].narration, v1Script[0].narration);
  assert.ok(restored.project.script[0].sceneId);

  // Security Gate 1: Cannot approve project without passing QA
  const approveRes = await fetch(`${baseUrl}/api/projects/${project.id}/approve`, {
    method: 'POST',
    headers: authHeaders(),
  });
  assert.equal(approveRes.status, 400);

  // Security Gate 2: Cannot start upload for unapproved project
  const uploadRes = await fetch(`${baseUrl}/api/uploads`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ projectId: project.id, visibility: 'private' }),
  });
  assert.equal(uploadRes.status, 400);

  // Security Gate 3: Cannot request 'public' on initial upload
  const publicInitRes = await fetch(`${baseUrl}/api/uploads`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ projectId: project.id, visibility: 'public' }),
  });
  assert.equal(publicInitRes.status, 400);
  const publicBody = (await publicInitRes.json()) as { error: string };
  assert.match(publicBody.error, /Private or Unlisted/i);

  // Security Gate 4: OAuth callback rejects forged/unknown CSRF state
  const badOauthRes = await fetch(
    `${baseUrl}/auth/youtube/callback?code=fake_code&state=forged_state_123`
  );
  assert.equal(badOauthRes.status, 400);

  // Security Gate 5: Path traversal via project ID blocked cleanly
  const traversalRes = await fetch(`${baseUrl}/api/projects/..%2Fetc/video`, {
    headers: authHeaders(),
  });
  assert.equal(traversalRes.status, 400);
});
