import { GoogleGenAI, Type, type Schema } from '@google/genai';
import { generateStableSceneId } from './db.ts';
import {
  JsonValidationError,
  parseAndValidateJson,
  validateScriptScenesPayload,
  validateSeoMetadataPayload,
  validateThumbnailSpecsPayload,
  validateTrendingTopicsPayload,
  validateVideoIdeasPayload,
} from './jsonParser.ts';
import type { SceneVisualSpec, ThumbnailSpec } from './svgRenderer.ts';

let cachedKey = '';
let sharedAi: GoogleGenAI | null = null;
let sharedTtsAi: GoogleGenAI | null = null;

function ensureApiKey(): string {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets.'
    );
  }
  if (apiKey !== cachedKey) {
    cachedKey = apiKey;
    sharedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    sharedTtsAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return apiKey;
}

function getAiClient(): GoogleGenAI {
  ensureApiKey();
  return sharedAi!;
}

function getTtsClient(): GoogleGenAI {
  ensureApiKey();
  return sharedTtsAi!;
}

export function formatGeminiError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return new Error(
      'Gemini API rate limit or quota exceeded (429). Check your Gemini API plan/billing in Settings > Secrets and try again.'
    );
  }
  if (raw.includes('PERMISSION_DENIED') || raw.includes('403') || raw.includes('API_KEY_INVALID')) {
    return new Error(
      'Gemini API key is invalid or lacks permission. Verify GEMINI_API_KEY in Settings > Secrets.'
    );
  }
  if (raw.includes('NOT_FOUND') || raw.includes('404')) {
    return new Error(`Gemini model not found or unavailable: ${raw.slice(0, 180)}`);
  }
  return err instanceof Error ? err : new Error(raw);
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isHardQuota =
        msg.includes('exceeded your current quota') ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('API_KEY_INVALID');
      const isTransient =
        !isHardQuota &&
        (msg.includes('503') || msg.includes('500') || msg.includes('ECONNRESET') || msg.includes('429'));
      if (!isTransient || attempt === maxRetries) {
        throw formatGeminiError(err);
      }
      await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt)));
    }
  }
  throw formatGeminiError(lastError);
}

async function generateJsonWithRecovery<T>(params: {
  prompt: string;
  systemInstruction: string;
  responseSchema: Schema;
  validator: (parsed: unknown) => T;
}): Promise<T> {
  const ai = getAiClient();
  const firstResp = await withRetry(() =>
    ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: params.prompt,
      config: {
        systemInstruction: params.systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: params.responseSchema,
      },
    })
  );

  const firstText = firstResp.text ?? '';
  try {
    return parseAndValidateJson(firstText, params.validator);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    // Single corrective retry with exact failure details
    const correctiveResp = await withRetry(() =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Your previous output failed strict JSON/schema validation.\nError: ${reason}\n\nPrevious output snippet:\n${firstText.slice(0, 1200)}\n\nOriginal request:\n${params.prompt}\n\nReturn ONLY valid RFC 8259 JSON matching the required schema. Every property key MUST be double-quoted strings. Do NOT include markdown fences or prose.`,
        config: {
          systemInstruction: params.systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: params.responseSchema,
        },
      })
    );

    const retryText = correctiveResp.text ?? '';
    try {
      return parseAndValidateJson(retryText, params.validator);
    } catch (retryErr) {
      const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
      if (retryErr instanceof JsonValidationError) {
        throw new Error(`Gemini returned invalid structured JSON after retry: ${retryMsg}`);
      }
      throw new Error(`Failed to validate Gemini response: ${retryMsg}`);
    }
  }
}

export interface TrendingTopicResult {
  summary: string;
  topics: Array<{
    title: string;
    trendSignal: string;
    targetAudience: string;
    recommendedAngle: string;
    whyWorthCreating: string;
    searchIntent: string;
    competitionNotes: string;
    estimatedInterest: 'High' | 'Rising' | 'Evergreen';
    keywords: string[];
  }>;
  sources: Array<{ title: string; uri: string }>;
}

export async function researchTrendingTopics(
  niche: string,
  region = 'US',
  goal = 'high-retention educational growth'
): Promise<TrendingTopicResult> {
  const ai = getAiClient();

  // Step 1: Grounded Google Search research
  const searchResp = await withRetry(() =>
    ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Research current trending topics, emerging news, recurring viewer questions, and content gaps on YouTube for the "${niche}" niche (Region: ${region}, Goal: ${goal}). Identify 6 concrete, timely topics. For each topic explain:
1. Why audiences are searching for it right now (search intent & trend signal)
2. Who the target audience is
3. Competition context (qualitative only, e.g. crowded vs underserved — do NOT invent fake search volume numbers, CTR percentages, or fabricated statistics).`,
      config: {
        tools: [{ googleSearch: {} }],
      },
    })
  );

  const groundingText = searchResp.text ?? '';
  const rawChunks = searchResp.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const sources: Array<{ title: string; uri: string }> = [];
  const seenUris = new Set<string>();
  for (const chunk of rawChunks) {
    const web = chunk.web;
    if (web?.uri && !seenUris.has(web.uri)) {
      seenUris.add(web.uri);
      sources.push({
        title: web.title || web.uri,
        uri: web.uri,
      });
    }
  }

  // Step 2: Structure into deterministic validated JSON schema
  const structured = await generateJsonWithRecovery({
    prompt: `Convert this niche research for "${niche}" into a structured JSON report.
Do NOT invent fake view counts, subscriber numbers, or fabricated statistics. Keep competitionNotes qualitative and honest based only on the research text below.

Research findings:
${groundingText}`,
    systemInstruction:
      'You are a disciplined YouTube editorial strategist. Always return strict RFC 8259 JSON with double-quoted keys and no fabricated numerical trend claims.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING },
        topics: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              trendSignal: { type: Type.STRING },
              targetAudience: { type: Type.STRING },
              recommendedAngle: { type: Type.STRING },
              whyWorthCreating: { type: Type.STRING },
              searchIntent: { type: Type.STRING },
              competitionNotes: { type: Type.STRING },
              estimatedInterest: { type: Type.STRING },
              keywords: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: [
              'title',
              'trendSignal',
              'targetAudience',
              'recommendedAngle',
              'whyWorthCreating',
              'searchIntent',
              'competitionNotes',
              'estimatedInterest',
              'keywords',
            ],
          },
        },
      },
      required: ['summary', 'topics'],
    },
    validator: validateTrendingTopicsPayload,
  });

  return {
    summary: structured.summary || groundingText.slice(0, 400),
    topics: structured.topics,
    sources,
  };
}

