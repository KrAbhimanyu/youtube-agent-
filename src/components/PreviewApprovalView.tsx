import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  Film,
  Loader2,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile, formatBytes, formatDuration } from '../api';
import type { VideoProject, YouTubeChannelSummary } from '../types';

interface PreviewApprovalViewProps {
  project: VideoProject | null;
  channel: YouTubeChannelSummary | null;
  onProjectUpdated: (project: VideoProject) => void;
  onGoToUpload: () => void;
  onBackToStudio: () => void;
}

export const PreviewApprovalView: React.FC<PreviewApprovalViewProps> = ({
  project,
  channel,
  onProjectUpdated,
  onGoToUpload,
  onBackToStudio,
}) => {
  const [validating, setValidating] = useState(false);
  const [approving, setApproving] = useState(false);
  const [downloadingSub, setDownloadingSub] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!project) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
        <Film className="mx-auto h-8 w-8 text-slate-400" />
        <h3 className="mt-3 text-base font-semibold text-slate-900">
          No Active Project Selected
        </h3>
        <p className="mt-1 text-sm text-slate-600">
          Select or produce a video in Production Studio first.
        </p>
      </div>
    );
  }

  const handleDownloadSubtitle = async (fmt: 'srt' | 'vtt' | 'ass') => {
    setError(null);
    setDownloadingSub(fmt);
    try {
      await downloadAuthenticatedFile(
        `/api/projects/${project.id}/subtitles/${fmt}`,
        `subtitles_${project.id}.${fmt}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to export .${fmt} subtitles.`);
    } finally {
      setDownloadingSub(null);
    }
  };

  const handleRevalidate = async () => {
    setError(null);
    setValidating(true);
    try {
      const res = await apiRequest<{ project: VideoProject }>(
        `/api/projects/${project.id}/validate`,
        { method: 'POST' }
      );
      onProjectUpdated(res.project);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Validation failed.');
    } finally {
      setValidating(false);
    }
  };

  const handleApprove = async () => {
    setError(null);
    setApproving(true);
    try {
      const res = await apiRequest<{ project: VideoProject }>(
        `/api/projects/${project.id}/approve`,
        { method: 'POST' }
      );
      onProjectUpdated(res.project);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval failed.');
    } finally {
      setApproving(false);
    }
  };

  const qa = project.qa;
  const qaPassed = Boolean(qa?.passed);
  const checks = qa?.checks ?? [];
  const failedCount = checks.filter((c) => c.status === 'fail').length;
  const warnCount = checks.filter((c) => c.status === 'warn').length;
  const chunkCount = project.timeline?.chunkCount ?? 0;
  const captionCount = project.timeline?.captions?.length ?? 0;

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left: Video Player & Watch Metadata Preview */}
        <div className="xl:col-span-7 space-y-6">
          <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="aspect-video w-full bg-slate-950">
              {project.video_path ? (
                <video
                  key={project.video_path}
                  src={project.video_path}
                  poster={project.thumbnail_path || undefined}
                  controls
                  playsInline
                  className="h-full w-full"
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center p-6 text-center text-slate-400">
                  <Film className="h-8 w-8 mb-2" />
                  <p className="text-sm">Master MP4 not rendered yet.</p>
                  <button
                    type="button"
                    onClick={onBackToStudio}
                    className="mt-3 rounded-lg bg-white px-3.5 py-2 text-xs font-medium text-slate-900 cursor-pointer"
                  >
                    Return to Studio to Render
                  </button>
                </div>
              )}
            </div>

            <div className="p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h2 className="text-xl font-bold text-slate-900 text-balance">
                    {project.seo?.title || project.title}
                  </h2>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
                    <span>{channel?.channel_title || 'Unconnected Channel'}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatDuration(project.duration_sec || 0)}</span>
                    {qa?.probe?.sizeBytes && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{formatBytes(qa.probe.sizeBytes)}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>Style {(project.visual_style || 'cinematic_documentary').replace(/_/g, ' ')}</span>
                    {chunkCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{chunkCount} chunks · {captionCount} captions</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>Category {project.seo?.categoryId || '28'}</span>
                  </div>
                </div>

                {project.script.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(['srt', 'vtt', 'ass'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => handleDownloadSubtitle(fmt)}
                        disabled={Boolean(downloadingSub)}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-mono font-medium uppercase text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        {downloadingSub === fmt ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Download className="h-3 w-3" />
                        )}
                        .{fmt}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="border-t border-slate-100 pt-4">
                <h3 className="text-xs font-semibold text-slate-700 mb-2">
                  Description &amp; Chapters Preview
                </h3>
                <pre className="whitespace-pre-wrap font-sans text-xs text-slate-700 leading-relaxed bg-slate-50 rounded-lg border border-slate-200 p-4 max-h-64 overflow-y-auto">
                  {project.seo?.description || 'No SEO description generated yet.'}
                </pre>
              </div>

              {(project.seo?.tags?.length ?? 0) > 0 && (
                <div className="border-t border-slate-100 pt-4">
                  <h3 className="text-xs font-semibold text-slate-700 mb-1">
                    YouTube Search Tags
                  </h3>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    {project.seo?.tags?.join(', ')}
                  </p>
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Right: Thumbnail, QA Validation Table, and Explicit Approval Gate */}
        <div className="xl:col-span-5 space-y-6">
          {/* Active Thumbnail */}
          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Selected Thumbnail
            </h3>
            <div className="aspect-video w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-900">
              {project.thumbnail_path ? (
                <img
                  src={project.thumbnail_path}
                  alt="Selected YouTube Thumbnail"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-slate-400">
                  No thumbnail selected
                </div>
              )}
            </div>
          </section>

          {/* Automated QA Validation Report */}
          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Quality Validation Report
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                  {checks.length > 0
                    ? `${qaPassed ? 'PASS' : 'FAIL'} · ${failedCount} critical failures · ${warnCount} warnings`
                    : 'Verified via ffprobe & EBU R128 loudness analysis'}
                </p>
              </div>
              <button
                type="button"
                onClick={handleRevalidate}
                disabled={validating}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {validating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Re-check
              </button>
            </div>

            {checks.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">
                Render the video in Production Studio to run automated quality checks.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {checks.map((c) => (
                  <div key={c.id} className="py-2.5 flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2">
                      {c.status === 'pass' ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 mt-0.5 shrink-0" />
                      ) : c.status === 'warn' ? (
                        <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
                      ) : (
                        <XCircle className="h-4 w-4 text-red-600 mt-0.5 shrink-0" />
                      )}
                      <div>
                        <div className="text-xs font-medium text-slate-900">
                          <span
                            className={`font-mono mr-1.5 ${
                              c.status === 'pass'
                                ? 'text-emerald-700'
                                : c.status === 'warn'
                                  ? 'text-amber-700'
                                  : 'text-red-700'
                            }`}
                          >
                            {c.status === 'pass' ? 'PASS' : c.status === 'warn' ? 'WARNING' : 'FAIL'}
                          </span>
                          {c.label}
                        </div>
                        <div className="text-[11px] text-slate-500">{c.requirement}</div>
                      </div>
                    </div>
                    <div className="text-right text-xs font-mono tabular-nums text-slate-800">
                      {c.actual}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Explicit Approval Gate */}
          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex items-start gap-3">
              <ShieldCheck
                className={`h-5 w-5 mt-0.5 shrink-0 ${
                  project.approvedForUpload ? 'text-emerald-600' : 'text-slate-700'
                }`}
              />
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Explicit Output Approval Required
                </h3>
                <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                  Review the rendered video, thumbnail, and SEO metadata above. Approving unlocks upload to YouTube as{' '}
                  <span className="font-semibold text-slate-900">Private</span> or{' '}
                  <span className="font-semibold text-slate-900">Unlisted</span>. Public publishing or scheduling requires a separate confirmation afterward.
                </p>
              </div>
            </div>

            {!qaPassed && checks.length > 0 && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
                Approval is blocked until all critical FAIL checks are resolved in Production Studio.
              </div>
            )}

            {project.approvedForUpload ? (
              <div className="space-y-3">
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 font-medium">
                  Approved on {new Date(project.approved_at).toLocaleString()}
                </div>
                <button
                  type="button"
                  onClick={onGoToUpload}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-700 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Proceed to Upload Queue
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleApprove}
                disabled={!qaPassed || approving}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {approving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                Approve Output for Private/Unlisted Upload
              </button>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
