import { Resvg } from '@resvg/resvg-js';
import fs from 'node:fs';
import { resolveVisualStylePreset, type VisualStyleId } from './timeline.ts';

export interface SceneVisualSpec {
  sceneIndex: number;
  sectionLabel: string;
  onScreenText: string;
  visualConcept: string;
  graphicType:
    | 'hero_stat'
    | 'comparison'
    | 'timeline'
    | 'concept_diagram'
    | 'quote_callout'
    | 'scene_illustration';
  statHighlight?: string;
  bulletPoints?: string[];
  accentColor?: string;
  svgArtwork?: string;
  shotType?: string;
  lighting?: string;
  environment?: string;
  colorPalette?: string;
  composition?: string;
  overlayEffect?: 'none' | 'vignette' | 'grid' | 'film_grain' | 'light_leak';
  visualStyle?: VisualStyleId | string;
}

export interface ThumbnailSpec {
  id: string;
  headline: string;
  sublabel: string;
  badgeText: string;
  primaryColor: string;
  backgroundColor: string;
  compositionStyle: 'bold_split' | 'stat_spotlight' | 'editorial_frame';
  focalSvg?: string;
  visualStyle?: string;
  channelTitle?: string;
}

function escapeXml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeSvgFragment(fragment: string | undefined): string {
  if (!fragment) return '';
  return fragment
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?>[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/on\w+\s*=\s*["'][^"']*["']/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/<\/?svg[^>]*>/gi, '')
    .trim();
}

function wrapLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxCharsPerLine) {
      current += ' ' + word;
    } else {
      lines.push(current);
      current = word;
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

function extractPaletteHexes(
  colorPalette: string | undefined,
  fallbackAccent: string,
  fallbackSecondary: string
): { accent: string; secondary: string } {
  if (!colorPalette) {
    return { accent: fallbackAccent, secondary: fallbackSecondary };
  }
  const matches = colorPalette.match(/#[0-9a-fA-F]{6}/g) || [];
  return {
    accent: matches[0] || fallbackAccent,
    secondary: matches[1] || fallbackSecondary,
  };
}

function getLightingGlowSpec(lighting: string | undefined, defaultAccent: string): {
  cx: string;
  cy: string;
  r: string;
  opacity: string;
  glowColor: string;
} {
  const lower = (lighting || '').toLowerCase();
  if (/warm|golden|amber|sunset|tungsten/.test(lower)) {
    return { cx: '26%', cy: '28%', r: '62%', opacity: '0.26', glowColor: '#F59E0B' };
  }
  if (/cool|neon|cyan|blue|electric|cyber/.test(lower)) {
    return { cx: '80%', cy: '32%', r: '58%', opacity: '0.25', glowColor: '#06B6D4' };
  }
  if (/moody|dark|noir|low[- ]key|shadow/.test(lower)) {
    return { cx: '68%', cy: '44%', r: '42%', opacity: '0.14', glowColor: defaultAccent };
  }
  if (/rim|backlight|silhouette|dramatic/.test(lower)) {
    return { cx: '52%', cy: '50%', r: '64%', opacity: '0.28', glowColor: defaultAccent };
  }
  if (/soft|diffused|daylight|high[- ]key/.test(lower)) {
    return { cx: '50%', cy: '22%', r: '70%', opacity: '0.22', glowColor: '#F8FAFC' };
  }
  return { cx: '76%', cy: '38%', r: '55%', opacity: '0.20', glowColor: defaultAccent };
}

function buildEnvironmentLayer(environment: string | undefined, accent: string, secondary: string): string {
  const env = (environment || '').toLowerCase().trim();
  if (!env) return '';

  if (/ocean|sea|water|marine|coast|wave/.test(env)) {
    return `
      <g id="env-ocean" opacity="0.22">
        <path d="M0 840 Q 240 780 480 835 T 960 825 T 1440 845 T 1920 820 L 1920 1080 L 0 1080 Z" fill="${secondary}" />
        <path d="M0 905 Q 320 860 640 905 T 1280 895 T 1920 915 L 1920 1080 L 0 1080 Z" fill="${accent}" fill-opacity="0.55" />
      </g>
    `;
  }
  if (/mountain|peak|alpine|ridge|summit|valley/.test(env)) {
    return `
      <g id="env-mountain" opacity="0.22">
        <polygon points="0,1080 280,680 560,910 860,590 1180,870 1520,630 1920,960 1920,1080" fill="${secondary}" />
        <polygon points="420,1080 860,640 1240,940 1620,710 1920,1080" fill="${accent}" fill-opacity="0.45" />
      </g>
    `;
  }
  if (/city|skyline|urban|metropolis|street|building/.test(env)) {
    return `
      <g id="env-city" opacity="0.22">
        <path d="M0 1080 L0 860 L90 860 L90 740 L210 740 L210 830 L310 830 L310 660 L440 660 L440 810 L570 810 L570 610 L710 610 L710 790 L860 790 L860 700 L990 700 L990 850 L1140 850 L1140 630 L1290 630 L1290 800 L1440 800 L1440 680 L1610 680 L1610 820 L1760 820 L1760 730 L1920 730 L1920 1080 Z" fill="${secondary}" />
        <line x1="0" y1="880" x2="1920" y2="880" stroke="${accent}" stroke-opacity="0.45" stroke-width="2" />
      </g>
    `;
  }
  if (/space|cosmos|galaxy|nebula|orbit|star|planet/.test(env)) {
    return `
      <g id="env-space" opacity="0.28">
        <circle cx="1520" cy="240" r="140" fill="${secondary}" fill-opacity="0.25" stroke="${accent}" stroke-opacity="0.4" stroke-width="2" />
        <ellipse cx="1520" cy="240" rx="260" ry="52" transform="rotate(-14 1520 240)" fill="none" stroke="${accent}" stroke-opacity="0.55" stroke-width="2" />
        <circle cx="320" cy="180" r="3" fill="#FFFFFF" />
        <circle cx="740" cy="120" r="2.5" fill="${accent}" />
        <circle cx="1180" cy="190" r="3.5" fill="#FFFFFF" />
        <circle cx="1710" cy="410" r="2.5" fill="${secondary}" />
      </g>
    `;
  }
  if (/circuit|data|server|cyber|network|chip|code/.test(env)) {
    return `
      <g id="env-circuit" opacity="0.24" stroke="${secondary}" stroke-width="2" fill="none">
        <path d="M80 910 L360 910 L420 850 L760 850" />
        <path d="M1240 180 L1480 180 L1540 240 L1840 240" />
        <circle cx="760" cy="850" r="7" fill="${accent}" />
        <circle cx="1240" cy="180" r="7" fill="${accent}" />
        <rect x="400" y="838" width="24" height="24" rx="4" fill="${secondary}" fill-opacity="0.3" />
      </g>
    `;
  }
  if (/lab|studio|workshop|office|desk|interior/.test(env)) {
    return `
      <g id="env-studio" opacity="0.20">
        <line x1="120" y1="880" x2="1800" y2="880" stroke="${accent}" stroke-width="3" />
        <rect x="160" y="760" width="220" height="120" rx="10" fill="${secondary}" fill-opacity="0.35" />
        <rect x="1540" y="740" width="220" height="140" rx="10" fill="${accent}" fill-opacity="0.25" />
      </g>
    `;
  }
  if (/forest|tree|nature|jungle|woods/.test(env)) {
    return `
      <g id="env-forest" opacity="0.22">
        <polygon points="120,1080 190,780 260,1080" fill="${secondary}" />
        <polygon points="230,1080 315,720 400,1080" fill="${accent}" fill-opacity="0.6" />
        <polygon points="1540,1080 1630,740 1720,1080" fill="${secondary}" />
        <polygon points="1680,1080 1775,790 1870,1080" fill="${accent}" fill-opacity="0.6" />
      </g>
    `;
  }
  return `
    <g id="env-ambient" opacity="0.16">
      <path d="M0 910 Q 480 845 960 895 T 1920 870 L 1920 1080 L 0 1080 Z" fill="${secondary}" />
    </g>
  `;
}

function buildShotTypeFraming(
  shotType: string | undefined,
  accent: string,
  secondary: string,
  composition: string | undefined
): string {
  const shot = (shotType || 'medium').toLowerCase();
  const comp = (composition || '').toLowerCase();
  const parts: string[] = [];

  if (/wide|establishing/.test(shot)) {
    parts.push(`
      <g id="shot-wide" opacity="0.24" stroke="${accent}" fill="none" stroke-width="2">
        <path d="M72 190 L72 150 L132 150 M1848 190 L1848 150 L1788 150 M72 890 L72 930 L132 930 M1848 890 L1848 930 L1788 930" />
      </g>
    `);
  } else if (/close|macro|detail/.test(shot)) {
    parts.push(`
      <g id="shot-closeup" opacity="0.26" stroke="${accent}" fill="none" stroke-width="2">
        <circle cx="1480" cy="500" r="240" stroke-dasharray="14 10" />
        <circle cx="1480" cy="500" r="165" stroke="${secondary}" />
      </g>
    `);
  } else if (/aerial|drone|top/.test(shot)) {
    parts.push(`
      <g id="shot-aerial" opacity="0.24" stroke="${secondary}" fill="none" stroke-width="1.5">
        <circle cx="1480" cy="500" r="260" />
        <line x1="1480" y1="210" x2="1480" y2="790" />
        <line x1="1190" y1="500" x2="1770" y2="500" />
      </g>
    `);
  } else if (/isometric|diagram/.test(shot)) {
    parts.push(`
      <g id="shot-isometric" opacity="0.22" stroke="${secondary}" fill="none" stroke-width="2">
        <polygon points="1480,170 1830,340 1480,510 1130,340" />
      </g>
    `);
  }

  if (/thirds/.test(comp)) {
    parts.push(`
      <g id="comp-thirds" opacity="0.12" stroke="#FFFFFF" stroke-width="1" stroke-dasharray="8 8">
        <line x1="640" y1="60" x2="640" y2="1020" />
        <line x1="1280" y1="60" x2="1280" y2="1020" />
        <line x1="60" y1="360" x2="1860" y2="360" />
        <line x1="60" y1="720" x2="1860" y2="720" />
      </g>
    `);
  } else if (/center|symmetr/.test(comp)) {
    parts.push(`
      <g id="comp-center" opacity="0.14" stroke="${accent}" stroke-width="1.5" stroke-dasharray="6 10">
        <line x1="960" y1="80" x2="960" y2="1000" />
        <circle cx="960" cy="540" r="210" fill="none" />
      </g>
    `);
  } else if (/diagonal|dynamic/.test(comp)) {
    parts.push(`
      <g id="comp-diagonal" opacity="0.15" stroke="${secondary}" stroke-width="2">
        <line x1="120" y1="980" x2="1800" y2="100" />
      </g>
    `);
  }

  return parts.join('\n');
}

function buildOverlayEffectLayer(
  overlayEffect: SceneVisualSpec['overlayEffect'],
  accent: string,
  secondary: string
): string {
  if (!overlayEffect || overlayEffect === 'none') return '';

  if (overlayEffect === 'vignette') {
    return `
      <g id="overlay-vignette">
        <radialGradient id="sceneVignetteGrad" cx="50%" cy="50%" r="72%">
          <stop offset="58%" stop-color="#000000" stop-opacity="0" />
          <stop offset="100%" stop-color="#000000" stop-opacity="0.62" />
        </radialGradient>
        <rect width="1920" height="1080" fill="url(#sceneVignetteGrad)" />
      </g>
    `;
  }
  if (overlayEffect === 'grid') {
    return `
      <g id="overlay-grid" opacity="0.18">
        <pattern id="overlayTechGrid" width="80" height="80" patternUnits="userSpaceOnUse">
          <path d="M 80 0 L 0 0 0 80" fill="none" stroke="${secondary}" stroke-width="1" />
        </pattern>
        <rect width="1920" height="1080" fill="url(#overlayTechGrid)" />
      </g>
    `;
  }
  if (overlayEffect === 'film_grain') {
    return `
      <g id="overlay-film-grain" opacity="0.18">
        <pattern id="grainSpecks" width="48" height="48" patternUnits="userSpaceOnUse">
          <circle cx="8" cy="10" r="1.2" fill="#FFFFFF" />
          <circle cx="29" cy="21" r="1" fill="#E2E8F0" />
          <circle cx="17" cy="39" r="1.1" fill="#94A3B8" />
          <circle cx="41" cy="8" r="0.9" fill="#FFFFFF" />
        </pattern>
        <rect width="1920" height="1080" fill="url(#grainSpecks)" />
      </g>
    `;
  }
  if (overlayEffect === 'light_leak') {
    return `
      <g id="overlay-light-leak">
        <radialGradient id="leakTopRight" cx="92%" cy="10%" r="48%">
          <stop offset="0%" stop-color="${accent}" stop-opacity="0.34" />
          <stop offset="55%" stop-color="${secondary}" stop-opacity="0.12" />
          <stop offset="100%" stop-color="#000000" stop-opacity="0" />
        </radialGradient>
        <rect width="1920" height="1080" fill="url(#leakTopRight)" />
      </g>
    `;
  }
  return '';
}

function buildStyleMotifLayer(
  styleId: VisualStyleId,
  accent: string,
  secondary: string,
  letterbox = false
): string {
  const letterboxBars = letterbox
    ? `
      <rect x="0" y="0" width="1920" height="54" fill="#000000" />
      <rect x="0" y="1026" width="1920" height="54" fill="#000000" />
    `
    : '';

  switch (styleId) {
    case 'anime_inspired':
      return `
        <polygon points="1100,0 1920,0 1920,620 1320,260" fill="${accent}" fill-opacity="0.08" />
        <polygon points="0,780 900,1080 0,1080" fill="${secondary}" fill-opacity="0.09" />
        <line x1="1260" y1="60" x2="1880" y2="240" stroke="${secondary}" stroke-opacity="0.22" stroke-width="2" />
        <line x1="1320" y1="100" x2="1900" y2="270" stroke="${accent}" stroke-opacity="0.18" stroke-width="1.5" />
        ${letterboxBars}
      `;
    case 'historical_illustration':
      return `
        <rect x="44" y="44" width="1832" height="992" fill="none" stroke="${accent}" stroke-opacity="0.26" stroke-width="2" />
        <rect x="56" y="56" width="1808" height="968" fill="none" stroke="${accent}" stroke-opacity="0.12" stroke-width="1" stroke-dasharray="10 8" />
        <line x1="100" y1="900" x2="1820" y2="900" stroke="${accent}" stroke-opacity="0.22" stroke-width="1.5" />
        ${letterboxBars}
      `;
    case 'minimalist_editorial':
      return `
        <line x1="980" y1="128" x2="980" y2="940" stroke="#FFFFFF" stroke-opacity="0.10" stroke-width="1.5" />
        <rect x="100" y="920" width="140" height="3" fill="${secondary}" />
        ${letterboxBars}
      `;
    case 'educational_motion_graphics':
      return `
        <pattern id="blueprintGrid" width="60" height="60" patternUnits="userSpaceOnUse">
          <path d="M 60 0 L 0 0 0 60" fill="none" stroke="${secondary}" stroke-opacity="0.09" stroke-width="1" />
        </pattern>
        <rect width="1920" height="1080" fill="url(#blueprintGrid)" />
        ${letterboxBars}
      `;
    case 'photorealistic':
      return `
        <rect x="64" y="64" width="1792" height="952" rx="12" fill="none" stroke="#FFFFFF" stroke-opacity="0.07" stroke-width="1.5" />
        <path d="M64 140 L64 64 L140 64 M1780 64 L1856 64 L1856 140 M64 940 L64 1016 L140 1016 M1780 1016 L1856 1016 L1856 940" fill="none" stroke="${accent}" stroke-opacity="0.45" stroke-width="3" />
        ${letterboxBars}
      `;
    case 'cinematic_documentary':
    default:
      return `
        <ellipse cx="1480" cy="480" rx="520" ry="340" fill="${accent}" fill-opacity="0.08" />
        ${letterboxBars || `
          <rect x="0" y="0" width="1920" height="54" fill="#000000" />
          <rect x="0" y="1026" width="1920" height="54" fill="#000000" />
        `}
      `;
  }
}

function buildGraphicTypeArt(
  scene: SceneVisualSpec,
  surface: string,
  accent: string,
  secondary: string,
  text: string,
  muted: string
): string {
  const type = scene.graphicType || 'scene_illustration';
  const bullets = (scene.bulletPoints || []).slice(0, 3);
  const idx = scene.sceneIndex;

  if (type === 'comparison') {
    return `
      <g transform="translate(1140, 210)">
        <rect x="0" y="0" width="680" height="580" rx="20" fill="${surface}" fill-opacity="0.92" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2" />
        <rect x="34" y="42" width="286" height="400" rx="14" fill="#0B1220" stroke="#FFFFFF" stroke-opacity="0.10" stroke-width="1.5" />
        <rect x="360" y="42" width="286" height="400" rx="14" fill="${accent}" fill-opacity="0.12" stroke="${accent}" stroke-opacity="0.65" stroke-width="2" />
        <text x="58" y="92" font-family="JetBrains Mono, monospace" font-size="20" font-weight="700" fill="${muted}">BASELINE</text>
        <text x="384" y="92" font-family="JetBrains Mono, monospace" font-size="20" font-weight="700" fill="${accent}">UPGRADED</text>
        <rect x="58" y="138" width="210" height="22" rx="6" fill="#334155" />
        <rect x="58" y="184" width="160" height="22" rx="6" fill="#334155" />
        <rect x="58" y="230" width="190" height="22" rx="6" fill="#334155" />
        <rect x="384" y="138" width="236" height="22" rx="6" fill="${accent}" />
        <rect x="384" y="184" width="210" height="22" rx="6" fill="${secondary}" />
        <rect x="384" y="230" width="224" height="22" rx="6" fill="${accent}" fill-opacity="0.8" />
        <text x="34" y="518" font-family="JetBrains Mono, monospace" font-size="20" fill="${muted}">
          COMPARISON FRAME · ${(scene.shotType || 'medium').toUpperCase()}
        </text>
      </g>
    `;
  }

  if (type === 'timeline') {
    const nodes = [0, 1, 2, 3];
    return `
      <g transform="translate(1140, 210)">
        <rect x="0" y="0" width="680" height="580" rx="20" fill="${surface}" fill-opacity="0.92" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2" />
        <line x1="90" y1="270" x2="590" y2="270" stroke="${muted}" stroke-opacity="0.35" stroke-width="4" />
        <line x1="90" y1="270" x2="${210 + (idx % 3) * 140}" y2="270" stroke="${accent}" stroke-width="5" />
        ${nodes
          .map((n) => {
            const cx = 110 + n * 150;
            const active = n <= (idx % 4);
            const label = bullets[n] || `Phase 0${n + 1}`;
            return `
              <circle cx="${cx}" cy="270" r="22" fill="${active ? accent : '#1E293B'}" stroke="#FFFFFF" stroke-opacity="0.45" stroke-width="2.5" />
              <text x="${cx}" y="277" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="16" font-weight="700" fill="${text}">0${n + 1}</text>
              <text x="${cx}" y="${n % 2 === 0 ? 210 : 340}" text-anchor="middle" font-family="Noto Sans, sans-serif" font-size="18" font-weight="600" fill="${active ? text : muted}">${escapeXml(label.slice(0, 16))}</text>
            `;
          })
          .join('')}
        <text x="48" y="516" font-family="JetBrains Mono, monospace" font-size="20" fill="${muted}">
          CHRONOLOGY · STEP 0${idx + 1}
        </text>
      </g>
    `;
  }

  if (type === 'hero_stat') {
    const stat = (scene.statHighlight || 'KEY SIGNAL').slice(0, 18);
    return `
      <g transform="translate(1140, 210)">
        <rect x="0" y="0" width="680" height="580" rx="20" fill="${surface}" fill-opacity="0.92" stroke="${accent}" stroke-opacity="0.4" stroke-width="2" />
        <rect x="44" y="50" width="592" height="230" rx="16" fill="${accent}" fill-opacity="0.14" stroke="${accent}" stroke-opacity="0.5" stroke-width="1.5" />
        <text x="340" y="180" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="56" font-weight="800" fill="${text}">
          ${escapeXml(stat)}
        </text>
        <rect x="56" y="328" width="110" height="160" rx="10" fill="#1E293B" />
        <rect x="196" y="294" width="110" height="194" rx="10" fill="${secondary}" fill-opacity="0.6" />
        <rect x="336" y="254" width="110" height="234" rx="10" fill="${accent}" fill-opacity="0.82" />
        <rect x="476" y="214" width="110" height="274" rx="10" fill="${accent}" />
      </g>
    `;
  }

  if (type === 'concept_diagram') {
    return `
      <g transform="translate(1140, 210)">
        <rect x="0" y="0" width="680" height="580" rx="20" fill="${surface}" fill-opacity="0.92" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2" />
        <line x1="340" y1="150" x2="170" y2="380" stroke="${accent}" stroke-opacity="0.65" stroke-width="3" />
        <line x1="340" y1="150" x2="510" y2="380" stroke="${secondary}" stroke-opacity="0.65" stroke-width="3" />
        <line x1="170" y1="380" x2="510" y2="380" stroke="#FFFFFF" stroke-opacity="0.25" stroke-width="2" stroke-dasharray="8 8" />
        <rect x="210" y="88" width="260" height="92" rx="14" fill="${accent}" fill-opacity="0.2" stroke="${accent}" stroke-width="2.5" />
        <text x="340" y="142" text-anchor="middle" font-family="Noto Sans, sans-serif" font-size="22" font-weight="700" fill="${text}">
          ${escapeXml((scene.sectionLabel || 'CORE SYSTEM').slice(0, 18))}
        </text>
        <rect x="58" y="340" width="224" height="84" rx="12" fill="#0F172A" stroke="#FFFFFF" stroke-opacity="0.2" stroke-width="1.5" />
        <text x="170" y="390" text-anchor="middle" font-family="Noto Sans, sans-serif" font-size="19" font-weight="600" fill="${text}">
          ${escapeXml((bullets[0] || 'Input Signal').slice(0, 18))}
        </text>
        <rect x="398" y="340" width="224" height="84" rx="12" fill="#0F172A" stroke="${secondary}" stroke-opacity="0.55" stroke-width="1.5" />
        <text x="510" y="390" text-anchor="middle" font-family="Noto Sans, sans-serif" font-size="19" font-weight="600" fill="${text}">
          ${escapeXml((bullets[1] || 'Outcome').slice(0, 18))}
        </text>
        <text x="48" y="518" font-family="JetBrains Mono, monospace" font-size="20" fill="${muted}">
          SYSTEM ARCHITECTURE · SCENE ${String(idx + 1).padStart(2, '0')}
        </text>
      </g>
    `;
  }

  // Default scene_illustration or quote_callout: atmospheric horizon + layered framing
  return `
    <g transform="translate(1140, 210)">
      <rect x="0" y="0" width="680" height="580" rx="20" fill="${surface}" fill-opacity="0.92" stroke="${accent}" stroke-opacity="0.35" stroke-width="2" />
      <path d="M0 410 Q 170 330 340 390 T 680 350 L 680 580 L 0 580 Z" fill="${accent}" fill-opacity="0.14" />
      <path d="M0 460 Q 210 400 420 445 T 680 420 L 680 580 L 0 580 Z" fill="${secondary}" fill-opacity="0.16" />
      <circle cx="480" cy="175" r="78" fill="${accent}" fill-opacity="0.22" stroke="${accent}" stroke-width="2.5" />
      <rect x="52" y="64" width="280" height="12" rx="6" fill="${accent}" />
      <text x="52" y="132" font-family="Noto Sans, sans-serif" font-size="26" font-weight="700" fill="${text}">
        ${escapeXml((scene.shotType || 'CINEMATIC').toUpperCase())} FRAMING
      </text>
      <text x="52" y="170" font-family="Noto Sans, sans-serif" font-size="19" fill="${muted}">
        ${escapeXml((scene.lighting || 'Studio Key Lighting').slice(0, 38))}
      </text>
      <text x="52" y="520" font-family="JetBrains Mono, monospace" font-size="20" fill="${muted}">
        ${escapeXml(type.replace(/_/g, ' ').toUpperCase())} · SCENE ${String(idx + 1).padStart(2, '0')}
      </text>
    </g>
  `;
}

export function buildSceneSvg(scene: SceneVisualSpec, videoTitle: string, totalScenes: number): string {
  const preset = resolveVisualStylePreset(scene.visualStyle);
  const paletteHexes = extractPaletteHexes(scene.colorPalette, preset.accent, preset.secondaryAccent);
  const accent = /^#[0-9a-fA-F]{6}$/.test(scene.accentColor || '')
    ? scene.accentColor!
    : paletteHexes.accent;
  const secondary = paletteHexes.secondary;
  const glowSpec = getLightingGlowSpec(scene.lighting, accent);

  const titleLines = wrapLines(scene.onScreenText || scene.sectionLabel, 26, 3);
  const conceptLines = wrapLines(scene.visualConcept || '', 50, 2);
  const bullets = (scene.bulletPoints || []).slice(0, 3);
  const safeArt = sanitizeSvgFragment(scene.svgArtwork);
  const progressWidth = Math.round(((scene.sceneIndex + 1) / Math.max(1, totalScenes)) * 1760);

  const focalStage = safeArt
    ? `<g transform="translate(1140, 210)">
        <rect x="0" y="0" width="680" height="580" rx="22" fill="${preset.surface}" fill-opacity="0.9" stroke="${accent}" stroke-opacity="0.25" stroke-width="2" />
        ${safeArt}
      </g>`
    : buildGraphicTypeArt(scene, preset.surface, accent, secondary, preset.text, preset.muted);

  const bulletsSvg = bullets
    .map((b, idx) => {
      const y = 620 + idx * 62;
      return `
        <g transform="translate(100, ${y})">
          <rect x="0" y="-26" width="12" height="12" rx="2" fill="${accent}" />
          <text x="30" y="-12" font-family="Noto Sans, sans-serif" font-size="28" font-weight="600" fill="${preset.text}">
            ${escapeXml(b.slice(0, 56))}
          </text>
        </g>
      `;
    })
    .join('\n');

  const statBadge = scene.statHighlight
    ? `
      <g transform="translate(100, 488)">
        <rect x="0" y="0" width="440" height="68" rx="10" fill="${accent}" fill-opacity="0.16" stroke="${accent}" stroke-width="2" />
        <text x="24" y="44" font-family="JetBrains Mono, monospace" font-size="28" font-weight="700" fill="${preset.text}">
          ${escapeXml(scene.statHighlight.slice(0, 28))}
        </text>
      </g>
    `
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${preset.bgPrimary}" />
      <stop offset="100%" stop-color="${preset.bgSecondary}" />
    </linearGradient>
    <radialGradient id="glow" cx="${glowSpec.cx}" cy="${glowSpec.cy}" r="${glowSpec.r}">
      <stop offset="0%" stop-color="${glowSpec.glowColor}" stop-opacity="${glowSpec.opacity}" />
      <stop offset="100%" stop-color="${glowSpec.glowColor}" stop-opacity="0" />
    </radialGradient>
  </defs>

  <rect width="1920" height="1080" fill="url(#bgGrad)" />
  <rect width="1920" height="1080" fill="url(#glow)" />
  ${buildEnvironmentLayer(scene.environment, accent, secondary)}
  ${buildStyleMotifLayer(preset.id, accent, secondary, preset.letterbox)}
  ${buildShotTypeFraming(scene.shotType, accent, secondary, scene.composition)}

  <!-- Top editorial bar -->
  <text x="100" y="102" font-family="JetBrains Mono, monospace" font-size="21" font-weight="700" fill="${accent}" letter-spacing="2">
    ${String(scene.sceneIndex + 1).padStart(2, '0')} / ${escapeXml(scene.sectionLabel.toUpperCase().slice(0, 34))}
  </text>
  <text x="1820" y="102" text-anchor="end" font-family="Noto Sans, sans-serif" font-size="21" font-weight="500" fill="${preset.muted}">
    ${escapeXml(videoTitle.slice(0, 56))}
  </text>
  <line x1="100" y1="132" x2="1820" y2="132" stroke="#FFFFFF" stroke-opacity="0.12" stroke-width="1.5" />

  <!-- Main Headline -->
  ${titleLines
    .map(
      (line, i) => `
    <text x="100" y="${246 + i * 74}" font-family="Noto Sans, sans-serif" font-size="60" font-weight="800" fill="${preset.text}">
      ${escapeXml(line)}
    </text>`
    )
    .join('')}

  <!-- Visual Direction -->
  ${conceptLines
    .map(
      (line, i) => `
    <text x="100" y="${412 + titleLines.length * 36 + i * 36}" font-family="Noto Sans, sans-serif" font-size="24" font-weight="400" fill="${preset.muted}">
      ${escapeXml(line)}
    </text>`
    )
    .join('')}

  ${statBadge}
  ${bulletsSvg}
  ${focalStage}

  <!-- Bottom chapter rail -->
  <rect x="80" y="994" width="1760" height="6" rx="3" fill="#FFFFFF" fill-opacity="0.12" />
  <rect x="80" y="994" width="${progressWidth}" height="6" rx="3" fill="${accent}" />
  ${buildOverlayEffectLayer(scene.overlayEffect, accent, secondary)}
</svg>`;
}

export function buildLowerThirdOverlaySvg(params: {
  title: string;
  subtitle: string;
  visualStyle?: string;
}): string {
  const preset = resolveVisualStylePreset(params.visualStyle);
  const title = escapeXml(params.title.slice(0, 44));
  const subtitle = escapeXml(params.subtitle.slice(0, 58));

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <g transform="translate(88, 868)">
    <rect x="0" y="0" width="760" height="104" rx="10" fill="${preset.bgPrimary}" fill-opacity="0.88" stroke="#FFFFFF" stroke-opacity="0.18" stroke-width="1.5" />
    <rect x="0" y="0" width="8" height="104" rx="4" fill="${preset.accent}" />
    <text x="32" y="45" font-family="Noto Sans, sans-serif" font-size="28" font-weight="800" fill="${preset.text}">
      ${title}
    </text>
    <text x="32" y="80" font-family="JetBrains Mono, monospace" font-size="18" font-weight="500" fill="${preset.muted}">
      ${subtitle}
    </text>
  </g>
</svg>`;
}

export function buildIntroOutroCardSvg(params: {
  mode: 'intro' | 'outro';
  title: string;
  subtitle: string;
  channelTitle?: string;
  visualStyle?: string;
}): string {
  const preset = resolveVisualStylePreset(params.visualStyle);
  const kicker =
    params.mode === 'intro'
      ? (params.channelTitle || 'STUDIO PRODUCTION').toUpperCase()
      : 'UP NEXT & KEY TAKEAWAY';
  const lines = wrapLines(params.title, 26, 2);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <defs>
    <linearGradient id="cardBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${preset.bgPrimary}" />
      <stop offset="100%" stop-color="${preset.bgSecondary}" />
    </linearGradient>
    <radialGradient id="cardGlow" cx="50%" cy="48%" r="50%">
      <stop offset="0%" stop-color="${preset.accent}" stop-opacity="0.24" />
      <stop offset="100%" stop-color="${preset.accent}" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="1920" height="1080" fill="url(#cardBg)" />
  <rect width="1920" height="1080" fill="url(#cardGlow)" />
  ${buildStyleMotifLayer(preset.id, preset.accent, preset.secondaryAccent, preset.letterbox)}
  <text x="960" y="370" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="24" font-weight="700" fill="${preset.accent}" letter-spacing="4">
    ${escapeXml(kicker.slice(0, 48))}
  </text>
  ${lines
    .map(
      (line, idx) => `
    <text x="960" y="${475 + idx * 88}" text-anchor="middle" font-family="Noto Sans, sans-serif" font-size="72" font-weight="900" fill="${preset.text}">
      ${escapeXml(line)}
    </text>`
    )
    .join('')}
  <rect x="860" y="${490 + lines.length * 80}" width="200" height="5" rx="2.5" fill="${preset.accent}" />
  <text x="960" y="${555 + lines.length * 80}" text-anchor="middle" font-family="Noto Sans, sans-serif" font-size="28" fill="${preset.muted}">
    ${escapeXml(params.subtitle.slice(0, 82))}
  </text>
</svg>`;
}

export function buildThumbnailSvg(spec: ThumbnailSpec): string {
  const preset = resolveVisualStylePreset(spec.visualStyle);
  const bg = /^#[0-9a-fA-F]{6}$/.test(spec.backgroundColor) ? spec.backgroundColor : preset.bgPrimary;
  const accent = /^#[0-9a-fA-F]{6}$/.test(spec.primaryColor) ? spec.primaryColor : preset.accent;
  const headlineLines = wrapLines(spec.headline.toUpperCase(), 14, 3);
  const safeFocal = sanitizeSvgFragment(spec.focalSvg);
  const style = spec.compositionStyle || 'bold_split';

  const defaultFocal = `
    <circle cx="228" cy="230" r="148" fill="${accent}" fill-opacity="0.18" stroke="${accent}" stroke-width="5" />
    <circle cx="228" cy="230" r="92" fill="none" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="3" stroke-dasharray="10 8" />
    <path d="M196 172 L296 230 L196 288 Z" fill="#FFFFFF" />
  `;

  if (style === 'stat_spotlight') {
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
  <defs>
    <linearGradient id="thumbBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${bg}" />
      <stop offset="100%" stop-color="#05070C" />
    </linearGradient>
    <radialGradient id="thumbGlow" cx="50%" cy="35%" r="60%">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.42" />
      <stop offset="100%" stop-color="${accent}" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#thumbBg)" />
  <rect width="1280" height="720" fill="url(#thumbGlow)" />
  <rect x="28" y="28" width="1224" height="664" rx="18" fill="none" stroke="${accent}" stroke-opacity="0.65" stroke-width="4" />
  <rect x="64" y="56" width="1152" height="62" rx="8" fill="${accent}" />
  <text x="92" y="96" font-family="JetBrains Mono, monospace" font-size="26" font-weight="800" fill="#FFFFFF">
    ${escapeXml(spec.badgeText.toUpperCase().slice(0, 26))}${spec.channelTitle ? ` · ${escapeXml(spec.channelTitle.toUpperCase().slice(0, 22))}` : ''}
  </text>
  ${headlineLines
    .map(
      (line, i) => `
    <text x="64" y="${248 + i * 114}" font-family="Noto Sans, sans-serif" font-size="96" font-weight="900" fill="#FFFFFF" letter-spacing="-1">
      ${escapeXml(line)}
    </text>`
    )
    .join('')}
  <text x="64" y="644" font-family="Noto Sans, sans-serif" font-size="34" font-weight="700" fill="#E2E8F0">
    ${escapeXml(spec.sublabel.slice(0, 44))}
  </text>
  <g transform="translate(770, 148)">
    <rect x="0" y="0" width="446" height="476" rx="22" fill="#0B1120" fill-opacity="0.88" stroke="${accent}" stroke-opacity="0.6" stroke-width="3" />
    ${safeFocal || defaultFocal}
  </g>
</svg>`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
  <defs>
    <linearGradient id="thumbBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${bg}" />
      <stop offset="100%" stop-color="#05070C" />
    </linearGradient>
    <radialGradient id="thumbGlow" cx="76%" cy="50%" r="55%">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.45" />
      <stop offset="100%" stop-color="${accent}" stop-opacity="0" />
    </radialGradient>
  </defs>

  <rect width="1280" height="720" fill="url(#thumbBg)" />
  <rect width="1280" height="720" fill="url(#thumbGlow)" />
  <polygon points="720,0 1280,0 1280,720 640,720" fill="#000000" fill-opacity="0.35" />
  <rect x="20" y="20" width="1240" height="680" rx="20" fill="none" stroke="${accent}" stroke-opacity="0.48" stroke-width="4" />

  <rect x="64" y="64" width="${Math.min(480, Math.max(190, spec.badgeText.length * 20 + 56))}" height="56" rx="8" fill="${accent}" />
  <text x="92" y="102" font-family="JetBrains Mono, monospace" font-size="26" font-weight="800" fill="#FFFFFF">
    ${escapeXml(spec.badgeText.toUpperCase().slice(0, 22))}
  </text>

  ${headlineLines
    .map(
      (line, i) => `
    <text x="64" y="${238 + i * 116}" font-family="Noto Sans, sans-serif" font-size="94" font-weight="900" fill="#FFFFFF" letter-spacing="-1">
      ${escapeXml(line)}
    </text>`
    )
    .join('')}

  <text x="64" y="636" font-family="Noto Sans, sans-serif" font-size="34" font-weight="700" fill="#E2E8F0">
    ${escapeXml(spec.sublabel.slice(0, 42))}
  </text>

  <g transform="translate(760, 120)">
    <rect x="0" y="0" width="456" height="480" rx="24" fill="#111827" fill-opacity="0.88" stroke="#FFFFFF" stroke-opacity="0.2" stroke-width="3" />
    ${safeFocal || defaultFocal}
  </g>
</svg>`;
}

export function renderSvgFileToPng(svgContent: string, outputPath: string, width: number): void {
  const resvg = new Resvg(svgContent, {
    fitTo: {
      mode: 'width',
      value: width,
    },
    font: {
      loadSystemFonts: true,
      defaultFontFamily: 'Noto Sans',
    },
  });
  const rendered = resvg.render();
  const pngBuffer = rendered.asPng();
  fs.writeFileSync(outputPath, pngBuffer);
}