export interface VideoIdea {
  title: string;
  hook: string;
  angle: string;
  format: string;
  rationale: string;
  targetKeywords: string[];
  estimatedRuntimeSec: number;
}

export async function generateVideoIdeas(
  niche: string,
  topicContext: string,
  count = 4
): Promise<VideoIdea[]> {
  return generateJsonWithRecovery({
    prompt: `Generate ${count} high-retention YouTube video concepts for the "${niche}" niche based on this topic context: "${topicContext}".
Each concept must have:
- title: truthful, high-curiosity title without misleading clickbait
- hook: first 5-second opening hook
- angle: distinct perspective
- format: one of educational, tutorial, storytelling, documentary, entertainment
- rationale: concise explanation of why this video is worth creating for viewers right now (no fabricated stats)
- targetKeywords: 3-6 search keywords
- estimatedRuntimeSec: natural estimated runtime in seconds appropriate to the topic depth (e.g. 60 for concise explainers, 300-1800+ for deep dives).`,
    systemInstruction:
      'You are a senior YouTube producer. Output strictly valid RFC 8259 JSON matching the array schema with quoted keys.',
    responseSchema: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          hook: { type: Type.STRING },
          angle: { type: Type.STRING },
          format: { type: Type.STRING },
          rationale: { type: Type.STRING },
          targetKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
          estimatedRuntimeSec: { type: Type.INTEGER },
        },
        required: [
          'title',
          'hook',
          'angle',
          'format',
          'rationale',
          'targetKeywords',
          'estimatedRuntimeSec',
        ],
      },
    },
    validator: validateVideoIdeasPayload,
  });
}

export interface ScriptScene extends SceneVisualSpec {
  sceneId: string;
  narration: string;
  cameraMotion: 'zoom_in' | 'zoom_out' | 'pan_left' | 'pan_right';
  narrativePurpose?: string;
  shotType?: 'wide' | 'medium' | 'close_up' | 'detail' | 'aerial' | 'isometric' | 'diagram';
  transitionType?: 'crossfade' | 'dip_black' | 'wipe_left' | 'slide_up' | 'cut';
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
  overlayEffect?: 'none' | 'vignette' | 'grid' | 'film_grain' | 'light_leak';
  assetSource?: string;
  assetProvider?: string;
  licenseAttribution?: string;
  audioPath?: string;
  imagePath?: string;
  durationSec?: number;
  voiceStatus?: 'pending' | 'ready' | 'failed';
  voiceError?: string;
  voiceNarrationHash?: string;
  isCustomImage?: boolean;
}

