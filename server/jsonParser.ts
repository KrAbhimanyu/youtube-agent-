/**
 * Robust JSON extraction, syntax repair (including unquoted object keys / "key must be a string"),
 * and strict runtime schema validation for Gemini structured outputs.
 */

export class JsonValidationError extends Error {
  public readonly rawSnippet: string;
  constructor(message: string, rawText = '') {
    super(message);
    this.name = 'JsonValidationError';
    this.rawSnippet = rawText.slice(0, 400);
  }
}

/**
 * Strips markdown code fences and extracts the outermost balanced JSON object/array,
 * ignoring leading/trailing natural language prose.
 */
export function extractJsonCandidate(rawText: string): string {
  const trimmed = String(rawText ?? '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    throw new JsonValidationError('Empty model response where JSON was expected.', rawText);
  }

  // Prefer fenced block if present
  const fenceMatch = trimmed.match(/```(?:json|JSON)?\s*([\s\S]*?)\s*```/);
  const source = fenceMatch ? fenceMatch[1].trim() : trimmed;

  // Locate first '{' or '[' outside strings
  let startIdx = -1;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{' || ch === '[') {
      startIdx = i;
      break;
    }
  }
  if (startIdx === -1) {
    throw new JsonValidationError('No JSON object or array found in response.', trimmed);
  }

  const stack: string[] = [];
  let inString: '"' | "'" | null = null;
  let escaped = false;

  for (let i = startIdx; i < source.length; i++) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inString) {
      if (ch === '\\') {
        escaped = true;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = ch;
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === '[') {
      stack.push(']');
    } else if (ch === '}' || ch === ']') {
      if (stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
        if (stack.length === 0) {
          return source.slice(startIdx, i + 1);
        }
      }
    }
  }

  return source.slice(startIdx);
}

/**
 * Repairs common malformed LLM JSON issues outside string literals:
 * - Unquoted object keys (fixes "Invalid JSON: key must be a string")
 * - Single-quoted strings/keys
 * - Trailing commas before `}` or `]`
 * - Single-line (`//`) and block (`/* ... *\/`) comments outside strings
 * - Raw literal newlines/carriage returns/tabs inside double-quoted strings
 */
