import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  Save,
  Settings,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../api';
import type {
  ScriptFormat,
  SettingsResponse,
  StudioSettings,
  VisualStyleId,
  VisualStylePreset,
} from '../types';

const VOICES = [
  { id: 'Charon', label: 'Charon — Deep Documentary' },
  { id: 'Kore', label: 'Kore — Crisp Editorial' },
  { id: 'Puck', label: 'Puck — Energetic Host' },
  { id: 'Fenrir', label: 'Fenrir — Authoritative' },
  { id: 'Zephyr', label: 'Zephyr — Warm Explainer' },
];

const FORMATS: Array<{ id: ScriptFormat; label: string }> = [
  { id: 'educational', label: 'Educational Explainer' },
  { id: 'tutorial', label: 'Step-by-Step Tutorial' },
  { id: 'storytelling', label: 'Narrative Storytelling' },
  { id: 'documentary', label: 'Mini-Documentary' },
  { id: 'entertainment', label: 'High-Energy Entertainment' },
];

const FALLBACK_VISUAL_STYLES: VisualStylePreset[] = [
  {
    id: 'cinematic_documentary',
    label: 'Cinematic Documentary',
    description: 'Deep navy & warm amber film contrast with editorial lower thirds',
    accent: '#F59E0B',
  },
  {
    id: 'photorealistic',
    label: 'Photorealistic Film',
    description: 'Natural film-inspired contrast, subtle grain, and photo-ready framing',
    accent: '#38BDF8',
  },
  {
    id: 'anime_inspired',
    label: 'Anime-Inspired Stylized',
    description: 'Vibrant neon cel accents and dramatic atmospheric silhouettes',
    accent: '#F43F5E',
  },
  {
    id: 'educational_motion_graphics',
    label: 'Educational Motion Graphics',
    description: 'Crisp schematic grids, clean typographic callouts, and sharp diagrams',
    accent: '#10B981',
  },
  {
    id: 'minimalist_editorial',
    label: 'Minimalist Editorial',
    description: 'High-contrast monochrome gallery aesthetic with restrained accents',
    accent: '#E2E8F0',
  },
  {
    id: 'historical_illustration',
    label: 'Historical Illustration',
    description: 'Archival sepia & parchment tones with engraved cartographic framing',
    accent: '#D97706',
  },
];

const DURATION_PRESETS = [
  { value: 0, label: 'Auto (Script-Driven Pacing)' },
  { value: 60, label: '~1 min (60s Brief)' },
  { value: 180, label: '~3 min (180s Explainer)' },
  { value: 600, label: '~10 min (600s Standard)' },
  { value: 1800, label: '~30 min (1800s Deep Dive)' },
  { value: 3600, label: '~60 min (3600s Documentary)' },
  { value: 7200, label: '~2 hours (7200s Feature)' },
  { value: 28800, label: '~8 hours (28800s Long-Form)' },
];

