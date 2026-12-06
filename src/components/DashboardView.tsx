import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Compass,
  Film,
  PlaySquare,
  ShieldCheck,
  UploadCloud,
} from 'lucide-react';
import { formatDuration } from '../api';
import type { AppTab, VideoProject, YouTubeStatusResponse } from '../types';
import { normalizeProjectList } from '../utils/projectState';

interface DashboardViewProps {
  projects: VideoProject[];
  ytStatus: YouTubeStatusResponse | null;
  onNavigate: (tab: AppTab) => void;
  onSelectProject: (project: VideoProject, targetTab: AppTab) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  projects,
  ytStatus,
  onNavigate,
  onSelectProject,
}) => {
  const safeProjects = normalizeProjectList(projects);
  const readyOrApproved = safeProjects.filter(
    (p) => p.status === 'ready_for_approval' || p.approvedForUpload
  ).length;
  const uploadedOrScheduled = safeProjects.filter(
    (p) => p.status === 'uploaded' || p.status === 'scheduled' || p.status === 'published'
  ).length;
  const qaAttention = safeProjects.filter((p) => p.status === 'qa_attention').length;

  return (
    <div className="space-y-6">
      {/* Top KPI Row */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Video Projects</div>
          <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {safeProjects.length}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Persisted in SQLite workspace
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Ready / Approved</div>
          <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {readyOrApproved}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Passed automated QA gates
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Published / Uploaded</div>
          <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {uploadedOrScheduled}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {ytStatus?.channel
              ? ytStatus.channel.channel_title
              : 'YouTube channel not connected'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">Daily YouTube Quota Left</div>
          <div className="mt-2 text-2xl font-bold text-slate-900 font-mono tabular-nums">
            {(ytStatus?.quota?.remaining ?? 10000).toLocaleString()}
          </div>
          <div className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {(ytStatus?.quota?.unitsUsed ?? 0).toLocaleString()} /{' '}
            {(ytStatus?.quota?.dailyLimit ?? 10000).toLocaleString()} units used
          </div>
        </div>
      </section>

      {/* End-to-End Pipeline Launcher */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              End-to-End Production Workflow
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Research grounded topics, generate validated scripts and Gemini TTS voiceovers, render 1080p MP4s, inspect QA, and publish safely.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('research')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Start Topic Research
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
          <button
            type="button"
            onClick={() => onNavigate('research')}
            className="text-left rounded-lg border border-slate-200 p-4 hover:border-slate-300 hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Compass className="h-4 w-4 text-red-600 shrink-0" />
              01. Topic Discovery
            </div>
            <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
              Live Google Search grounding, search intent analysis, and saved ideas library.
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('studio')}
            className="text-left rounded-lg border border-slate-200 p-4 hover:border-slate-300 hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Film className="h-4 w-4 text-slate-700 shrink-0" />
              02. Script, Voice &amp; Video
            </div>
            <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
              Multi-format scriptwriter, WAV voiceovers, 1080p visuals, thumbnails &amp; SEO.
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('preview')}
            className="text-left rounded-lg border border-slate-200 p-4 hover:border-slate-300 hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <PlaySquare className="h-4 w-4 text-slate-700 shrink-0" />
              03. QA &amp; Preview Gate
            </div>
            <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
              Automated FFprobe &amp; LUFS loudness checks with explicit approval before upload.
            </p>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('upload')}
            className="text-left rounded-lg border border-slate-200 p-4 hover:border-slate-300 hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <UploadCloud className="h-4 w-4 text-slate-700 shrink-0" />
              04. Resumable Upload
            </div>
            <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
              Chunked YouTube upload as Private/Unlisted with separate publish confirmation.
            </p>
          </button>
        </div>
      </section>

      {/* Active Projects Table */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Active Production Projects
            </h3>
            {qaAttention > 0 && (
              <p className="text-xs text-amber-700 mt-0.5 flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5" />
                {qaAttention} project(s) require quality validation fixes before approval.
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => onNavigate('history')}
            className="text-xs font-medium text-slate-700 hover:text-slate-900 hover:underline cursor-pointer"
          >
            View Full Production History
          </button>
        </div>

        {safeProjects.length === 0 ? (
          <div className="py-12 text-center">
            <Film className="mx-auto h-8 w-8 text-slate-300" />
            <h4 className="mt-3 text-sm font-semibold text-slate-900">
              No Video Projects Created Yet
            </h4>
            <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
              Start in Research &amp; Ideas to discover a topic, or open Production Studio to create a new video from scratch.
            </p>
            <div className="mt-4 flex justify-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate('research')}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
              >
                Research Topics
              </button>
              <button
                type="button"
                onClick={() => onNavigate('studio')}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Open Studio
              </button>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2.5 pr-4 font-medium">Project Title</th>
                  <th className="py-2.5 px-3 font-medium">Format / Niche</th>
                  <th className="py-2.5 px-3 font-medium">Stage Status</th>
                  <th className="py-2.5 px-3 font-medium text-right">Duration</th>
                  <th className="py-2.5 pl-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {safeProjects.slice(0, 8).map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="py-3 pr-4">
                      <div className="font-medium text-slate-900 truncate max-w-xs">
                        {p.seo?.title || p.title || 'Untitled Project'}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        Updated {p.updated_at ? new Date(p.updated_at).toLocaleDateString() : '—'} ·{' '}
                        {Array.isArray(p.script) ? p.script.length : 0} scenes
                      </div>
                    </td>
                    <td className="py-3 px-3 text-slate-600">
                      <span className="capitalize">{(p.format || 'educational').replace(/_/g, ' ')}</span>
                      <span className="text-slate-400"> · </span>
                      <span>{p.niche || 'General'}</span>
                    </td>
                    <td className="py-3 px-3">
                      <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                        {p.approvedForUpload || p.status === 'published' || p.status === 'uploaded' ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                        ) : p.status === 'qa_attention' ? (
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                        ) : (
                          <ShieldCheck className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                        )}
                        <span className="capitalize">{(p.status || 'draft').replace(/_/g, ' ')}</span>
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">
                      {(p.duration_sec ?? 0) > 0 ? formatDuration(p.duration_sec) : '—'}
                    </td>
                    <td className="py-3 pl-3 text-right whitespace-nowrap space-x-2">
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
    </div>
  );
};