export function repairMalformedJson(input: string): string {
  const len = input.length;
  let out = '';
  let i = 0;

  type Container = 'object' | 'array';
  const containers: Container[] = [];
  let expectObjectKey = false;

  const skipWhitespaceAndComments = () => {
    while (i < len) {
      const ch = input[i];
      if (/\s/.test(ch)) {
        out += ch;
        i++;
      } else if (ch === '/' && input[i + 1] === '/') {
        i += 2;
        while (i < len && input[i] !== '\n') i++;
      } else if (ch === '/' && input[i + 1] === '*') {
        i += 2;
        while (i < len && !(input[i] === '*' && input[i + 1] === '/')) i++;
        i += 2;
      } else {
        break;
      }
    }
  };

  while (i < len) {
    skipWhitespaceAndComments();
    if (i >= len) break;

    const ch = input[i];

    // String literals ("..." or '...')
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      out += '"';
      while (i < len) {
        const sc = input[i];
        if (sc === '\\') {
          const next = input[i + 1] ?? '';
          if (quote === "'" && next === "'") {
            out += "'";
            i += 2;
            continue;
          }
          if (next === 'n' || next === 'r' || next === 't' || next === 'b' || next === 'f' || next === '"' || next === '\\' || next === '/' || next === 'u') {
            out += '\\' + next;
            i += 2;
            continue;
          }
          out += '\\\\';
          i++;
          continue;
        }
        if (sc === quote) {
          i++;
          break;
        }
        if (sc === '"' && quote === "'") {
          out += '\\"';
          i++;
          continue;
        }
        if (sc === '\n') {
          out += '\\n';
          i++;
          continue;
        }
        if (sc === '\r') {
          out += '\\r';
          i++;
          continue;
        }
        if (sc === '\t') {
          out += '\\t';
          i++;
          continue;
        }
        out += sc;
        i++;
      }
      out += '"';
      if (expectObjectKey) expectObjectKey = false;
      continue;
    }

    // Trailing comma removal before } or ]
    if (ch === ',') {
      let j = i + 1;
      while (j < len && /\s/.test(input[j])) j++;
      if (input[j] === '}' || input[j] === ']') {
        i++;
        continue;
      }
      out += ',';
      i++;
      if (containers[containers.length - 1] === 'object') {
        expectObjectKey = true;
      }
      continue;
    }

    if (ch === '{') {
      containers.push('object');
      expectObjectKey = true;
      out += '{';
      i++;
      continue;
    }

    if (ch === '}') {
      containers.pop();
      expectObjectKey = false;
      out += '}';
      i++;
      continue;
    }

    if (ch === '[') {
      containers.push('array');
      expectObjectKey = false;
      out += '[';
      i++;
      continue;
    }

    if (ch === ']') {
      containers.pop();
      expectObjectKey = false;
      out += ']';
      i++;
      continue;
    }

    if (ch === ':') {
      expectObjectKey = false;
      out += ':';
      i++;
      continue;
    }

    // Unquoted object key (fixes Invalid JSON: key must be a string)
    if (expectObjectKey && /[a-zA-Z_$]/.test(ch)) {
      let key = '';
      while (i < len && /[a-zA-Z0-9_$-]/.test(input[i])) {
        key += input[i];
        i++;
      }
      // Look ahead for colon
      let k = i;
      while (k < len && /\s/.test(input[k])) k++;
      if (input[k] === ':') {
        out += `"${key}"`;
        expectObjectKey = false;
      } else {
        out += key;
      }
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

export function parseAndValidateJson<T>(
  rawText: string,
  validator: (parsed: unknown) => T
): T {
  let candidate: string;
  try {
    // Fast path: rawText is already strict valid JSON
    const direct = JSON.parse(rawText);
    return validator(direct);
  } catch {
    candidate = extractJsonCandidate(rawText);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    const repaired = repairMalformedJson(candidate);
    try {
      parsed = JSON.parse(repaired);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new JsonValidationError(`Invalid JSON after repair: ${msg}`, candidate);
    }
  }

  return validator(parsed);
}

function asNonEmptyString(val: unknown, fallback = ''): string {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : fallback;
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .map((item) => (typeof item === 'string' ? item.trim() : String(item ?? '').trim()))
    .filter(Boolean);
}

export interface ValidatedTopicItem {
  title: string;
  trendSignal: string;
  targetAudience: string;
  recommendedAngle: string;
  whyWorthCreating: string;
  searchIntent: string;
  competitionNotes: string;
  estimatedInterest: 'High' | 'Rising' | 'Evergreen';
  keywords: string[];
}

export interface ValidatedTopicsReport {
  summary: string;
  topics: ValidatedTopicItem[];
}

export function validateTrendingTopicsPayload(parsed: unknown): ValidatedTopicsReport {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new JsonValidationError('Topics response must be a JSON object with summary and topics.');
  }
  const obj = parsed as Record<string, unknown>;
  const summary = asNonEmptyString(obj.summary);
  const rawTopics = Array.isArray(obj.topics) ? obj.topics : [];
  if (!summary || rawTopics.length === 0) {
    throw new JsonValidationError('Research payload missing non-empty summary or topics array.');
  }

  const topics: ValidatedTopicItem[] = rawTopics.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new JsonValidationError(`Topic item at index ${idx} is not an object.`);
    }
    const t = item as Record<string, unknown>;
    const title = asNonEmptyString(t.title);
    const trendSignal = asNonEmptyString(t.trendSignal);
    const recommendedAngle = asNonEmptyString(t.recommendedAngle);
    if (!title || !trendSignal) {
      throw new JsonValidationError(`Topic ${idx + 1} missing required title or trendSignal.`);
    }
    const rawInterest = asNonEmptyString(t.estimatedInterest, 'Rising');
    const estimatedInterest: 'High' | 'Rising' | 'Evergreen' =
      rawInterest === 'High' || rawInterest === 'Evergreen' ? rawInterest : 'Rising';

    return {
      title,
      trendSignal,
      targetAudience: asNonEmptyString(t.targetAudience, 'General YouTube audience'),
      recommendedAngle: recommendedAngle || trendSignal,
      whyWorthCreating: asNonEmptyString(t.whyWorthCreating, recommendedAngle || trendSignal),
      searchIntent: asNonEmptyString(t.searchIntent, 'Informational'),
      competitionNotes: asNonEmptyString(t.competitionNotes, 'Qualitative assessment only'),
      estimatedInterest,
      keywords: asStringArray(t.keywords).slice(0, 8),
    };
  });

  return { summary, topics };
}