interface SettingsViewProps {
  onSettingsUpdated?: (settings: StudioSettings) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ onSettingsUpdated }) => {
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [form, setForm] = useState<StudioSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiRequest<SettingsResponse>('/api/settings');
        setData(res);
        setForm(res.settings);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load settings.');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      const res = await apiRequest<{ settings: StudioSettings }>('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify(form),
      });
      setForm(res.settings);
      onSettingsUpdated?.(res.settings);
      const refreshed = await apiRequest<SettingsResponse>('/api/settings');
      setData(refreshed);
      setNotice('Saved default studio configuration to SQLite.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  if (loading || !form || !data) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-sm text-slate-500">
        Loading studio configuration and provider status...
      </div>
    );
  }

  const visualStyles = data.visualStyles?.length ? data.visualStyles : FALLBACK_VISUAL_STYLES;
  const isPresetDuration = DURATION_PRESETS.some((p) => p.value === form.defaultDurationSec);

  const providerChecks = [
    {
      label: 'Gemini API Key (Research, Scripting & TTS)',
      ready: data.providers.geminiConfigured,
      detail: data.providers.geminiConfigured
        ? 'Configured on server (GEMINI_API_KEY)'
        : 'Missing — configure GEMINI_API_KEY in Settings > Secrets',
    },
    {
      label: 'YouTube OAuth 2.0 Client Credentials',
      ready: data.providers.youtubeOAuthConfigured,
      detail: data.providers.youtubeOAuthConfigured
        ? 'Configured on server (YOUTUBE_CLIENT_ID & YOUTUBE_CLIENT_SECRET)'
        : 'Missing — add YOUTUBE_CLIENT_ID & YOUTUBE_CLIENT_SECRET in Settings > Secrets',
    },
    {
      label: 'YouTube Channel Connection',
      ready: data.providers.channelConnected,
      detail: data.providers.channelConnected
        ? 'Authorized channel active with token refresh'
        : 'Not connected — connect your channel in Channel & Analytics',
    },
    {
      label: 'OAuth Token Encryption (AES-256-GCM)',
      ready: Boolean(data.providers.tokenEncryptionConfigured),
      detail: data.providers.tokenEncryptionConfigured
        ? 'Configured on server (TOKEN_ENCRYPTION_KEY)'
        : 'Missing — set TOKEN_ENCRYPTION_KEY (>=16 chars) in Secrets before OAuth connect',
    },
    {
      label: 'Workspace Session Authentication',
      ready: Boolean(data.providers.authConfigured),
      detail: data.providers.authConfigured
        ? data.providers.authMode === 'env'
          ? 'Active via APP_ADMIN_PASSWORD secret'
          : 'Active via salted scrypt password in SQLite'
        : 'Not configured',
    },
    {
      label: 'FFmpeg & FFprobe Media Engine',
      ready: data.providers.ffmpegAvailable && data.providers.ffprobeAvailable,
      detail:
        data.providers.ffmpegAvailable && data.providers.ffprobeAvailable
          ? '1080p H.264/AAC encoding, xfade/overlay/ducking & QA checks ready'
          : 'FFmpeg/FFprobe binary unavailable',
    },
  ];

  const assetRegistry = data.providers.registry ?? [];

  return (
    <div className="space-y-6">
      {/* Provider Configuration Status (Read-Only Environment Inspection) */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="border-b border-slate-100 pb-4">
          <h2 className="text-lg font-semibold text-slate-900">
            Provider &amp; Runtime Configuration
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            All API keys and OAuth client secrets remain exclusively on the server via environment secrets.
          </p>
        </div>

        <div className="divide-y divide-slate-100">
          {providerChecks.map((item) => (
            <div key={item.label} className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                {item.ready ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                ) : (
                  <XCircle className="h-4 w-4 text-amber-600 shrink-0" />
                )}
                <span className="text-xs font-semibold text-slate-900">{item.label}</span>
              </div>
              <span className="text-xs text-slate-600 font-mono">{item.detail}</span>
            </div>
          ))}
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs space-y-1">
          <div className="font-semibold text-slate-800">Authorized OAuth Redirect URI</div>
          <div className="font-mono text-slate-700 break-all">
            {data.providers.callbacks.activeRedirectUri}
          </div>
          {data.providers.callbacks.sharedUrl && (
            <div className="font-mono text-slate-600 break-all">
              Shared URL Callback: {data.providers.callbacks.sharedUrl}
            </div>
          )}
        </div>
      </section>

      {/* Media & Visual Asset Provider Registry */}
      {assetRegistry.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="border-b border-slate-100 pb-4">
            <h3 className="text-base font-semibold text-slate-900">
              Visual &amp; Audio Asset Provider Registry
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Live server verification of configured media providers. Procedural SVG renders locally at zero cost; external stock and paid AI providers require valid keys and explicit opt-in.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="pb-2.5 pr-4 font-semibold">Provider</th>
                  <th className="pb-2.5 pr-4 font-semibold">Type</th>
                  <th className="pb-2.5 pr-4 font-semibold">Availability</th>
                  <th className="pb-2.5 pr-4 font-semibold">Est. Cost / Unit</th>
                  <th className="pb-2.5 font-semibold">Status &amp; Provenance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {assetRegistry.map((prov) => (
                  <tr key={prov.id}>
                    <td className="py-2.5 pr-4 font-medium text-slate-900">{prov.label}</td>
                    <td className="py-2.5 pr-4 font-mono uppercase text-slate-600">{prov.kind}</td>
                    <td className="py-2.5 pr-4 font-mono">
                      <span
                        className={
                          prov.available ? 'text-emerald-700 font-semibold' : 'text-amber-700'
                        }
                      >
                        {prov.available ? 'READY' : 'UNAVAILABLE'}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-700">
                      ${prov.estimatedCostPerUnitUsd.toFixed(3)}
                    </td>
                    <td className="py-2.5 text-slate-600">{prov.statusMessage}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Studio Defaults Form */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex items-center gap-2.5 border-b border-slate-100 pb-4">
          <Settings className="h-5 w-5 text-slate-700" />
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Default Production Studio Settings
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Applied automatically when creating new video projects. Duration accepts Auto (0 = script-driven) or any custom length from 15s upward (including 6+ hours).
            </p>
          </div>
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Default Script Format
              </label>
              <select
                value={form.defaultFormat}
                onChange={(e) => setForm({ ...form, defaultFormat: e.target.value as ScriptFormat })}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {FORMATS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Default Visual Style
              </label>
              <select
                value={form.defaultVisualStyle || 'cinematic_documentary'}
                onChange={(e) =>
                  setForm({ ...form, defaultVisualStyle: e.target.value as VisualStyleId })
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {visualStyles.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Default Target Duration (sec)
              </label>
              <div className="flex items-center gap-2">
                <select
                  value={isPresetDuration ? form.defaultDurationSec : -1}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (val >= 0) setForm({ ...form, defaultDurationSec: val });
                  }}
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900"
                >
                  {DURATION_PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                  {!isPresetDuration && (
                    <option value={-1}>Custom ({form.defaultDurationSec}s)</option>
                  )}
                </select>
                <input
                  type="number"
                  min={0}
                  step={30}
                  value={form.defaultDurationSec}
                  onChange={(e) => {
                    const num = Number(e.target.value);
                    if (Number.isFinite(num)) {
                      setForm({ ...form, defaultDurationSec: Math.max(0, Math.round(num)) });
                    }
                  }}
                  title="0 for Auto or >= 15s (unbounded)"
                  aria-label="Custom default duration seconds"
                  className="w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm font-mono tabular-nums text-slate-900"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Default Initial Upload Visibility
              </label>
              <select
                value={form.defaultVisibility}
                onChange={(e) =>
                  setForm({ ...form, defaultVisibility: e.target.value as 'private' | 'unlisted' })
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="private">Private (Recommended)</option>
                <option value="unlisted">Unlisted</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Default Gemini TTS Voice
              </label>
              <select
                value={form.defaultVoiceName}
                onChange={(e) => setForm({ ...form, defaultVoiceName: e.target.value })}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {VOICES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Default Voice Delivery Style
              </label>
              <input
                type="text"
                value={form.defaultVoiceStyle}
                onChange={(e) => setForm({ ...form, defaultVoiceStyle: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Default Script Tone
            </label>
            <input
              type="text"
              value={form.defaultTone}
              onChange={(e) => setForm({ ...form, defaultTone: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>

          <div className="flex flex-wrap items-center gap-6 pt-1">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={form.defaultBurnCaptions}
                onChange={(e) => setForm({ ...form, defaultBurnCaptions: e.target.checked })}
                className="rounded border-slate-300"
              />
              Burn synchronized captions into master MP4 by default
            </label>

            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={form.defaultAmbientBed}
                onChange={(e) => setForm({ ...form, defaultAmbientBed: e.target.checked })}
                className="rounded border-slate-300"
              />
              Mix subtle ambient audio bed by default
            </label>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2.5">
            <div className="text-xs font-semibold text-slate-900">
              Paid AI Visual Generation Opt-In Gates
            </div>
            <p className="text-xs text-slate-600">
              Paid Gemini image and video generation models stay disabled by default to prevent accidental spend. Enabling below unlocks paid calls only when you also explicitly approve them per generation action.
            </p>
            <div className="flex flex-wrap items-center gap-6 pt-1">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(form.allowPaidImageProvider)}
                  onChange={(e) =>
                    setForm({ ...form, allowPaidImageProvider: e.target.checked })
                  }
                  className="rounded border-slate-300"
                />
                Allow Gemini Paid Image Generation (requires explicit per-action opt-in)
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(form.allowPaidVideoProvider)}
                  onChange={(e) =>
                    setForm({ ...form, allowPaidVideoProvider: e.target.checked })
                  }
                  className="rounded border-slate-300"
                />
                Allow Gemini Paid Video Generation (when configured)
              </label>
            </div>
          </div>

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

          <div className="pt-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save Default Configuration
            </button>
          </div>
        </form>
      </section>
    </div>
  );
};