const FORMAT_GUIDANCE: Record<string, string> = {
  educational:
    'Educational explainer: open with a sharp curiosity hook, break concepts down step-by-step with clear mental models and transitions, end with actionable takeaway.',
  tutorial:
    'Hands-on tutorial: open with the concrete outcome viewers will achieve, walk through sequential steps with prerequisites and gotchas, wrap with next-step verification.',
  storytelling:
    'Narrative storytelling: open in media res with stakes/tension, build narrative progression across rising milestones, deliver a memorable resolution.',
  documentary:
    'Mini-documentary: authoritative investigative pacing, historical or technical context, evidence-led middle acts, reflective conclusion.',
  entertainment:
    'High-energy entertainment: rapid pattern-interrupt hook, engaging contrasts and surprising payoffs across scenes, punchy outro.',
};

export function computeDynamicScriptPlan(targetDurationSec: number, format = 'educational'): {
  mode: 'script_driven' | 'targeted';
  estimatedScenes: number;
  wordsPerSceneHint: string;
  batches: number;
} {
  if (!Number.isFinite(targetDurationSec) || targetDurationSec <= 0) {
    const defaultScenes = format === 'documentary' ? 8 : 6;
    return {
      mode: 'script_driven',
      estimatedScenes: defaultScenes,
      wordsPerSceneHint: 'natural depth-appropriate spoken pacing (typically 35-95 words per scene)',
      batches: 1,
    };
  }
  const secPerScene = format === 'documentary' || format === 'storytelling' ? 35 : 24;
  const estimatedScenes = Math.max(2, Math.round(targetDurationSec / secPerScene));
  const totalWords = Math.max(40, Math.round(targetDurationSec * 2.45));
  const wordsPerScene = Math.max(18, Math.round(totalWords / estimatedScenes));
  const batches = Math.max(1, Math.ceil(estimatedScenes / 12));
  return {
    mode: 'targeted',
    estimatedScenes,
    wordsPerSceneHint: `roughly ${wordsPerScene} words per scene on average (~${totalWords} total spoken words for ~${targetDurationSec}s)`,
    batches,
  };
}

