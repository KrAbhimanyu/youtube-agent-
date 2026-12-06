import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  decryptToken,
  encryptToken,
  isTokenEncrypted,
  isTokenEncryptionConfigured,
} from './crypto.ts';
import {
  addLog,
  db,
  getQuotaStatus,
  recordQuotaUsage,
  resolveSafeProjectFile,
  withTransaction,
} from './db.ts';
import type { SeoMetadata } from './gemini.ts';

export const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
];

const oauthStates = new Map<
  string,
  { createdAt: number; redirectUri: string; openerOrigin: string }
>();
const activeUploadJobs = new Set<string>();

export class UploadConflictError extends Error {
  public readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = 'UploadConflictError';
  }
}

export function isUploadActive(jobId: string): boolean {
  return activeUploadJobs.has(jobId);
}

export function extractAssetFilenameFromUrlPath(assetPath: string): string {
  const withoutQueryOrHash = String(assetPath ?? '').split(/[?#]/)[0].trim();
  if (!withoutQueryOrHash) {
    throw new Error('Empty asset path.');
  }
  const normalizedSegments = withoutQueryOrHash.replace(/\\/g, '/').split('/').filter(Boolean);
  const lastSegment = normalizedSegments[normalizedSegments.length - 1] ?? '';
  if (
    !lastSegment ||
    lastSegment === '.' ||
    lastSegment === '..' ||
    !/^[a-zA-Z0-9._-]+$/.test(lastSegment)
  ) {
    throw new Error(`Invalid asset filename in path: ${assetPath}`);
  }
  return lastSegment;
}

export function resolveProjectThumbnailFile(projectId: string, thumbnailPath: string): string {
  const thumbName = extractAssetFilenameFromUrlPath(thumbnailPath);
  const resolved = resolveSafeProjectFile(projectId, thumbName);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Resolved thumbnail file does not exist on disk: ${thumbName}`);
  }
  return resolved;
}

export function isYouTubeOAuthConfigured(): boolean {
  const clientId = process.env.YOUTUBE_CLIENT_ID?.trim();
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET?.trim();
  return Boolean(clientId && clientSecret);
}

export function getAppBaseUrl(requestOrigin?: string): string {
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl && envUrl !== 'MY_APP_URL' && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/+$/, '');
  }
  if (requestOrigin && /^https?:\/\//i.test(requestOrigin)) {
    return requestOrigin.replace(/\/+$/, '');
  }
  return 'http://localhost:3000';
}

function normalizeOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

export function getOAuthCallbackUrls(requestOrigin?: string): {
  activeRedirectUri: string;
  devUrl: string;
  sharedUrl: string | null;
} {
  const base = getAppBaseUrl(requestOrigin);
  return {
    activeRedirectUri: `${base}/auth/youtube/callback`,
    devUrl: `${base}/auth/youtube/callback`,
    sharedUrl: process.env.SHARED_APP_URL
      ? `${process.env.SHARED_APP_URL.replace(/\/+$/, '')}/auth/youtube/callback`
      : null,
  };
}

export function createYouTubeAuthUrl(requestOrigin?: string, openerOriginOverride?: string): string {
  const clientId = process.env.YOUTUBE_CLIENT_ID?.trim();
  if (!clientId) {
    throw new Error(
      'YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET are not configured in environment secrets.'
    );
  }
  if (!isTokenEncryptionConfigured()) {
    throw new Error(
      'TOKEN_ENCRYPTION_KEY must be configured (at least 16 characters) before connecting YouTube OAuth so tokens are encrypted at rest.'
    );
  }

  // Clean stale states > 10m
  const now = Date.now();
  for (const [key, val] of oauthStates.entries()) {
    if (now - val.createdAt > 10 * 60 * 1000) oauthStates.delete(key);
  }

  const { activeRedirectUri } = getOAuthCallbackUrls(requestOrigin);
  const openerOrigin =
    (openerOriginOverride ? normalizeOrigin(openerOriginOverride) : null) ||
    (requestOrigin ? normalizeOrigin(requestOrigin) : null) ||
    normalizeOrigin(activeRedirectUri) ||
    'http://localhost:3000';

  const state = crypto.randomBytes(24).toString('hex');
  oauthStates.set(state, { createdAt: now, redirectUri: activeRedirectUri, openerOrigin });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: activeRedirectUri,
    response_type: 'code',
    scope: YOUTUBE_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });

  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export function consumeOAuthStateOrigin(state: string): string | null {
  if (!state) return null;
  const entry = oauthStates.get(state);
  if (!entry) return null;
  oauthStates.delete(state);
  return entry.openerOrigin;
}

export async function handleYouTubeOAuthCallback(code: string, state: string): Promise<{
  channelId: string;
  channelTitle: string;
  targetOrigin: string;
}> {
  const stateEntry = oauthStates.get(state);
  if (!stateEntry) {
    throw new Error('Invalid or expired OAuth state parameter.');
  }
  oauthStates.delete(state);

  if (!isTokenEncryptionConfigured()) {
    throw new Error(
      'TOKEN_ENCRYPTION_KEY is required on the server to encrypt YouTube OAuth tokens.'
    );
  }

  const clientId = process.env.YOUTUBE_CLIENT_ID?.trim();
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error('YouTube OAuth client credentials are missing on the server.');
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: stateEntry.redirectUri,
      grant_type: 'authorization_code',
    }),
  });

  const tokenData = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };

  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(
      tokenData.error_description || tokenData.error || 'Failed to exchange OAuth authorization code.'
    );
  }

  // Fetch channel profile
  const chanRes = await fetch(
    'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true',
    {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    }
  );
  recordQuotaUsage('channels.list', 1);

  const chanData = (await chanRes.json()) as {
    items?: Array<{
      id: string;
      snippet?: {
        title?: string;
        customUrl?: string;
        thumbnails?: { default?: { url?: string }; medium?: { url?: string } };
      };
      statistics?: {
        subscriberCount?: string;
        videoCount?: string;
        viewCount?: string;
      };
    }>;
    error?: { message?: string };
  };

  if (!chanRes.ok || !chanData.items?.length) {
    throw new Error(
      chanData.error?.message ||
        'No YouTube channel found for this Google account. Create a YouTube channel first.'
    );
  }

  const ch = chanData.items[0];
  const nowIso = new Date().toISOString();
  const expiryMs = Date.now() + Number(tokenData.expires_in ?? 3600) * 1000;

  // Preserve existing refresh_token if Google omitted it on re-auth
  const existing = db
    .prepare(`SELECT refresh_token FROM youtube_accounts WHERE id = 'primary'`)
    .get() as { refresh_token: string } | undefined;

  let plaintextRefresh = tokenData.refresh_token || '';
  if (!plaintextRefresh && existing?.refresh_token) {
    try {
      plaintextRefresh = decryptToken(existing.refresh_token).plaintext;
    } catch {
      plaintextRefresh = '';
    }
  }

  const encryptedAccess = encryptToken(tokenData.access_token);
  const encryptedRefresh = plaintextRefresh ? encryptToken(plaintextRefresh) : '';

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
    ch.snippet?.title ?? 'YouTube Channel',
    ch.snippet?.customUrl ?? '',
    ch.snippet?.thumbnails?.medium?.url ?? ch.snippet?.thumbnails?.default?.url ?? '',
    Number(ch.statistics?.subscriberCount ?? 0),
    Number(ch.statistics?.videoCount ?? 0),
    Number(ch.statistics?.viewCount ?? 0),
    encryptedAccess,
    encryptedRefresh,
    expiryMs,
    tokenData.scope ?? YOUTUBE_SCOPES.join(' '),
    nowIso
  );

  addLog('youtube_oauth', `Connected YouTube channel with encrypted OAuth tokens: ${ch.snippet?.title ?? ch.id}`, 'success');
  return {
    channelId: ch.id,
    channelTitle: ch.snippet?.title ?? 'YouTube Channel',
    targetOrigin: stateEntry.openerOrigin,
  };
}

export function getConnectedChannelSummary() {
  const row = db
    .prepare(
      `SELECT channel_id, channel_title, channel_handle, channel_thumbnail,
              subscriber_count, video_count, view_count, access_token, refresh_token,
              token_expiry, scopes, updated_at
       FROM youtube_accounts WHERE id = 'primary'`
    )
    .get() as
    | {
        channel_id: string;
        channel_title: string;
        channel_handle: string;
        channel_thumbnail: string;
        subscriber_count: number;
        video_count: number;
        view_count: number;
        access_token: string;
        refresh_token: string;
        token_expiry: number;
        scopes: string;
        updated_at: string;
      }
    | undefined;

  if (!row) return null;

  let needsReconnect = false;
  let tokenError: string | undefined;
  const tokenEncrypted = isTokenEncrypted(row.access_token) && (!row.refresh_token || isTokenEncrypted(row.refresh_token));

  try {
    if (row.access_token) decryptToken(row.access_token);
    if (row.refresh_token) decryptToken(row.refresh_token);
  } catch (err) {
    needsReconnect = true;
    tokenError = err instanceof Error ? err.message : 'Unable to decrypt stored OAuth tokens.';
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
    tokenError,
  };
}

export function disconnectYouTubeChannel(): void {
  db.prepare(`DELETE FROM youtube_accounts WHERE id = 'primary'`).run();
  addLog('youtube_oauth', 'Disconnected YouTube channel', 'info');
}

export async function getValidAccessToken(): Promise<string> {
  const row = db
    .prepare(`SELECT access_token, refresh_token, token_expiry FROM youtube_accounts WHERE id = 'primary'`)
    .get() as { access_token: string; refresh_token: string; token_expiry: number } | undefined;

  if (!row) {
    throw new Error('No YouTube channel connected. Connect your YouTube account first.');
  }

  const decAccess = decryptToken(row.access_token);
  const decRefresh = decryptToken(row.refresh_token);

  // Seamlessly migrate legacy plaintext or previous-key ciphertext if TOKEN_ENCRYPTION_KEY is configured
  if (
    isTokenEncryptionConfigured() &&
    (decAccess.wasLegacyPlaintext ||
      decAccess.usedPreviousKey ||
      (decRefresh.plaintext && (decRefresh.wasLegacyPlaintext || decRefresh.usedPreviousKey)))
  ) {
    db.prepare(
      `UPDATE youtube_accounts SET access_token = ?, refresh_token = ?, updated_at = ? WHERE id = 'primary'`
    ).run(
      encryptToken(decAccess.plaintext),
      decRefresh.plaintext ? encryptToken(decRefresh.plaintext) : '',
      new Date().toISOString()
    );
  }

  // Refresh if within 5 minutes of expiry
  if (Date.now() < row.token_expiry - 5 * 60 * 1000) {
    return decAccess.plaintext;
  }

  if (!decRefresh.plaintext) {
    throw new Error('YouTube access token expired and no refresh token is stored. Please reconnect.');
  }

  const clientId = process.env.YOUTUBE_CLIENT_ID?.trim();
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error('YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET missing for token refresh.');
  }

  const refreshRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: decRefresh.plaintext,
      grant_type: 'refresh_token',
    }),
  });

  const data = (await refreshRes.json()) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (!refreshRes.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Failed to refresh YouTube access token.');
  }

  const newExpiry = Date.now() + Number(data.expires_in ?? 3600) * 1000;
  const storedAccess = isTokenEncryptionConfigured()
    ? encryptToken(data.access_token)
    : data.access_token;

  db.prepare(
    `UPDATE youtube_accounts SET access_token = ?, token_expiry = ?, updated_at = ? WHERE id = 'primary'`
  ).run(storedAccess, newExpiry, new Date().toISOString());

  addLog('youtube_oauth', 'Refreshed YouTube OAuth access token automatically', 'info');
  return data.access_token;
}

export async function refreshChannelStats(): Promise<ReturnType<typeof getConnectedChannelSummary>> {
  const token = await getValidAccessToken();
  const res = await fetch(
    'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true',
    { headers: { Authorization: `Bearer ${token}` } }
  );
  recordQuotaUsage('channels.list', 1);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`YouTube channels.list failed (${res.status}): ${text}`);
  }
  const data = (await res.json()) as {
    items?: Array<{
      id: string;
      snippet?: { title?: string; customUrl?: string; thumbnails?: { medium?: { url?: string } } };
      statistics?: { subscriberCount?: string; videoCount?: string; viewCount?: string };
    }>;
  };
  const ch = data.items?.[0];
  if (ch) {
    db.prepare(
      `UPDATE youtube_accounts SET
        channel_title = ?, channel_handle = ?, channel_thumbnail = ?,
        subscriber_count = ?, video_count = ?, view_count = ?, updated_at = ?
       WHERE id = 'primary'`
    ).run(
      ch.snippet?.title ?? 'YouTube Channel',
      ch.snippet?.customUrl ?? '',
      ch.snippet?.thumbnails?.medium?.url ?? '',
      Number(ch.statistics?.subscriberCount ?? 0),
      Number(ch.statistics?.videoCount ?? 0),
      Number(ch.statistics?.viewCount ?? 0),
      new Date().toISOString()
    );
  }
  return getConnectedChannelSummary();
}

export async function uploadThumbnailToYouTube(
  videoId: string,
  thumbnailFilePath: string
): Promise<{ uploaded: true; filePath: string; bytes: number; contentType: string }> {
  const cleanFilePath = path.resolve(thumbnailFilePath);
  if (!fs.existsSync(cleanFilePath)) {
    throw new Error(`Thumbnail file not found for YouTube upload: ${path.basename(cleanFilePath)}`);
  }
  const token = await getValidAccessToken();
  const bytes = fs.readFileSync(cleanFilePath);
  const lower = cleanFilePath.toLowerCase();
  const contentType =
    lower.endsWith('.jpg') || lower.endsWith('.jpeg') ? 'image/jpeg' : 'image/png';

  const res = await fetch(
    `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': contentType,
        'Content-Length': String(bytes.byteLength),
      },
      body: bytes,
    }
  );
  recordQuotaUsage('thumbnails.set', 50);

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`YouTube thumbnail upload failed (${res.status}): ${errText}`);
  }

  return {
    uploaded: true,
    filePath: cleanFilePath,
    bytes: bytes.byteLength,
    contentType,
  };
}

