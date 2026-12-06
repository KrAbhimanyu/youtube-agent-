import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  History,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { apiRequest, formatBytes, formatDuration } from '../api';
import type { AppTab, JobLog, UploadJob, VideoProject } from '../types';

interface HistoryViewProps {
  onSelectProject: (project: VideoProject, targetTab: AppTab) => void;
}

export const HistoryView: React.FC<HistoryViewProps> = ({ onSelectProject }) => {
  const [projects, setProjects] = useState<VideoProject[]>([]);
  const [uploads, setUploads] = useState<UploadJob[]>([]);
  const [logs, setLogs] = useState<JobLog[]>([]);
  const [filter, setFilter] = useState<'all' | 'projects' | 'uploads' | 'logs'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadHistory = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{
        projects: VideoProject[];
        uploads: UploadJob[];
        logs: JobLog[];
      }>('/api/history');
      setProjects(res.projects);
      setUploads(res.uploads);
      setLogs(res.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load production history.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadHistory();
  }, []);

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2.5">
            <History className="h-5 w-5 text-slate-700" />
            <div>
              <h2 className="text-lg font-semibold text-slate-900">Production History &amp; Audit Trail</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                All projects, script version counts, MP4 render hashes, upload jobs, and recovery logs.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(['all', 'projects', 'uploads', 'logs'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFilter(tab)}
                  className={`rounded-md px-3 py-1 text-xs font-medium capitalize transition-colors cursor-pointer ${
                    filter === tab
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={loadHistory}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Refresh
            </button>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        )}
      </section>

      {(filter === 'all' || filter === 'projects') && (
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-3">
            Projects &amp; Rendered Masters ({projects.length})
          </h3>
          {projects.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">No projects created yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-4 font-medium">Project</th>
                    <th className="py-2 px-3 font-medium">Format</th>
                    <th className="py-2 px-3 font-medium text-right">Versions</th>
                    <th className="py-2 px-3 font-medium text-right">Duration</th>
                    <th className="py-2 px-3 font-medium">Status</th>
                    <th className="py-2 pl-3 font-medium text-right">Open</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {projects.map((p) => (
                    <tr key={p.id}>
                      <td className="py-2.5 pr-4">
                        <div className="font-medium text-slate-900">{p.title}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {p.id}
                          {p.video_hash ? ` · sha256:${p.video_hash.slice(0, 10)}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 capitalize">
                        {p.format.replace(/_/g, ' ')}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                        {p.scriptVersionCount ?? 0}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                        {p.duration_sec > 0 ? formatDuration(p.duration_sec) : '—'}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-800 capitalize">
                        {p.status.replace(/_/g, ' ')}
                      </td>
                      <td className="py-2.5 pl-3 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => onSelectProject(p, 'studio')}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          Studio
                        </button>
                        {p.video_path && (
                          <button
                            type="button"
                            onClick={() => onSelectProject(p, 'preview')}
                            className="rounded bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 cursor-pointer"
                          >
                            Preview
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {(filter === 'all' || filter === 'uploads') && (
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-3">
            YouTube Upload Jobs ({uploads.length})
          </h3>
          {uploads.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">No YouTube upload jobs recorded yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {uploads.map((job) => (
                <div key={job.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-1.5 font-medium text-slate-900">
                      {job.status === 'published' || job.status === 'uploaded' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      ) : job.status === 'failed' ? (
                        <XCircle className="h-3.5 w-3.5 text-red-600" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                      )}
                      <span>{job.project_title || job.project_id}</span>
                    </div>
                    <div className="mt-0.5 text-slate-500 font-mono tabular-nums">
                      {job.status} · {job.visibility} · {formatBytes(job.bytes_uploaded)} / {formatBytes(job.total_bytes)}
                      {job.last_error ? ` · ${job.last_error}` : ''}
                    </div>
                  </div>
                  {job.youtube_video_id && (
                    <a
                      href={`https://studio.youtube.com/video/${job.youtube_video_id}/edit`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-slate-700 hover:underline font-mono"
                    >
                      {job.youtube_video_id}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {(filter === 'all' || filter === 'logs') && (
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-3">
            System &amp; Pipeline Event Logs ({logs.length})
          </h3>
          {logs.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">No events logged yet.</p>
          ) : (
            <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 text-xs">
              {logs.map((log) => (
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
                    {new Date(log.created_at).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
