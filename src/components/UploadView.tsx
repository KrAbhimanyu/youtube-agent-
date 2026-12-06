import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ExternalLink,
  Globe,
  Loader2,
  Lock,
  RefreshCw,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import { apiRequest, formatBytes } from '../api';
import type { QuotaStatus, UploadJob, VideoProject, YouTubeChannelSummary } from '../types';

interface UploadViewProps {
  projects: VideoProject[];
  activeProject: VideoProject | null;
  channel: YouTubeChannelSummary | null;
  quota: QuotaStatus | null;
  onRefreshProjects: () => void;
  onGoToChannel: () => void;
}

export const UploadView: React.FC<UploadViewProps> = ({
  projects,
  activeProject,
  channel,
  quota,
  onRefreshProjects,
  onGoToChannel,
}) => {
  const [selectedProjectId, setSelectedProjectId] = useState<string>(activeProject?.id ?? '');
  const [initialVisibility, setInitialVisibility] = useState<'private' | 'unlisted'>('private');
  const [uploads, setUploads] = useState<UploadJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Separate Explicit Publish / Schedule Confirmation Modal state
  const [publishTargetJob, setPublishTargetJob] = useState<UploadJob | null>(null);
  const [publishMode, setPublishMode] = useState<'public' | 'schedule' | 'unlisted'>('public');
  const [publishAtLocal, setPublishAtLocal] = useState('');
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [publishing, setPublishing] = useState(false);

  useEffect(() => {
    if (activeProject?.id) setSelectedProjectId(activeProject.id);
  }, [activeProject?.id]);

  const fetchUploads = async () => {
    try {
      const res = await apiRequest<{ uploads: UploadJob[] }>('/api/uploads');
      setUploads(res.uploads);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load upload queue.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchUploads();
  }, []);

  // Poll every 2 seconds while any upload is queued or uploading
  useEffect(() => {
    const hasActive = uploads.some((u) => u.status === 'queued' || u.status === 'uploading');
    if (!hasActive) return;
    const timer = setInterval(() => {
      fetchUploads();
      onRefreshProjects();
    }, 2000);
    return () => clearInterval(timer);
  }, [uploads]);

  const approvedProjects = projects.filter((p) => p.approvedForUpload && p.qa?.passed);
  const chosenProject = projects.find((p) => p.id === selectedProjectId) ?? null;

  const handleStartUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) return;
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await apiRequest('/api/uploads', {
        method: 'POST',
        body: JSON.stringify({
          projectId: selectedProjectId,
          visibility: initialVisibility,
        }),
      });
      setNotice(`Started resumable YouTube upload as ${initialVisibility}.`);
      await fetchUploads();
      onRefreshProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to initiate upload.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResume = async (jobId: string) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/uploads/${jobId}/resume`, { method: 'POST' });
      setNotice('Resumed interrupted upload from last acknowledged byte offset.');
      await fetchUploads();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Resume failed.');
    }
  };

  const handleConfirmPublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!publishTargetJob || !confirmChecked) return;
    setError(null);
    setPublishing(true);
    try {
      const payload: {
        visibility: 'private' | 'unlisted' | 'public';
        publishAt?: string;
        explicitPublishApproval: boolean;
      } = {
        visibility: publishMode === 'schedule' ? 'private' : publishMode,
        explicitPublishApproval: true,
      };
      if (publishMode === 'schedule') {
        if (!publishAtLocal) {
          throw new Error('Select a future date and time for scheduling.');
        }
        payload.publishAt = new Date(publishAtLocal).toISOString();
      }
      await apiRequest(`/api/uploads/${publishTargetJob.id}/publish`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setNotice(
        publishMode === 'schedule'
          ? 'Video scheduled on YouTube with explicit approval.'
          : `Video visibility updated to ${publishMode} with explicit approval.`
      );
      setPublishTargetJob(null);
      setConfirmChecked(false);
      await fetchUploads();
      onRefreshProjects();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update publish status.');
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Start Upload Panel */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Resumable YouTube Upload &amp; Release Control
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Approved videos upload initially as Private or Unlisted. Publishing or scheduling requires separate confirmation.
            </p>
          </div>
          {quota && (
            <div className="text-right font-mono tabular-nums">
              <div className="text-xs font-medium text-slate-900">
                Daily Quota: {quota.unitsUsed.toLocaleString()} / {quota.dailyLimit.toLocaleString()} units
              </div>
              <div className="text-[11px] text-slate-500">
                1,650 units per video + thumbnail upload
              </div>
            </div>
          )}
        </div>

        {!channel ? (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-amber-200 bg-amber-50 p-4">
            <div className="flex items-center gap-3 text-sm text-amber-900">
              <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0" />
              <span>Connect your YouTube channel via OAuth 2.0 before uploading videos.</span>
            </div>
            <button
              type="button"
              onClick={onGoToChannel}
              className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Connect YouTube Channel
            </button>
          </div>
        ) : (
          <form onSubmit={handleStartUpload} className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="lg:col-span-6">
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Approved Video Project
              </label>
              <select
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900"
              >
                <option value="">Select an approved project...</option>
                {approvedProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.seo?.title || p.title}
                  </option>
                ))}
              </select>
              {chosenProject && !chosenProject.approvedForUpload && (
                <p className="mt-1 text-xs text-amber-700">
                  Selected project has not been explicitly approved in Preview &amp; Approval yet.
                </p>
              )}
            </div>

            <div className="lg:col-span-3">
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Initial Upload Visibility
              </label>
              <select
                value={initialVisibility}
                onChange={(e) => setInitialVisibility(e.target.value as 'private' | 'unlisted')}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900"
              >
                <option value="private">Private (Recommended)</option>
                <option value="unlisted">Unlisted</option>
              </select>
            </div>

            <div className="flex items-end lg:col-span-3">
              <button
                type="submit"
                disabled={
                  submitting || !selectedProjectId || !chosenProject?.approvedForUpload
                }
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <UploadCloud className="h-4 w-4" />
                )}
                Upload to YouTube
              </button>
            </div>
          </form>
        )}

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            {notice}
          </div>
        )}
      </section>

      {/* Upload History & Progress Table */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <h3 className="text-base font-semibold text-slate-900">
            Upload History &amp; Scheduled Queue
          </h3>
          <button
            type="button"
            onClick={fetchUploads}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>

        {loading ? (
          <div className="py-8 text-sm text-slate-500">Loading upload jobs...</div>
        ) : uploads.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">
            No uploads started yet. Approve a rendered video in Preview &amp; Approval to upload it here.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {uploads.map((job) => {
              const pct =
                job.total_bytes > 0
                  ? Math.min(100, Math.round((job.bytes_uploaded / job.total_bytes) * 100))
                  : 0;

              return (
                <div key={job.id} className="py-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                        {job.status === 'published' || job.status === 'uploaded' ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                        ) : job.status === 'failed' ? (
                          <XCircle className="h-4 w-4 text-red-600 shrink-0" />
                        ) : job.status === 'scheduled' ? (
                          <Calendar className="h-4 w-4 text-amber-600 shrink-0" />
                        ) : (
                          <Loader2 className="h-4 w-4 animate-spin text-slate-700 shrink-0" />
                        )}
                        <span>{job.project_title || job.project_id}</span>
                      </div>
                      <div className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                        Status: {job.status} · Visibility: {job.visibility} ·{' '}
                        {formatBytes(job.bytes_uploaded)} / {formatBytes(job.total_bytes)} ({pct}%)
                        {job.publish_at ? ` · Scheduled ${new Date(job.publish_at).toLocaleString()}` : ''}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {job.youtube_video_id && (
                        <a
                          href={`https://studio.youtube.com/video/${job.youtube_video_id}/edit`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          YouTube Studio ({job.youtube_video_id})
                        </a>
                      )}

                      {job.status === 'failed' && (
                        <button
                          type="button"
                          onClick={() => handleResume(job.id)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          Resume Upload
                        </button>
                      )}

                      {job.youtube_video_id && job.status !== 'published' && (
                        <button
                          type="button"
                          onClick={() => {
                            setPublishTargetJob(job);
                            setConfirmChecked(false);
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Globe className="h-3.5 w-3.5" />
                          Publish / Schedule
                        </button>
                      )}
                    </div>
                  </div>

                  {(job.status === 'uploading' || job.status === 'queued') && (
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full bg-red-600 transition-all duration-300"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}

                  {job.last_error && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                      {job.last_error}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Separate Explicit Publish / Schedule Confirmation Modal */}
      {publishTargetJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form
            onSubmit={handleConfirmPublish}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <div className="flex items-start gap-3">
              <Lock className="h-5 w-5 text-red-600 mt-0.5 shrink-0" />
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Confirm YouTube Release Action
                </h3>
                <p className="mt-1 text-xs text-slate-600">
                  Separate explicit approval to update visibility for{' '}
                  <span className="font-medium text-slate-900">
                    {publishTargetJob.project_title}
                  </span>{' '}
                  ({publishTargetJob.youtube_video_id}).
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2.5 rounded-lg border border-slate-200 p-3 text-xs cursor-pointer">
                <input
                  type="radio"
                  name="publishMode"
                  checked={publishMode === 'public'}
                  onChange={() => setPublishMode('public')}
                />
                <div>
                  <div className="font-semibold text-slate-900">Publish Publicly Now</div>
                  <div className="text-slate-500">Immediately visible to everyone on YouTube.</div>
                </div>
              </label>

              <label className="flex items-center gap-2.5 rounded-lg border border-slate-200 p-3 text-xs cursor-pointer">
                <input
                  type="radio"
                  name="publishMode"
                  checked={publishMode === 'schedule'}
                  onChange={() => setPublishMode('schedule')}
                />
                <div>
                  <div className="font-semibold text-slate-900">Schedule Future Publish</div>
                  <div className="text-slate-500">Stays Private until the scheduled UTC date/time.</div>
                </div>
              </label>

              <label className="flex items-center gap-2.5 rounded-lg border border-slate-200 p-3 text-xs cursor-pointer">
                <input
                  type="radio"
                  name="publishMode"
                  checked={publishMode === 'unlisted'}
                  onChange={() => setPublishMode('unlisted')}
                />
                <div>
                  <div className="font-semibold text-slate-900">Set to Unlisted</div>
                  <div className="text-slate-500">Only people with the direct link can view.</div>
                </div>
              </label>
            </div>

            {publishMode === 'schedule' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Scheduled Publish Date &amp; Time (Local)
                </label>
                <input
                  type="datetime-local"
                  value={publishAtLocal}
                  onChange={(e) => setPublishAtLocal(e.target.value)}
                  required
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </div>
            )}

            <label className="flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmChecked}
                onChange={(e) => setConfirmChecked(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I explicitly approve applying this visibility/schedule change on my YouTube channel.
              </span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPublishTargetJob(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!confirmChecked || publishing}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-40 cursor-pointer"
              >
                {publishing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Confirm &amp; Apply
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