export async function generateVideoScript(params: {
  title: string;
  niche: string;
  topic: string;
  angle: string;
  format?: string;
  targetDurationSec: number;
  tone: string;
  visualStyle?: string;
}): Promise<ScriptScene[]> {
  const formatKey = (params.format || 'educational').toLowerCase();
  const formatGuide = FORMAT_GUIDANCE[formatKey] || FORMAT_GUIDANCE.educational;
  const visualStyle = params.visualStyle || 'cinematic_documentary';
  const plan = computeDynamicScriptPlan(params.targetDurationSec, formatKey);

  const sceneResponseSchema: Schema = {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        sceneIndex: { type: Type.INTEGER },
        sectionLabel: { type: Type.STRING },
        narrativePurpose: { type: Type.STRING },
        narration: { type: Type.STRING },
        onScreenText: { type: Type.STRING },
        visualConcept: { type: Type.STRING },
        graphicType: { type: Type.STRING },
        shotType: { type: Type.STRING },
        transitionType: { type: Type.STRING },
        composition: { type: Type.STRING },
        lighting: { type: Type.STRING },
        colorPalette: { type: Type.STRING },
        environment: { type: Type.STRING },
        subjectDescription: { type: Type.STRING },
        lowerThirdText: { type: Type.STRING },
        lowerThirdSubtext: { type: Type.STRING },
        statHighlight: { type: Type.STRING },
        bulletPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
        cameraMotion: { type: Type.STRING },
        accentColor: { type: Type.STRING },
        svgArtwork: { type: Type.STRING },
      },
      required: [
        'sceneIndex',
        'sectionLabel',
        'narration',
        'onScreenText',
        'visualConcept',
        'graphicType',
        'shotType',
        'transitionType',
        'statHighlight',
        'bulletPoints',
        'cameraMotion',
        'accentColor',
      ],
    },
  };

  const generateBatch = async (batchIndex: number, batchTotal: number, batchScenes: number, priorSummary: string) => {
    const durationInstruction =
      plan.mode === 'script_driven'
        ? 'Do NOT force a fixed short runtime — let the depth of the topic naturally dictate scene length and pacing.'
        : `Target Duration for full video: ~${params.targetDurationSec} seconds (${plan.wordsPerSceneHint}).`;

    return generateJsonWithRecovery({
      prompt: `Write ${batchTotal > 1 ? `chapter batch ${batchIndex + 1} of ${batchTotal} (${batchScenes} scenes in this batch)` : `a complete ${batchScenes}-scene`} YouTube production script.
Title: ${params.title}
Niche: ${params.niche}
Topic: ${params.topic}
Angle: ${params.angle}
Format: ${formatKey} — ${formatGuide}
Visual Style Direction: ${visualStyle.replace(/_/g, ' ')}
${durationInstruction}
Tone: ${params.tone}
${priorSummary ? `Continuity from previous scenes: ${priorSummary}` : ''}

Every scene MUST include cohesive visual direction and ALL required fields:
- sceneIndex (0 to ${batchScenes - 1})
- sectionLabel (chapter/beat label)
- narrativePurpose (why this scene exists in the story arc)
- narration (natural spoken voiceover text only — NO stage directions, NO brackets)
- onScreenText (concise 3-7 word visual headline)
- visualConcept (specific cinematic description of what the frame shows)
- graphicType (one of: hero_stat, comparison, timeline, concept_diagram, quote_callout, scene_illustration)
- shotType (one of: wide, medium, close_up, detail, aerial, isometric, diagram)
- transitionType (one of: crossfade, dip_black, wipe_left, slide_up, cut)
- composition (e.g. "Rule of thirds left subject with architectural grid depth")
- lighting (e.g. "Warm amber key light with deep slate rim fill")
- colorPalette (e.g. "Obsidian #090D16, Amber #F59E0B, Slate #94A3B8")
- environment (setting/backdrop description)
- subjectDescription (primary focal subject for visual assets)
- lowerThirdText (optional concise key figure/location/term callout, <= 40 chars)
- lowerThirdSubtext (optional context line under lowerThirdText)
- statHighlight (short crisp label like "3x Faster" or "Key Shift")
- bulletPoints (array of 2-3 short phrases under 6 words each)
- cameraMotion (one of: zoom_in, zoom_out, pan_left, pan_right)
- accentColor (consistent palette hex matching the ${visualStyle} style)
- svgArtwork (optional clean geometric SVG elements inside a 660x580 coordinate box using rect, circle, path, line, polygon, text with NO <svg> wrapper tag, NO <script>, NO external URLs).`,
      systemInstruction:
        'You are a Principal YouTube Scriptwriter & Visual Director. Return ONLY a strict RFC 8259 JSON array of scene objects with double-quoted keys and complete visual continuity metadata.',
      responseSchema: sceneResponseSchema,
      validator: (p) => validateScriptScenesPayload(p, { minScenes: batchScenes <= 2 ? 1 : 2 }),
    });
  };

  const allScenes: ScriptScene[] = [];
  let remaining = plan.estimatedScenes;
  let runningSummary = '';

  for (let b = 0; b < plan.batches; b++) {
    const batchCount = b === plan.batches - 1 ? remaining : Math.min(12, remaining);
    remaining -= batchCount;
    const batchResult = await generateBatch(b, plan.batches, batchCount, runningSummary);
    for (const s of batchResult) {
      allScenes.push({
        ...s,
        sceneId: generateStableSceneId(),
        sceneIndex: allScenes.length,
        aspectRatio: '16:9',
        assetSource: 'procedural_vector',
        assetProvider: 'procedural_vector',
        voiceStatus: 'pending' as const,
      });
    }
    runningSummary = batchResult
      .slice(-2)
      .map((s) => `${s.sectionLabel}: ${s.onScreenText}`)
      .join(' | ');
  }

  return allScenes;
}

