import assert from 'node:assert/strict';
import test from 'node:test';
import {
  JsonValidationError,
  parseAndValidateJson,
  repairMalformedJson,
  validateScriptScenesPayload,
  validateSeoMetadataPayload,
  validateThumbnailSpecsPayload,
  validateTrendingTopicsPayload,
  validateVideoIdeasPayload,
} from '../server/jsonParser.ts';

test('fixes "Invalid JSON: key must be a string" (unquoted keys) and trailing commas', () => {
  const malformed = `[
    {
      sceneIndex: 0,
      sectionLabel: "Hook",
      narration: "Here is why modern TypeScript tooling compiles ten times faster today.",
      onScreenText: "10x Faster Builds",
      visualConcept: "Speedometer graphic rising smoothly",
      graphicType: "hero_stat",
      statHighlight: "10x Speed",
      bulletPoints: ["Zero config", "Native speed",],
      cameraMotion: "zoom_in",
      accentColor: "#EF4444",
    },
    {
      sceneIndex: 1,
      sectionLabel: "Mechanism",
      narration: "Instead of parsing files sequentially, workers parallelize AST checks.",
      onScreenText: "Parallel AST Checks",
      visualConcept: "Multi-core pipeline diagram",
      graphicType: "concept_diagram",
      statHighlight: "8 Cores",
      bulletPoints: ["Worker pool", "Shared memory"],
      cameraMotion: "pan_left",
      accentColor: "#3B82F6",
    },
    {
      sceneIndex: 2,
      sectionLabel: "Takeaway",
      narration: "Upgrade your build script today and reclaim minutes on every deploy.",
      onScreenText: "Upgrade Today",
      visualConcept: "Checklist completion graphic",
      graphicType: "timeline",
      statHighlight: "Ready",
      bulletPoints: ["Run benchmark", "Ship faster"],
      cameraMotion: "zoom_out",
      accentColor: "#10B981",
    },
  ]`;

  const scenes = parseAndValidateJson(malformed, validateScriptScenesPayload);
  assert.equal(scenes.length, 3);
  assert.equal(scenes[0].sectionLabel, 'Hook');
  assert.equal(scenes[1].cameraMotion, 'pan_left');
  assert.equal(scenes[2].accentColor, '#10B981');
});

test('extracts JSON wrapped in Markdown fences and conversational prose', () => {
  const wrapped = `Sure! Here is the structured SEO metadata you requested:

\`\`\`json
{
  "title": "How Parallel Compilers Work Under the Hood",
  "description": "Learn how modern compilers speed up TypeScript builds with parallel AST pipelines.\\n\\n00:00 Hook\\n00:15 Mechanism",
  "tags": ["typescript", "compilers", "software engineering"],
  "hashtags": ["TypeScript", "#DevTools"],
  "categoryId": "28",
  "defaultLanguage": "en"
}
\`\`\`

Let me know if you want any adjustments!`;

  const seo = parseAndValidateJson(wrapped, validateSeoMetadataPayload);
  assert.equal(seo.title, 'How Parallel Compilers Work Under the Hood');
  assert.deepEqual(seo.hashtags, ['#TypeScript', '#DevTools']);
  assert.equal(seo.categoryId, '28');
});

test('repairs single-quoted keys/values and preserves colons inside strings', () => {
  const mixed = `{
    'summary': 'Note: HTTP 200 status means success: verified.',
    topics: [
      {
        title: 'Why Local-First Apps Are Growing',
        trendSignal: 'Developers want offline sync: zero latency',
        targetAudience: 'Web engineers',
        recommendedAngle: 'Architecture breakdown',
        whyWorthCreating: 'High practitioner interest without hype',
        searchIntent: 'Tutorial',
        competitionNotes: 'Moderate competition',
        estimatedInterest: 'Rising',
        keywords: ['local-first', 'sqlite']
      }
    ]
  }`;

  const report = parseAndValidateJson(mixed, validateTrendingTopicsPayload);
  assert.equal(report.topics.length, 1);
  assert.match(report.summary, /HTTP 200 status/);
  assert.equal(report.topics[0].searchIntent, 'Tutorial');
});

test('rejects incomplete scripts and missing required fields instead of accepting silently', () => {
  const tooShort = JSON.stringify([
    {
      sceneIndex: 0,
      sectionLabel: 'Hook',
      narration: 'Valid narration text here for scene one.',
      onScreenText: 'Headline One',
      visualConcept: 'Diagram',
    },
  ]);

  assert.throws(
    () => parseAndValidateJson(tooShort, validateScriptScenesPayload),
    JsonValidationError
  );

  const emptyNarration = JSON.stringify([
    { sceneIndex: 0, sectionLabel: 'A', narration: '', onScreenText: 'X', visualConcept: 'Y' },
    { sceneIndex: 1, sectionLabel: 'B', narration: 'Valid narration two.', onScreenText: 'X', visualConcept: 'Y' },
    { sceneIndex: 2, sectionLabel: 'C', narration: 'Valid narration three.', onScreenText: 'X', visualConcept: 'Y' },
  ]);

  assert.throws(
    () => parseAndValidateJson(emptyNarration, validateScriptScenesPayload),
    JsonValidationError
  );
});

test('validates video ideas and thumbnail specs payloads cleanly', () => {
  const ideas = parseAndValidateJson(
    JSON.stringify([
      {
        title: 'SQLite in Production',
        hook: 'Can one single-file database serve millions of requests?',
        angle: 'WAL mode and benchmarks',
        format: 'documentary',
        rationale: 'Engineers increasingly question over-complex cloud stacks.',
        targetKeywords: ['sqlite', 'database'],
        estimatedRuntimeSec: 75,
      },
    ]),
    validateVideoIdeasPayload
  );
  assert.equal(ideas[0].format, 'documentary');

  const thumbs = parseAndValidateJson(
    JSON.stringify([
      {
        id: 'thumb_1',
        headline: 'ONE FILE DB',
        sublabel: 'SQLite WAL Benchmarks',
        badgeText: 'EXPLAINED',
        primaryColor: '#EF4444',
        backgroundColor: '#090D16',
        compositionStyle: 'bold_split',
      },
    ]),
    validateThumbnailSpecsPayload
  );
  assert.equal(thumbs[0].headline, 'ONE FILE DB');
});

test('repairMalformedJson handles comments and raw newlines inside strings', () => {
  const raw = `{
    // comment
    title: "Line one
line two",
    description: "Long enough description for validation purposes and SEO checks."
  }`;
  const repaired = repairMalformedJson(raw);
  const parsed = JSON.parse(repaired) as { title: string; description: string };
  assert.equal(parsed.title, 'Line one\nline two');
});