export async function runResumableUpload(jobId: string): Promise<void> {
  if (activeUploadJobs.has(jobId)) {
    throw new UploadConflictError(`Upload job ${jobId} is already running.`);
  }
  activeUploadJobs.add(jobId);

  let claimedProjectId = '';

  try {
    const claim = withTransaction((trx) => {
      const job = trx
        .prepare(`SELECT * FROM upload_jobs WHERE id = ?`)
        .get(jobId) as
        | {
            id: string;
            project_id: string;
            idempotency_key: string;
            youtube_video_id: string;
            resumable_session_uri: string;
            bytes_uploaded: number;
            total_bytes: number;
            visibility: string;
            thumbnail_uploaded: number;
            status: string;
          }
        | undefined;

      if (!job) {
        throw new Error('Upload job not found');
      }
      if (job.status === 'uploading') {
        throw new UploadConflictError(`Upload job ${jobId} is already in progress.`);
      }
      if (
        job.youtube_video_id &&
        (job.status === 'uploaded' || job.status === 'published' || job.status === 'scheduled')
      ) {
        throw new UploadConflictError(
          `Duplicate upload blocked: video already uploaded as ${job.youtube_video_id}`
        );
      }

      const project = trx
        .prepare(`SELECT * FROM projects WHERE id = ?`)
        .get(job.project_id) as
        | {
            id: string;
            title: string;
            seo_json: string;
            qa_json: string;
            thumbnail_path: string;
            approved_for_upload: number;
          }
        | undefined;

      if (!project) throw new Error('Project not found');
      if (project.approved_for_upload !== 1) {
        throw new Error('Upload blocked: explicit user approval of preview is required first.');
      }

      const qa = JSON.parse(project.qa_json || '{}') as { passed?: boolean };
      if (!qa.passed) {
        throw new Error('Upload blocked: video must pass quality validation first.');
      }

      if (job.visibility !== 'private' && job.visibility !== 'unlisted') {
        throw new Error('Initial upload must be Private or Unlisted. Publishing requires separate approval.');
      }

      const quota = getQuotaStatus();
      if (quota.remaining < 1650 && !job.resumable_session_uri) {
        throw new Error(
          `Insufficient daily YouTube API quota (${quota.remaining} units left; upload requires 1,650 units).`
        );
      }

      const masterFile = resolveSafeProjectFile(project.id, 'master.mp4');
      if (!fs.existsSync(masterFile)) {
        throw new Error('Master MP4 file does not exist.');
      }

      const totalBytes = fs.statSync(masterFile).size;
      const seo = JSON.parse(project.seo_json || '{}') as Partial<SeoMetadata>;

      const updateRes = trx
        .prepare(
          `UPDATE upload_jobs SET status = 'uploading', total_bytes = ?, last_error = '', updated_at = ?
           WHERE id = ? AND status != 'uploading'`
        )
        .run(totalBytes, new Date().toISOString(), jobId);

      if (updateRes.changes !== 1) {
        throw new UploadConflictError(`Upload job ${jobId} could not be claimed exclusively.`);
      }

      return { job, project, masterFile, totalBytes, seo };
    });

    const { job, project, masterFile, totalBytes, seo } = claim;
    claimedProjectId = project.id;

    try {
      const token = await getValidAccessToken();
      let sessionUri = job.resumable_session_uri;
      let startOffset = 0;

      if (!sessionUri) {
        const initRes = await fetch(
          'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json; charset=UTF-8',
              'X-Upload-Content-Length': String(totalBytes),
              'X-Upload-Content-Type': 'video/mp4',
            },
            body: JSON.stringify({
              snippet: {
                title: (seo.title || project.title).slice(0, 100),
                description: seo.description || project.title,
                tags: seo.tags || [],
                categoryId: seo.categoryId || '28',
                defaultLanguage: seo.defaultLanguage || 'en',
              },
              status: {
                privacyStatus: job.visibility,
                selfDeclaredMadeForKids: false,
              },
            }),
          }
        );

        recordQuotaUsage('videos.insert', 1600);

        if (!initRes.ok) {
          const errBody = await initRes.text();
          throw new Error(`YouTube resumable upload init failed (${initRes.status}): ${errBody}`);
        }

        const location = initRes.headers.get('location');
        if (!location) {
          throw new Error('YouTube did not return a resumable upload session URI.');
        }
        sessionUri = location;
        db.prepare(`UPDATE upload_jobs SET resumable_session_uri = ?, updated_at = ? WHERE id = ?`).run(
          sessionUri,
          new Date().toISOString(),
          jobId
        );
        addLog(
          'youtube_upload',
          `Initiated resumable upload session (${(totalBytes / 1024 / 1024).toFixed(2)} MB)`,
          'info',
          project.id
        );
      } else {
        // Probe existing resumable session offset
        const probeRes = await fetch(sessionUri, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Range': `bytes */${totalBytes}`,
            'Content-Length': '0',
          },
        });
        if (probeRes.status === 308) {
          const range = probeRes.headers.get('range');
          if (range) {
            const match = range.match(/bytes=0-(\d+)/);
            if (match) startOffset = Number(match[1]) + 1;
          }
        } else if (probeRes.status === 200 || probeRes.status === 201) {
          const doneJson = (await probeRes.json()) as { id: string };
          db.prepare(
            `UPDATE upload_jobs SET youtube_video_id = ?, bytes_uploaded = ?, status = 'uploaded', updated_at = ? WHERE id = ?`
          ).run(doneJson.id, totalBytes, new Date().toISOString(), jobId);
          return;
        }
      }

      // Stream file in 4MB chunks
      const CHUNK_SIZE = 4 * 1024 * 1024;
      const fd = fs.openSync(masterFile, 'r');
      let uploadedVideoId = '';

      try {
        while (startOffset < totalBytes) {
          const end = Math.min(totalBytes - 1, startOffset + CHUNK_SIZE - 1);
          const chunkLen = end - startOffset + 1;
          const buffer = Buffer.allocUnsafe(chunkLen);
          fs.readSync(fd, buffer, 0, chunkLen, startOffset);

          const freshToken = await getValidAccessToken();
          const chunkRes = await fetch(sessionUri, {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${freshToken}`,
              'Content-Type': 'video/mp4',
              'Content-Length': String(chunkLen),
              'Content-Range': `bytes ${startOffset}-${end}/${totalBytes}`,
            },
            body: buffer,
          });

          if (chunkRes.status === 308) {
            const range = chunkRes.headers.get('range');
            if (range) {
              const m = range.match(/bytes=0-(\d+)/);
              startOffset = m ? Number(m[1]) + 1 : end + 1;
            } else {
              startOffset = end + 1;
            }
            db.prepare(`UPDATE upload_jobs SET bytes_uploaded = ?, updated_at = ? WHERE id = ?`).run(
              startOffset,
              new Date().toISOString(),
              jobId
            );
          } else if (chunkRes.status === 200 || chunkRes.status === 201) {
            const videoJson = (await chunkRes.json()) as { id: string };
            uploadedVideoId = videoJson.id;
            startOffset = totalBytes;
            db.prepare(
              `UPDATE upload_jobs SET youtube_video_id = ?, bytes_uploaded = ?, status = 'uploaded', updated_at = ? WHERE id = ?`
            ).run(uploadedVideoId, totalBytes, new Date().toISOString(), jobId);
            break;
          } else {
            const errText = await chunkRes.text();
            throw new Error(`Chunk upload failed (${chunkRes.status}): ${errText}`);
          }
        }
      } finally {
        fs.closeSync(fd);
      }

      if (uploadedVideoId) {
        addLog(
          'youtube_upload',
          `Video uploaded to YouTube as ${job.visibility} (ID: ${uploadedVideoId})`,
          'success',
          project.id
        );

        // Upload thumbnail explicitly (strip query strings/fragments, verify confinement, never silently skip)
        if (project.thumbnail_path) {
          try {
            const thumbFile = resolveProjectThumbnailFile(project.id, project.thumbnail_path);
            const thumbResult = await uploadThumbnailToYouTube(uploadedVideoId, thumbFile);
            db.prepare(`UPDATE upload_jobs SET thumbnail_uploaded = 1, updated_at = ? WHERE id = ?`).run(
              new Date().toISOString(),
              jobId
            );
            addLog(
              'youtube_upload',
              `Custom thumbnail uploaded (${path.basename(thumbResult.filePath)}, ${thumbResult.bytes} bytes) on YouTube video ${uploadedVideoId}`,
              'success',
              project.id
            );
          } catch (thumbErr) {
            const msg = thumbErr instanceof Error ? thumbErr.message : String(thumbErr);
            db.prepare(
              `UPDATE upload_jobs SET thumbnail_uploaded = 0, last_error = ?, updated_at = ? WHERE id = ?`
            ).run(`Video uploaded (${uploadedVideoId}), thumbnail failed: ${msg}`, new Date().toISOString(), jobId);
            addLog('youtube_upload', `Thumbnail upload failed for ${uploadedVideoId}: ${msg}`, 'error', project.id);
          }
        } else {
          addLog('youtube_upload', `Project has no thumbnail_path configured for ${uploadedVideoId}`, 'warn', project.id);
        }

        db.prepare(`UPDATE projects SET status = 'uploaded', updated_at = ? WHERE id = ?`).run(
          new Date().toISOString(),
          project.id
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      db.prepare(
        `UPDATE upload_jobs SET status = 'failed', retry_count = retry_count + 1, last_error = ?, updated_at = ? WHERE id = ?`
      ).run(msg, new Date().toISOString(), jobId);
      addLog('youtube_upload', `Upload error: ${msg}`, 'error', claimedProjectId);
      throw err;
    }
  } finally {
    activeUploadJobs.delete(jobId);
  }
}

export async function publishOrScheduleYouTubeVideo(
  jobId: string,
  params: {
    visibility: 'private' | 'unlisted' | 'public';
    publishAt?: string;
    explicitPublishApproval: boolean;
  }
): Promise<{ youtubeVideoId: string; status: string; visibility: string; publishAt: string }> {
  if (!params.explicitPublishApproval) {
    throw new Error('Explicit separate approval is required before publishing or scheduling.');
  }

  const job = db
    .prepare(`SELECT * FROM upload_jobs WHERE id = ?`)
    .get(jobId) as
    | { id: string; project_id: string; youtube_video_id: string }
    | undefined;

  if (!job || !job.youtube_video_id) {
    throw new Error('Video must be uploaded to YouTube first before publishing or scheduling.');
  }

  const token = await getValidAccessToken();
  const isScheduled = Boolean(params.publishAt);

  if (isScheduled) {
    const dt = new Date(params.publishAt!);
    if (Number.isNaN(dt.getTime()) || dt.getTime() <= Date.now() + 60_000) {
      throw new Error('Scheduled publish time must be a valid future ISO timestamp.');
    }
  }

  // YouTube Data API v3: scheduled videos require privacyStatus: 'private' + publishAt
  const statusPayload: Record<string, unknown> = {
    privacyStatus: isScheduled ? 'private' : params.visibility,
    selfDeclaredMadeForKids: false,
  };
  if (isScheduled && params.publishAt) {
    statusPayload.publishAt = new Date(params.publishAt).toISOString();
  }

  const res = await fetch('https://www.googleapis.com/youtube/v3/videos?part=status', {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      id: job.youtube_video_id,
      status: statusPayload,
    }),
  });
  recordQuotaUsage('videos.update', 50);

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`YouTube videos.update failed (${res.status}): ${text}`);
  }

  const newStatus = isScheduled ? 'scheduled' : params.visibility === 'public' ? 'published' : 'uploaded';
  const storedVis = isScheduled ? 'scheduled' : params.visibility;
  const storedPublishAt = isScheduled && params.publishAt ? new Date(params.publishAt).toISOString() : '';

  db.prepare(
    `UPDATE upload_jobs SET visibility = ?, publish_at = ?, publish_approved = 1, status = ?, updated_at = ? WHERE id = ?`
  ).run(storedVis, storedPublishAt, newStatus, new Date().toISOString(), jobId);

  db.prepare(`UPDATE projects SET status = ?, updated_at = ? WHERE id = ?`).run(
    newStatus,
    new Date().toISOString(),
    job.project_id
  );

  addLog(
    'youtube_publish',
    isScheduled
      ? `Scheduled YouTube video ${job.youtube_video_id} for ${storedPublishAt}`
      : `Updated YouTube video ${job.youtube_video_id} visibility to ${params.visibility}`,
    'success',
    job.project_id
  );

  return {
    youtubeVideoId: job.youtube_video_id,
    status: newStatus,
    visibility: storedVis,
    publishAt: storedPublishAt,
  };
}

export async function fetchYouTubeAnalytics(days = 28) {
  const channel = getConnectedChannelSummary();
  if (!channel) {
    return { connected: false, channel: null, daily: [], recentVideos: [] };
  }

  const token = await getValidAccessToken();
  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - days * 86400 * 1000).toISOString().slice(0, 10);

  // 1. Fetch YouTube Analytics API v2 daily metrics
  let daily: Array<{
    date: string;
    views: number;
    estimatedMinutesWatched: number;
    averageViewDuration: number;
    likes: number;
    comments: number;
    subscribersGained: number;
  }> = [];

  try {
    const analyticsUrl = new URL('https://youtubeanalytics.googleapis.com/v2/reports');
    analyticsUrl.searchParams.set('ids', 'channel==MINE');
    analyticsUrl.searchParams.set('startDate', startDate);
    analyticsUrl.searchParams.set('endDate', endDate);
    analyticsUrl.searchParams.set(
      'metrics',
      'views,estimatedMinutesWatched,averageViewDuration,likes,comments,subscribersGained'
    );
    analyticsUrl.searchParams.set('dimensions', 'day');
    analyticsUrl.searchParams.set('sort', 'day');

    const aRes = await fetch(analyticsUrl.toString(), {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (aRes.ok) {
      const aData = (await aRes.json()) as {
        rows?: Array<[string, number, number, number, number, number, number]>;
      };
      daily = (aData.rows ?? []).map((r) => ({
        date: r[0],
        views: r[1] ?? 0,
        estimatedMinutesWatched: r[2] ?? 0,
        averageViewDuration: r[3] ?? 0,
        likes: r[4] ?? 0,
        comments: r[5] ?? 0,
        subscribersGained: r[6] ?? 0,
      }));
    }
  } catch {
    // Analytics API may be unavailable on brand-new channels with zero views
  }

  // 2. Fetch recent channel videos via uploads playlist
  let recentVideos: Array<{
    videoId: string;
    title: string;
    publishedAt: string;
    thumbnailUrl: string;
    privacyStatus: string;
    views: number;
    likes: number;
    comments: number;
  }> = [];

  const chRes = await fetch(
    'https://www.googleapis.com/youtube/v3/channels?part=contentDetails&mine=true',
    { headers: { Authorization: `Bearer ${token}` } }
  );
  recordQuotaUsage('channels.list', 1);
  if (chRes.ok) {
    const chJson = (await chRes.json()) as {
      items?: Array<{ contentDetails?: { relatedPlaylists?: { uploads?: string } } }>;
    };
    const uploadsPlaylistId = chJson.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (uploadsPlaylistId) {
      const plRes = await fetch(
        `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&maxResults=12&playlistId=${encodeURIComponent(uploadsPlaylistId)}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      recordQuotaUsage('playlistItems.list', 1);
      if (plRes.ok) {
        const plJson = (await plRes.json()) as {
          items?: Array<{ contentDetails?: { videoId?: string } }>;
        };
        const ids = (plJson.items ?? [])
          .map((i) => i.contentDetails?.videoId)
          .filter((id): id is string => Boolean(id));
        if (ids.length) {
          const vRes = await fetch(
            `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,status&id=${encodeURIComponent(ids.join(','))}`,
            { headers: { Authorization: `Bearer ${token}` } }
          );
          recordQuotaUsage('videos.list', 1);
          if (vRes.ok) {
            const vJson = (await vRes.json()) as {
              items?: Array<{
                id: string;
                snippet?: {
                  title?: string;
                  publishedAt?: string;
                  thumbnails?: { medium?: { url?: string } };
                };
                status?: { privacyStatus?: string };
                statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
              }>;
            };
            recentVideos = (vJson.items ?? []).map((v) => ({
              videoId: v.id,
              title: v.snippet?.title ?? 'Untitled',
              publishedAt: v.snippet?.publishedAt ?? '',
              thumbnailUrl: v.snippet?.thumbnails?.medium?.url ?? '',
              privacyStatus: v.status?.privacyStatus ?? 'private',
              views: Number(v.statistics?.viewCount ?? 0),
              likes: Number(v.statistics?.likeCount ?? 0),
              comments: Number(v.statistics?.commentCount ?? 0),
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
    recentVideos,
  };
}

let schedulerStarted = false;
export function startBackgroundScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  setInterval(async () => {
    try {
      const channel = getConnectedChannelSummary();
      if (!channel || channel.needsReconnect) return;

      // Sync status of scheduled videos that have passed their publish_at timestamp
      const dueScheduled = db
        .prepare(
          `SELECT id, project_id, youtube_video_id, publish_at FROM upload_jobs
           WHERE status = 'scheduled' AND publish_at != '' AND youtube_video_id != ''`
        )
        .all() as Array<{ id: string; project_id: string; youtube_video_id: string; publish_at: string }>;

      for (const job of dueScheduled) {
        if (new Date(job.publish_at).getTime() <= Date.now()) {
          const token = await getValidAccessToken();
          const res = await fetch(
            `https://www.googleapis.com/youtube/v3/videos?part=status&id=${encodeURIComponent(job.youtube_video_id)}`,
            { headers: { Authorization: `Bearer ${token}` } }
          );
          recordQuotaUsage('videos.list', 1);
          if (res.ok) {
            const data = (await res.json()) as {
              items?: Array<{ status?: { privacyStatus?: string } }>;
            };
            const currentPriv = data.items?.[0]?.status?.privacyStatus;
            if (currentPriv === 'public') {
              db.prepare(`UPDATE upload_jobs SET status = 'published', visibility = 'public', updated_at = ? WHERE id = ?`).run(
                new Date().toISOString(),
                job.id
              );
              db.prepare(`UPDATE projects SET status = 'published', updated_at = ? WHERE id = ?`).run(
                new Date().toISOString(),
                job.project_id
              );
              addLog('scheduler', `Scheduled video ${job.youtube_video_id} is now public on YouTube`, 'success', job.project_id);
            }
          }
        }
      }
    } catch {
      // Background polling errors should not crash server
    }
  }, 30_000);
}
