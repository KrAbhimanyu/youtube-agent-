import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Bookmark,
  BookmarkCheck,
  ExternalLink,
  Lightbulb,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { apiRequest } from '../api';
import type { ResearchSession, SavedIdea, TrendingTopic, VideoIdea, VideoProject } from '../types';

interface ResearchViewProps {
  onProjectCreated: (project: VideoProject) => void;
}

export const ResearchView: React.FC<ResearchViewProps> = ({ onProjectCreated }) => {
  const [niche, setNiche] = useState('AI engineering and developer tools');
  const [region, setRegion] = useState('US');
  const [goal, setGoal] = useState('high-retention educational growth');

  const [sessions, setSessions] = useState<ResearchSession[]>([]);
  const [activeSession, setActiveSession] = useState<ResearchSession | null>(null);
  const [ideas, setIdeas] = useState<VideoIdea[]>([]);
  const [savedIdeas, setSavedIdeas] = useState<SavedIdea[]>([]);
  const [selectedTopicTitle, setSelectedTopicTitle] = useState<string>('');

  const [loadingSessions, setLoadingSessions] = useState(true);
  const [researching, setResearching] = useState(false);
  const [generatingIdeas, setGeneratingIdeas] = useState(false);
  const [creatingProjectKey, setCreatingProjectKey] = useState<string | null>(null);
  const [savingIdeaIdx, setSavingIdeaIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const [rRes, sRes] = await Promise.all([
          apiRequest<{ sessions: ResearchSession[] }>('/api/research'),
          apiRequest<{ savedIdeas: SavedIdea[] }>('/api/saved-ideas'),
        ]);
        setSessions(rRes.sessions);
        if (rRes.sessions.length > 0) {
          setActiveSession(rRes.sessions[0]);
        }
        setSavedIdeas(sRes.savedIdeas);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load research history.');
      } finally {
        setLoadingSessions(false);
      }
    })();
  }, []);

  const handleResearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!niche.trim()) return;
    setError(null);
    setResearching(true);
    setIdeas([]);
    try {
      const res = await apiRequest<{ session: ResearchSession }>('/api/research', {
        method: 'POST',
        body: JSON.stringify({ niche: niche.trim(), region, goal }),
      });
      setSessions((prev) => [res.session, ...prev]);
      setActiveSession(res.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Research request failed.');
    } finally {
      setResearching(false);
    }
  };

  const handleGenerateIdeas = async (topic: TrendingTopic) => {
    setError(null);
    setGeneratingIdeas(true);
    setSelectedTopicTitle(topic.title);
    try {
      const topicContext = `${topic.title} — ${topic.trendSignal}. Angle: ${topic.recommendedAngle}. Keywords: ${topic.keywords.join(', ')}`;
      const res = await apiRequest<{ ideas: VideoIdea[] }>('/api/ideas', {
        method: 'POST',
        body: JSON.stringify({
          niche: activeSession?.niche || niche,
          topicContext,
          count: 4,
        }),
      });
      setIdeas(res.ideas);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate video ideas.');
    } finally {
      setGeneratingIdeas(false);
    }
  };

  const handleSaveIdea = async (idea: VideoIdea, idx: number) => {
    setError(null);
    setSavingIdeaIdx(idx);
    try {
      const res = await apiRequest<{ idea: SavedIdea }>('/api/saved-ideas', {
        method: 'POST',
        body: JSON.stringify({
          niche: activeSession?.niche || niche,
          topic: selectedTopicTitle || idea.title,
          title: idea.title,
          hook: idea.hook,
          angle: idea.angle,
          format: idea.format,
          rationale: idea.rationale || '',
          targetKeywords: idea.targetKeywords,
          estimatedRuntimeSec: idea.estimatedRuntimeSec,
        }),
      });
      setSavedIdeas((prev) => [res.idea, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save idea.');
    } finally {
      setSavingIdeaIdx(null);
    }
  };

  const handleDeleteSavedIdea = async (id: string) => {
    try {
      await apiRequest(`/api/saved-ideas/${id}`, { method: 'DELETE' });
      setSavedIdeas((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove saved idea.');
    }
  };

  const handleCreateProject = async (
    idea: Pick<VideoIdea, 'title' | 'hook' | 'angle' | 'format'> & { niche?: string; topic?: string },
    key: string
  ) => {
    setError(null);
    setCreatingProjectKey(key);
    try {
      const res = await apiRequest<{ project: VideoProject }>('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          title: idea.title,
          niche: idea.niche || activeSession?.niche || niche,
          topic: idea.topic || selectedTopicTitle || idea.title,
          hook: idea.hook,
          angle: idea.angle,
          format: idea.format,
        }),
      });
      onProjectCreated(res.project);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create project.');
    } finally {
      setCreatingProjectKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Research Form */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col gap-1 border-b border-slate-100 pb-4">
          <h2 className="text-lg font-semibold text-slate-900">
            Trending Topic &amp; Niche Research
          </h2>
          <p className="text-sm text-slate-600">
            Queries live Google Search grounding via Gemini to surface emerging topics, audience intent, and content gaps without fabricated metrics.
          </p>
        </div>

        <form onSubmit={handleResearch} className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <label htmlFor="niche-input" className="block text-xs font-medium text-slate-700 mb-1.5">
              Channel Niche or Subject
            </label>
            <input
              id="niche-input"
              type="text"
              value={niche}
              onChange={(e) => setNiche(e.target.value)}
              placeholder="e.g. Electric vehicles, personal finance, home espresso"
              className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              required
            />
          </div>

          <div className="lg:col-span-2">
            <label htmlFor="region-select" className="block text-xs font-medium text-slate-700 mb-1.5">
              Target Region
            </label>
            <select
              id="region-select"
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            >
              <option value="US">United States</option>
              <option value="GB">United Kingdom</option>
              <option value="IN">India</option>
              <option value="CA">Canada</option>
              <option value="Global">Global</option>
            </select>
          </div>

          <div className="lg:col-span-3">
            <label htmlFor="goal-select" className="block text-xs font-medium text-slate-700 mb-1.5">
              Content Objective
            </label>
            <select
              id="goal-select"
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            >
              <option value="high-retention educational growth">Educational Growth</option>
              <option value="breaking industry news and analysis">News &amp; Analysis</option>
              <option value="product comparisons and buyer intent">Buyer Intent &amp; Reviews</option>
              <option value="evergreen search traffic">Evergreen Search</option>
            </select>
          </div>

          <div className="flex items-end lg:col-span-2">
            <button
              type="submit"
              disabled={researching}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              {researching ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Researching
                </>
              ) : (
                <>
                  <Search className="h-4 w-4" />
                  Run Research
                </>
              )}
            </button>
          </div>
        </form>

        {error && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        )}
      </section>

      {/* Saved Research Sessions Selector */}
      {sessions.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <span className="text-xs font-medium text-slate-500 whitespace-nowrap shrink-0">
            Recent Briefs:
          </span>
          {sessions.slice(0, 6).map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => {
                setActiveSession(s);
                setIdeas([]);
              }}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeSession?.id === s.id
                  ? 'bg-slate-900 text-white'
                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              {s.niche}
            </button>
          ))}
        </div>
      )}

      {/* Results Grid */}
      {loadingSessions ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-sm text-slate-500">
          Loading research history...
        </div>
      ) : !activeSession ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <TrendingUp className="mx-auto h-8 w-8 text-slate-400" />
          <h3 className="mt-3 text-base font-semibold text-slate-900">
            No Niche Research Yet
          </h3>
          <p className="mt-1 text-sm text-slate-600 max-w-md mx-auto">
            Enter a niche above to gather grounded trending topics, audience demand signals, and high-CTR video ideas.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Trending Topics Column */}
          <div className="xl:col-span-7 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    {activeSession.niche}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    {activeSession.region} · {activeSession.topics.length} trending opportunities ·{' '}
                    {new Date(activeSession.createdAt).toLocaleDateString()}
                  </p>
                </div>
              </div>

              <p className="mt-4 text-sm text-slate-700 leading-relaxed">
                {activeSession.summary}
              </p>

              <div className="mt-6 divide-y divide-slate-100">
                {activeSession.topics.map((topic, idx) => (
                  <div key={idx} className="py-4 first:pt-0 last:pb-0 space-y-1.5">
                    <div className="flex items-start justify-between gap-4">
                      <div className="space-y-1">
                        <div className="text-xs font-medium text-slate-500">
                          {topic.estimatedInterest} Interest
                          {topic.searchIntent ? ` · ${topic.searchIntent}` : ''}
                          {' · '}
                          {topic.targetAudience}
                        </div>
                        <h4 className="text-sm font-semibold text-slate-900">
                          {topic.title}
                        </h4>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleGenerateIdeas(topic)}
                        disabled={generatingIdeas}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Lightbulb className="h-3.5 w-3.5 text-amber-600" />
                        Generate Ideas
                      </button>
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      <span className="font-medium text-slate-800">Why now:</span>{' '}
                      {topic.whyWorthCreating || topic.trendSignal}
                    </p>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      <span className="font-medium text-slate-800">Angle:</span> {topic.recommendedAngle}
                      {topic.competitionNotes ? ` · Competition: ${topic.competitionNotes}` : ''}
                    </p>
                    <p className="text-xs text-slate-500 font-mono">
                      {topic.keywords.join(' · ')}
                    </p>
                  </div>
                ))}
              </div>

              {activeSession.sources.length > 0 && (
                <div className="mt-6 border-t border-slate-100 pt-4">
                  <h4 className="text-xs font-semibold text-slate-700 mb-2">
                    Verified Web Sources
                  </h4>
                  <ul className="space-y-1.5">
                    {activeSession.sources.slice(0, 6).map((src, i) => (
                      <li key={i}>
                        <a
                          href={src.uri}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-xs text-slate-600 hover:text-slate-900 underline-offset-2 hover:underline"
                        >
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          <span className="truncate max-w-lg">{src.title}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>

          {/* Generated Video Ideas Column */}
          <div className="xl:col-span-5 space-y-6">
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="border-b border-slate-100 pb-4">
                <h3 className="text-base font-semibold text-slate-900">
                  Generated Video Concepts
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {selectedTopicTitle
                    ? `Topic: ${selectedTopicTitle}`
                    : 'Select "Generate Ideas" on any trending topic to draft concepts.'}
                </p>
              </div>

              {generatingIdeas ? (
                <div className="py-12 text-center text-sm text-slate-500">
                  <Loader2 className="mx-auto h-6 w-6 animate-spin text-red-600 mb-2" />
                  Drafting high-retention video angles...
                </div>
              ) : ideas.length === 0 ? (
                <div className="py-10 text-center">
                  <Sparkles className="mx-auto h-7 w-7 text-slate-300" />
                  <p className="mt-2 text-sm text-slate-600">
                    Click <span className="font-medium text-slate-900">Generate Ideas</span> on a trending topic to draft concepts.
                  </p>
                </div>
              ) : (
                <div className="mt-4 divide-y divide-slate-100">
                  {ideas.map((idea, idx) => {
                    const alreadySaved = savedIdeas.some((s) => s.title === idea.title);
                    return (
                      <div key={idx} className="py-4 first:pt-0 last:pb-0 space-y-2">
                        <div className="text-xs text-slate-500 font-mono tabular-nums">
                          {idea.format.replace('_', ' ')} · ~{idea.estimatedRuntimeSec}s
                        </div>
                        <h4 className="text-sm font-semibold text-slate-900">
                          {idea.title}
                        </h4>
                        <p className="text-xs text-slate-600">
                          <span className="font-medium text-slate-800">Hook:</span> {idea.hook}
                        </p>
                        <p className="text-xs text-slate-600">
                          <span className="font-medium text-slate-800">Angle:</span> {idea.angle}
                        </p>
                        {idea.rationale && (
                          <p className="text-xs text-slate-600">
                            <span className="font-medium text-slate-800">Why create:</span> {idea.rationale}
                          </p>
                        )}
                        <div className="pt-2 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleCreateProject(idea, `gen_${idx}`)}
                            disabled={creatingProjectKey === `gen_${idx}`}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {creatingProjectKey === `gen_${idx}` ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Plus className="h-3.5 w-3.5" />
                            )}
                            Create Project
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleSaveIdea(idea, idx)}
                            disabled={alreadySaved || savingIdeaIdx === idx}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            {alreadySaved ? (
                              <BookmarkCheck className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Bookmark className="h-3.5 w-3.5" />
                            )}
                            {alreadySaved ? 'Saved' : 'Save Idea'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Persisted Saved Ideas Library */}
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  Saved Ideas Library ({savedIdeas.length})
                </h3>
              </div>

              {savedIdeas.length === 0 ? (
                <p className="text-xs text-slate-500 py-4">
                  Save video concepts above to keep them in your editorial backlog.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                  {savedIdeas.map((saved) => (
                    <div key={saved.id} className="py-3 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                            {saved.niche} · {saved.format} · ~{saved.estimatedRuntimeSec}s
                          </div>
                          <div className="text-xs font-semibold text-slate-900">{saved.title}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteSavedIdea(saved.id)}
                          title="Remove saved idea"
                          className="p-1 text-slate-400 hover:text-red-700 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCreateProject(saved, saved.id)}
                        disabled={creatingProjectKey === saved.id}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Open in Studio
                        <ArrowRight className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