export interface ValidatedVideoIdea {
  title: string;
  hook: string;
  angle: string;
  format: string;
  rationale: string;
  targetKeywords: string[];
  estimatedRuntimeSec: number;
}

export function validateVideoIdeasPayload(parsed: unknown): ValidatedVideoIdea[] {
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { ideas?: unknown }).ideas)
      ? (parsed as { ideas: unknown[] }).ideas
      : null;

  if (!arr || arr.length === 0) {
    throw new JsonValidationError('Video ideas payload must be a non-empty array.');
  }

  return arr.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new JsonValidationError(`Video idea at index ${idx} must be an object.`);
    }
    const obj = item as Record<string, unknown>;
    const title = asNonEmptyString(obj.title);
    const hook = asNonEmptyString(obj.hook);
    const angle = asNonEmptyString(obj.angle);
    if (!title || !hook || !angle) {
      throw new JsonValidationError(`Idea ${idx + 1} missing required title, hook, or angle.`);
    }
    const rawRuntime = Number(obj.estimatedRuntimeSec ?? 60) || 60;
    const runtime = Math.max(15, rawRuntime);
    return {
      title,
      hook,
      angle,
      format: asNonEmptyString(obj.format, 'educational'),
      rationale: asNonEmptyString(obj.rationale, angle),
      targetKeywords: asStringArray(obj.targetKeywords).slice(0, 8),
      estimatedRuntimeSec: Math.round(runtime),
    };
  });
}

const VALID_GRAPHIC_TYPES = [
  'hero_stat',
  'comparison',
  'timeline',
  'concept_diagram',
  'quote_callout',
  'scene_illustration',
] as const;

const VALID_CAMERA_MOTIONS = ['zoom_in', 'zoom_out', 'pan_left', 'pan_right'] as const;

const VALID_SHOT_TYPES = [
  'wide',
  'medium',
  'close_up',
  'detail',
  'aerial',
  'isometric',
  'diagram',
] as const;

const VALID_TRANSITION_TYPES = [
  'crossfade',
  'dip_black',
  'wipe_left',
  'slide_up',
  'cut',
] as const;

const VALID_OVERLAY_EFFECTS = [
  'none',
  'vignette',
  'grid',
  'film_grain',
  'light_leak',
] as const;

export interface ValidatedScriptScene {
  sceneIndex: number;
  sectionLabel: string;
  narration: string;
  onScreenText: string;
  visualConcept: string;
  graphicType: (typeof VALID_GRAPHIC_TYPES)[number];
  statHighlight?: string;
  bulletPoints?: string[];
  cameraMotion: (typeof VALID_CAMERA_MOTIONS)[number];
  accentColor?: string;
  svgArtwork?: string;
  narrativePurpose?: string;
  shotType?: (typeof VALID_SHOT_TYPES)[number];
  transitionType?: (typeof VALID_TRANSITION_TYPES)[number];
  transitionDurationSec?: number;
  composition?: string;
  lighting?: string;
  colorPalette?: string;
  environment?: string;
  subjectDescription?: string;
  aspectRatio?: string;
  estimatedDurationSec?: number;
  lowerThirdText?: string;
  lowerThirdSubtext?: string;
  overlayEffect?: (typeof VALID_OVERLAY_EFFECTS)[number];
  assetSource?: string;
  assetProvider?: string;
  licenseAttribution?: string;
}

