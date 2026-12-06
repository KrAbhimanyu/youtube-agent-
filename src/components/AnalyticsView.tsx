import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import { apiRequest } from '../api';
import type { AnalyticsResponse, JobLog, YouTubeStatusResponse } from '../types';

interface AnalyticsViewProps {
  ytStatus: YouTubeStatusResponse | null;
  onRefreshStatus: () => void;
}

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({ ytStatus, onRefreshStatus }) => {
  const [analytics, setAnalytics] = useState<AnalyticsResponse | null>(null);
  const [logs, setLogs] = useState<JobLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAnalyticsAndLogs = async () => {
    setLoading(true);
    setError(null);
    try {
      const [aRes, lRes] = await Promise.all([
        apiRequest<AnalyticsResponse>('/api/analytics?days=28'),
        apiRequest<{ logs: JobLog[] }>('/api/logs'),
      ]);
      setAnalytics(aRes);
      setLogs(lRes.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load YouTube analytics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAnalyticsAndLogs();
  }, [ytStatus?.channel?.channel_id]);

  useEffect(() => {
    const onMsg = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === 'YOUTUBE_OAUTH_SUCCESS') {
        setConnecting(false);
        onRefreshStatus();
        loadAnalyticsAndLogs();
      } else if (event.data?.type === 'YOUTUBE_OAUTH_ERROR') {
        setConnecting(false);
        setError(event.data.error || 'YouTube OAuth failed.');
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  const handleConnect = async () => {
    setError(null);
    setConnecting(true);
    try {
      const res = await apiRequest<{ url: string }>('/api/youtube/auth-url');
      const popup = window.open(res.url, 'youtube_oauth', 'width=620,height=720');
      if (!popup) {
        setConnecting(false);
        setError('Popup blocked by browser. Allow popups to connect YouTube.');
      }
    } catch (err) {
      setConnecting(false);
      setError(err instanceof Error ? err.message : 'Unable to start OAuth flow.');
    }
  };

  const handleDisconnect = async () => {
    await apiRequest('/api/youtube/disconnect', { method: 'POST' });
    onRefreshStatus();
    loadAnalyticsAndLogs();
  };

  const handleRefreshStats = async () => {
    setLoading(true);
    try {
      await apiRequest('/api/youtube/refresh-channel', { method: 'POST' });
      onRefreshStatus();
      await loadAnalyticsAndLogs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh channel stats.');
      setLoading(false);
    }
  };

  const channel = ytStatus?.channel ?? null;
  const dailyRows = Array.isArray(analytics?.daily) ? analytics.daily : [];
  const recentVideos = Array.isArray(analytics?.recentVideos) ? analytics.recentVideos : [];
  const total28Views = dailyRows.reduce((s, d) => s + Number(d?.views ?? 0), 0);
  const total28WatchMin = dailyRows.reduce((s, d) => s + Number(d?.estimatedMinutesWatched ?? 0), 0);
  const total28Subs = dailyRows.reduce((s, d) => s + Number(d?.subscribersGained ?? 0), 0);

  return (
    <div className="space-y-6">
      {/* OAuth 2.0 Channel Connection Card */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              YouTube Channel Integration (OAuth 2.0)
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Official YouTube Data API v3 &amp; Analytics API v2 with automatic server-side token refresh.
            </p>
          </div>

          {channel ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleRefreshStats}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Sync Channel
              </button>
              <button
                type="button"
                onClick={handleDisconnect}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50 cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" />
                Disconnect
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleConnect}
              disabled={!ytStatus?.oauthConfigured || connecting}
              className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {connecting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <KeyRound className="h-3.5 w-3.5" />
              )}
              Connect YouTube Channel
            </button>
          )}
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        )}

        {!ytStatus?.oauthConfigured && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 space-y-2 text-xs text-amber-950">
            <div className="flex items-center gap-2 font-semibold">
              <AlertCircle className="h-4 w-4 text-amber-700 shrink-0" />
              YouTube OAuth 2.0 Credentials Required
            </div>
            <p className="leading-relaxed">
              Add <code className="font-mono bg-amber-100 px-1 rounded">YOUTUBE_CLIENT_ID</code> and{' '}
              <code className="font-mono bg-amber-100 px-1 rounded">YOUTUBE_CLIENT_SECRET</code> in Settings &gt; Secrets from Google Cloud Console (enable YouTube Data API v3 &amp; YouTube Analytics API), and add these Authorized Redirect URIs:
            </p>
            <div className="font-mono bg-white border border-amber-200 rounded p-2.5 text-[11px] space-y-1 break-all">
              <div>Active Redirect URI: {ytStatus?.callbacks.activeRedirectUri}</div>
              {ytStatus?.callbacks.sharedUrl && (
                <div>Shared App URI: {ytStatus.callbacks.sharedUrl}</div>
              )}
            </div>
          </div>
        )}

        {channel?.needsReconnect && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 space-y-2 text-xs text-amber-950">
            <div className="flex items-center gap-2 font-semibold">
              <AlertCircle className="h-4 w-4 text-amber-700 shrink-0" />
              Channel Reconnection Required
            </div>
            <p className="leading-relaxed">
              {channel.tokenError ||
                'Stored YouTube OAuth tokens cannot be decrypted with the current TOKEN_ENCRYPTION_KEY. Restore the previous encryption key or disconnect and reconnect your YouTube channel.'}
            </p>
          </div>
        )}

        {channel && (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-4 items-center">
            <div className="flex items-center gap-3 md:col-span-2">
              {channel.channel_thumbnail && (
                <img
                  src={channel.channel_thumbnail}
                  alt={channel.channel_title}
                  referrerPolicy="no-referrer"
                  className="h-12 w-12 rounded-full border border-slate-200 object-cover"
                />
              )}
              <div>
                <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  {channel.channel_title}
                </div>
                <div className="text-xs text-slate-500 font-mono">
                  {channel.channel_handle || channel.channel_id}
                </div>
              </div>
            </div>

            <div className="font-mono tabular-nums">
              <div className="text-xs text-slate-500">Subscribers / Videos</div>
              <div className="text-base font-semibold text-slate-900">
                {Number(channel.subscriber_count ?? 0).toLocaleString()} · {Number(channel.video_count ?? 0).toLocaleString()} videos
              </div>
            </div>

            <div className="font-mono tabular-nums">
              <div className="text-xs text-slate-500">Lifetime Channel Views</div>
              <div className="text-base font-semibold text-slate-900">
                {Number(channel.view_count ?? 0).toLocaleString()}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Live Analytics Section */}
      {channel && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          <section className="xl:col-span-6 rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  28-Day YouTube Analytics
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                  {total28Views.toLocaleString()} views · {Math.round(total28WatchMin).toLocaleString()} watch mins · +{total28Subs} subs
                </p>
              </div>
              <BarChart3 className="h-4 w-4 text-slate-400" />
            </div>

            {dailyRows.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500">
                No daily Analytics API v2 rows returned for the last 28 days yet.
              </p>
            ) : (
              <div className="max-h-72 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 font-medium">Date</th>
                      <th className="py-2 font-medium text-right">Views</th>
                      <th className="py-2 font-medium text-right">Watch Min</th>
                      <th className="py-2 font-medium text-right">Subs</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {dailyRows.slice(-14).reverse().map((row) => (
                      <tr key={row.date}>
                        <td className="py-2 text-slate-700">{row.date}</td>
                        <td className="py-2 text-right text-slate-900">{Number(row.views ?? 0).toLocaleString()}</td>
                        <td className="py-2 text-right text-slate-700">
                          {Math.round(Number(row.estimatedMinutesWatched ?? 0)).toLocaleString()}
                        </td>
                        <td className="py-2 text-right text-emerald-700">+{Number(row.subscribersGained ?? 0)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="xl:col-span-6 rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="border-b border-slate-100 pb-3">
              <h3 className="text-base font-semibold text-slate-900">
                Recent Channel Videos
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Live video statistics fetched directly from YouTube Data API v3.
              </p>
            </div>

            {recentVideos.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500">
                No videos found on this channel yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {recentVideos.map((v) => (
                  <div key={v.videoId} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {v.thumbnailUrl && (
                        <img
                          src={v.thumbnailUrl}
                          alt={v.title}
                          referrerPolicy="no-referrer"
                          className="h-10 w-18 rounded object-cover shrink-0 border border-slate-200"
                        />
                      )}
                      <div className="min-w-0">
                        <a
                          href={`https://www.youtube.com/watch?v=${v.videoId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-slate-900 hover:underline truncate max-w-xs"
                        >
                          <span className="truncate">{v.title}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                        <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                          {v.privacyStatus} · {v.publishedAt ? new Date(v.publishedAt).toLocaleDateString() : '—'}
                        </div>
                      </div>
                    </div>
                    <div className="text-right text-xs font-mono tabular-nums text-slate-700 shrink-0">
                      {Number(v.views ?? 0).toLocaleString()} views · {Number(v.likes ?? 0).toLocaleString()} likes
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Server Activity & Error Recovery Log */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Pipeline Execution &amp; Recovery Log
          </h3>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            {logs.length} recent events
          </span>
        </div>
        {logs.length === 0 ? (
          <p className="text-xs text-slate-500 py-4">No pipeline events logged yet.</p>
        ) : (
          <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 text-xs">
            {logs.slice(0, 25).map((log) => (
              <div key={log.id} className="py-2 flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <span
                    className={`font-mono font-medium mr-2 ${
                      log.level === 'error'
                        ? 'text-red-700'
                        : log.level === 'warn'
                          ? 'text-amber-700'
                          : log.level === 'success'
                            ? 'text-emerald-700'
                            : 'text-slate-700'
                    }`}
                  >
                    [{log.stage}]
                  </span>
                  <span className="text-slate-800">{log.message}</span>
                </div>
                <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                  {new Date(log.created_at).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
