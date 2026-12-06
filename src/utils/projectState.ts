import type { VideoProject, YouTubeStatusResponse } from '../types';

export function isValidProject(value: unknown): value is VideoProject {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<VideoProject>;
  return typeof candidate.id === 'string' && candidate.id.trim().length > 0;
}

export function normalizeProjectList(input: unknown): VideoProject[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const result: VideoProject[] = [];
  for (const item of input) {
    if (!isValidProject(item)) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

export function applyProjectCreated(prev: VideoProject[], created: unknown): VideoProject[] {
  const safePrev = normalizeProjectList(prev);
  if (!isValidProject(created)) return safePrev;
  return [created, ...safePrev.filter((p) => p.id !== created.id)];
}

export function applyProjectUpdate(prev: VideoProject[], updated: unknown): VideoProject[] {
  const safePrev = normalizeProjectList(prev);
  if (!isValidProject(updated)) return safePrev;
  let found = false;
  const next = safePrev.map((p) => {
    if (p.id === updated.id) {
      found = true;
      return updated;
    }
    return p;
  });
  return found ? next : [updated, ...next];
}

export function formatChannelQuotaSummary(ytStatus: YouTubeStatusResponse | null | undefined): string {
  const subs = Number(ytStatus?.channel?.subscriber_count ?? 0);
  const safeSubs = Number.isFinite(subs) ? subs : 0;
  const remaining = Number(ytStatus?.quota?.remaining ?? 10000);
  const safeRemaining = Number.isFinite(remaining) ? remaining : 10000;
  return `${safeSubs.toLocaleString()} subs · ${safeRemaining.toLocaleString()} quota left`;
}