export function validateScriptScenesPayload(
  parsed: unknown,
  options?: { minScenes?: number }
): ValidatedScriptScene[] {
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { scenes?: unknown }).scenes)
      ? (parsed as { scenes: unknown[] }).scenes
      : null;

  const minScenes = Math.max(1, options?.minScenes ?? 2);
  if (!arr || arr.length < minScenes) {
    throw new JsonValidationError(
      `Script must contain at least ${minScenes} valid scene(s) (received ${arr ? arr.length : 0}).`
    );
  }

  return arr.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new JsonValidationError(`Scene ${idx + 1} is not a JSON object.`);
    }
    const s = item as Record<string, unknown>;
    const sectionLabel = asNonEmptyString(s.sectionLabel);
    const narration = asNonEmptyString(s.narration);
    const onScreenText = asNonEmptyString(s.onScreenText);
    const visualConcept = asNonEmptyString(s.visualConcept);

    if (!sectionLabel) {
      throw new JsonValidationError(`Scene ${idx + 1} is missing sectionLabel.`);
    }
    if (!narration || narration.length < 10) {
      throw new JsonValidationError(`Scene ${idx + 1} has empty or too-short narration.`);
    }
    if (!onScreenText) {
      throw new JsonValidationError(`Scene ${idx + 1} is missing onScreenText.`);
    }
    if (!visualConcept) {
      throw new JsonValidationError(`Scene ${idx + 1} is missing visualConcept.`);
    }

    const rawGraphic = asNonEmptyString(s.graphicType, 'concept_diagram');
    const graphicType = (VALID_GRAPHIC_TYPES as readonly string[]).includes(rawGraphic)
      ? (rawGraphic as ValidatedScriptScene['graphicType'])
      : 'concept_diagram';

    const rawMotion = asNonEmptyString(s.cameraMotion, 'zoom_in');
    const cameraMotion = (VALID_CAMERA_MOTIONS as readonly string[]).includes(rawMotion)
      ? (rawMotion as ValidatedScriptScene['cameraMotion'])
      : 'zoom_in';

    const rawShot = asNonEmptyString(s.shotType, 'medium');
    const shotType = (VALID_SHOT_TYPES as readonly string[]).includes(rawShot)
      ? (rawShot as ValidatedScriptScene['shotType'])
      : 'medium';

    const rawTransition = asNonEmptyString(s.transitionType, 'crossfade');
    const transitionType = (VALID_TRANSITION_TYPES as readonly string[]).includes(rawTransition)
      ? (rawTransition as ValidatedScriptScene['transitionType'])
      : 'crossfade';

    const rawOverlay = asNonEmptyString(s.overlayEffect, 'vignette');
    const overlayEffect = (VALID_OVERLAY_EFFECTS as readonly string[]).includes(rawOverlay)
      ? (rawOverlay as ValidatedScriptScene['overlayEffect'])
      : 'vignette';

    const accentColor = asNonEmptyString(s.accentColor, '#EF4444');
    const words = narration.split(/\s+/).filter(Boolean).length;
    const defaultEstDur = Number(Math.max(3, words / 2.45).toFixed(1));
    const parsedEstDur = Number(s.estimatedDurationSec);

    return {
      sceneIndex: idx,
      sectionLabel,
      narration,
      onScreenText,
      visualConcept,
      graphicType,
      statHighlight: asNonEmptyString(s.statHighlight) || undefined,
      bulletPoints: asStringArray(s.bulletPoints).slice(0, 4),
      cameraMotion,
      accentColor: /^#[0-9a-fA-F]{6}$/.test(accentColor) ? accentColor : '#EF4444',
      svgArtwork: typeof s.svgArtwork === 'string' ? s.svgArtwork : undefined,
      narrativePurpose: asNonEmptyString(s.narrativePurpose) || undefined,
      shotType,
      transitionType,
      transitionDurationSec:
        Number.isFinite(Number(s.transitionDurationSec)) && Number(s.transitionDurationSec) >= 0
          ? Math.min(1.5, Number(s.transitionDurationSec))
          : 0.4,
      composition: asNonEmptyString(s.composition) || undefined,
      lighting: asNonEmptyString(s.lighting) || undefined,
      colorPalette: asNonEmptyString(s.colorPalette) || undefined,
      environment: asNonEmptyString(s.environment) || undefined,
      subjectDescription: asNonEmptyString(s.subjectDescription) || undefined,
      aspectRatio: asNonEmptyString(s.aspectRatio, '16:9'),
      estimatedDurationSec:
        Number.isFinite(parsedEstDur) && parsedEstDur > 0 ? parsedEstDur : defaultEstDur,
      lowerThirdText: asNonEmptyString(s.lowerThirdText) || undefined,
      lowerThirdSubtext: asNonEmptyString(s.lowerThirdSubtext) || undefined,
      overlayEffect,
      assetSource: asNonEmptyString(s.assetSource) || undefined,
      assetProvider: asNonEmptyString(s.assetProvider) || undefined,
      licenseAttribution: asNonEmptyString(s.licenseAttribution) || undefined,
    };
  });
}