export async function generateThumbnailConcepts(params: {
  title: string;
  niche: string;
  topic: string;
  visualStyle?: string;
}): Promise<ThumbnailSpec[]> {
  return generateJsonWithRecovery({
    prompt: `Design 3 distinct high-CTR, truthful YouTube thumbnail concepts (1280x720) for:
Title: ${params.title}
Niche: ${params.niche}
Topic: ${params.topic}
Visual Style: ${(params.visualStyle || 'cinematic_documentary').replace(/_/g, ' ')}

Each thumbnail MUST have strong subject hierarchy, style-matched palette, and have:
- id ("thumb_1", "thumb_2", "thumb_3")
- headline (2-4 bold high-contrast words, e.g. "THE HIDDEN SHIFT")
- sublabel (concise 3-5 word supporting phrase)
- badgeText (1-2 word kicker like "DEEP DIVE" or "EXPLAINED")
- primaryColor (vibrant hex matching channel/style palette)
- backgroundColor (deep contrast dark hex)
- compositionStyle (one of: bold_split, stat_spotlight, editorial_frame)
- focalSvg (detailed geometric SVG elements fitting inside a 456x480 box representing the topic visually, NO <svg> wrapper, NO external URLs).`,
    systemInstruction:
      'You are a YouTube thumbnail art director. Return ONLY strict RFC 8259 JSON matching the array schema with quoted keys.',
    responseSchema: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          headline: { type: Type.STRING },
          sublabel: { type: Type.STRING },
          badgeText: { type: Type.STRING },
          primaryColor: { type: Type.STRING },
          backgroundColor: { type: Type.STRING },
          compositionStyle: { type: Type.STRING },
          focalSvg: { type: Type.STRING },
        },
        required: [
          'id',
          'headline',
          'sublabel',
          'badgeText',
          'primaryColor',
          'backgroundColor',
          'compositionStyle',
        ],
      },
    },
    validator: validateThumbnailSpecsPayload,
  });
}

export interface SeoMetadata {
  title: string;
  description: string;
  tags: string[];
  hashtags: string[];
  categoryId: string;
  defaultLanguage: string;
}

export async function generateSeoMetadata(params: {
  title: string;
  niche: string;
  topic: string;
  chapters: Array<{ timestamp: string; label: string }>;
  scriptSummary: string;
}): Promise<SeoMetadata> {
  const chapterBlock = params.chapters.map((c) => `${c.timestamp} ${c.label}`).join('\n');

  return generateJsonWithRecovery({
    prompt: `Generate YouTube SEO metadata compliant with YouTube policies (no keyword stuffing, accurate description).
Working Title: ${params.title}
Niche: ${params.niche}
Topic: ${params.topic}
Script Summary: ${params.scriptSummary}
Required Chapters (include verbatim in description):
${chapterBlock}

Constraints:
- title: max 95 characters, high CTR yet truthful
- description: engaging intro paragraph + key takeaways + exact chapters block + 3 relevant hashtags at the bottom
- tags: 10-14 relevant search tags whose combined character length stays strictly under 450 characters
- hashtags: 3 clean hashtags starting with #
- categoryId: valid YouTube numeric category ID (e.g. "28" Science & Technology, "27" Education, "22" People & Blogs, "24" Entertainment, "25" News & Politics)
- defaultLanguage: "en"`,
    systemInstruction:
      'You are a YouTube SEO specialist. Return ONLY strict RFC 8259 JSON matching the schema with quoted keys.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        description: { type: Type.STRING },
        tags: { type: Type.ARRAY, items: { type: Type.STRING } },
        hashtags: { type: Type.ARRAY, items: { type: Type.STRING } },
        categoryId: { type: Type.STRING },
        defaultLanguage: { type: Type.STRING },
      },
      required: ['title', 'description', 'tags', 'hashtags', 'categoryId', 'defaultLanguage'],
    },
    validator: validateSeoMetadataPayload,
  });
}

export async function generateSpeechWav(
  text: string,
  voiceName = 'Charon',
  style = 'Clear, engaging YouTube documentary narrator'
): Promise<Buffer> {
  const cleanText = String(text ?? '').trim();
  if (!cleanText) {
    throw new Error('Cannot synthesize voiceover for empty scene narration.');
  }

  const ttsAi = getTtsClient();
  const allowedVoices = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'];
  const selectedVoice = allowedVoices.includes(voiceName) ? voiceName : 'Charon';

  const response = await withRetry(() =>
    ttsAi.models.generateContent({
      model: 'gemini-3.8-flash-lite-tts',
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: cleanText,
              speechMetadata: {
                style,
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: selectedVoice },
          },
        },
      },
    })
  );

  const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!base64Audio) {
    throw new Error('Gemini TTS provider did not return audio data.');
  }

  const wavBuffer = Buffer.from(base64Audio, 'base64');
  if (wavBuffer.byteLength < 1000 || wavBuffer.subarray(0, 4).toString('ascii') !== 'RIFF') {
    throw new Error('Gemini TTS returned invalid or truncated audio data (expected RIFF WAV).');
  }
  return wavBuffer;
}