export interface ValidatedThumbnailSpec {
  id: string;
  headline: string;
  sublabel: string;
  badgeText: string;
  primaryColor: string;
  backgroundColor: string;
  compositionStyle: 'bold_split' | 'stat_spotlight' | 'editorial_frame';
  focalSvg?: string;
}

export function validateThumbnailSpecsPayload(parsed: unknown): ValidatedThumbnailSpec[] {
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { thumbnails?: unknown }).thumbnails)
      ? (parsed as { thumbnails: unknown[] }).thumbnails
      : null;

  if (!arr || arr.length === 0) {
    throw new JsonValidationError('Thumbnail concepts response must be a non-empty array.');
  }

  return arr.slice(0, 3).map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new JsonValidationError(`Thumbnail ${idx + 1} is not an object.`);
    }
    const t = item as Record<string, unknown>;
    const headline = asNonEmptyString(t.headline);
    const sublabel = asNonEmptyString(t.sublabel);
    if (!headline) {
      throw new JsonValidationError(`Thumbnail ${idx + 1} missing headline.`);
    }
    const rawComp = asNonEmptyString(t.compositionStyle, 'bold_split');
    const compositionStyle: ValidatedThumbnailSpec['compositionStyle'] =
      rawComp === 'stat_spotlight' || rawComp === 'editorial_frame' ? rawComp : 'bold_split';

    const primary = asNonEmptyString(t.primaryColor, '#EF4444');
    const bg = asNonEmptyString(t.backgroundColor, '#090D16');

    return {
      id: asNonEmptyString(t.id, `thumb_${idx + 1}`),
      headline,
      sublabel: sublabel || 'Full Breakdown',
      badgeText: asNonEmptyString(t.badgeText, 'EXPLAINED'),
      primaryColor: /^#[0-9a-fA-F]{6}$/.test(primary) ? primary : '#EF4444',
      backgroundColor: /^#[0-9a-fA-F]{6}$/.test(bg) ? bg : '#090D16',
      compositionStyle,
      focalSvg: typeof t.focalSvg === 'string' ? t.focalSvg : undefined,
    };
  });
}

export interface ValidatedSeoMetadata {
  title: string;
  description: string;
  tags: string[];
  hashtags: string[];
  categoryId: string;
  defaultLanguage: string;
}

export function validateSeoMetadataPayload(parsed: unknown): ValidatedSeoMetadata {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new JsonValidationError('SEO response must be a JSON object.');
  }
  const s = parsed as Record<string, unknown>;
  const title = asNonEmptyString(s.title);
  const description = asNonEmptyString(s.description);
  if (!title || !description) {
    throw new JsonValidationError('SEO metadata missing required title or description.');
  }

  const trimmedTags: string[] = [];
  let charSum = 0;
  for (const tag of asStringArray(s.tags)) {
    if (charSum + tag.length + 1 > 480) break;
    trimmedTags.push(tag);
    charSum += tag.length + 1;
  }

  const hashtags = asStringArray(s.hashtags)
    .map((h) => (h.startsWith('#') ? h : `#${h.replace(/\s+/g, '')}`))
    .slice(0, 5);

  const rawCat = asNonEmptyString(s.categoryId, '28');
  return {
    title: title.slice(0, 100),
    description,
    tags: trimmedTags,
    hashtags,
    categoryId: /^\d+$/.test(rawCat) ? rawCat : '28',
    defaultLanguage: asNonEmptyString(s.defaultLanguage, 'en'),
  };
}
