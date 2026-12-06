import { useEffect, useState } from 'react';
import {
  BarChart3,
  CheckCircle2,
  Compass,
  Film,
  History,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Menu,
  PlaySquare,
  Settings,
  UploadCloud,
  X,
} from 'lucide-react';
import { apiRequest, setAuthToken, setUnauthorizedHandler } from './api';
import { AnalyticsView } from './components/AnalyticsView';
import { DashboardView } from './components/DashboardView';
import { HistoryView } from './components/HistoryView';
import { PreviewApprovalView } from './components/PreviewApprovalView';
import { ResearchView } from './components/ResearchView';
import { SettingsView } from './components/SettingsView';
import { StudioView } from './components/StudioView';
import { UploadView } from './components/UploadView';
import type {
  AppTab,
  AuthStatusResponse,
  SettingsResponse,
  StudioSettings,
  VideoProject,
  YouTubeStatusResponse,
} from './types';
import {
  applyProjectCreated,
  applyProjectUpdate,
  formatChannelQuotaSummary,
  isValidProject,
  normalizeProjectList,
} from './utils/projectState';

const NAV_ITEMS: Array<{ id: AppTab; label: string; icon: typeof Compass }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'research', label: 'Research & Ideas', icon: Compass },
  { id: 'studio', label: 'Production Studio', icon: Film },
  { id: 'preview', label: 'Preview & Approval', icon: PlaySquare },
  { id: 'upload', label: 'Upload & Schedule', icon: UploadCloud },
  { id: 'analytics', label: 'Channel & Analytics', icon: BarChart3 },
  { id: 'history', label: 'Production History', icon: History },
  { id: 'settings', label: 'Settings & Providers', icon: Settings },
];

export default function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AppTab>('dashboard');
  const [projects, setProjects] = useState<VideoProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>('');
  const [ytStatus, setYtStatus] = useState<YouTubeStatusResponse | null>(null);
  const [defaultSettings, setDefaultSettings] = useState<StudioSettings | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const loadProjects = async () => {
    try {
      const res = await apiRequest<{ projects?: VideoProject[] }>('/api/projects');
      const list = normalizeProjectList(res?.projects);
      setProjects(list);
      setActiveProjectId((prevId) => {
        if (prevId && list.some((p) => p.id === prevId)) return prevId;
        return list[0]?.id ?? '';
      });
    } catch {
      // Handled inside subviews
    }
  };

  const loadYtStatus = async () => {
    try {
      const res = await apiRequest<YouTubeStatusResponse>('/api/youtube/status');
      setYtStatus(res);
    } catch {
      // Handled inside subviews
    }
  };

  const loadSettings = async () => {
    try {
      const res = await apiRequest<SettingsResponse>('/api/settings');
      setDefaultSettings(res.settings);
    } catch {
      // Optional defaults
    }
  };

  const loadWorkspace = () => {
    loadProjects();
    loadYtStatus();
    loadSettings();
  };

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setAuthStatus((prev) => ({
        authenticated: false,
        authConfigured: prev?.authConfigured ?? true,
        authMode: prev?.authMode ?? 'database',
      }));
    });

    (async () => {
      try {
        const status = await apiRequest<AuthStatusResponse>('/api/auth/status');
        setAuthStatus(status);
        if (status.authenticated) {
          loadWorkspace();
        }
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Unable to check workspace authentication.');
      } finally {
        setAuthChecking(false);
      }
    })();

    return () => setUnauthorizedHandler(null);
  }, []);

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (passwordInput.trim().length < 8) {
      setAuthError('Password must be at least 8 characters long.');
      return;
    }
    if (passwordInput !== confirmPasswordInput) {
      setAuthError('Passwords do not match.');
      return;
    }
    setAuthBusy(true);
    try {
      const res = await apiRequest<AuthStatusResponse>('/api/auth/setup', {
        method: 'POST',
        body: JSON.stringify({ password: passwordInput }),
      });
      if (res.token) setAuthToken(res.token);
      setPasswordInput('');
      setConfirmPasswordInput('');
      setAuthStatus(res);
      loadWorkspace();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Setup failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      const res = await apiRequest<AuthStatusResponse>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ password: passwordInput }),
      });
      if (res.token) setAuthToken(res.token);
      setPasswordInput('');
      setAuthStatus(res);
      loadWorkspace();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid password.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Clear local session regardless
    }
    setAuthToken(null);
    setProjects([]);
    setYtStatus(null);
    setAuthStatus((prev) => ({
      authenticated: false,
      authConfigured: prev?.authConfigured ?? true,
      authMode: prev?.authMode ?? 'database',
    }));
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="flex items-center gap-2.5 text-sm text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Checking workspace session...</span>
        </div>
      </div>
    );
  }

  if (!authStatus?.authenticated) {
    const needsSetup = !authStatus?.authConfigured;
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-7 space-y-6">
          <div className="space-y-1.5 border-b border-slate-100 pb-4">
            <div className="flex items-center gap-2 text-slate-900">
              {needsSetup ? <KeyRound className="h-5 w-5 text-red-600" /> : <Lock className="h-5 w-5 text-slate-900" />}
              <h1 className="font-display text-lg font-bold tracking-tight">
                {needsSetup ? 'Set Workspace Password' : 'Sign In to AI YouTube Agent'}
              </h1>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              {needsSetup
                ? 'First-time setup: create an admin password to protect your research, media assets, scripts, and YouTube upload controls.'
                : 'Enter your workspace password to access projects, generated videos, and YouTube publishing.'}
            </p>
          </div>

          <form onSubmit={needsSetup ? handleSetupSubmit : handleLoginSubmit} className="space-y-4">
            <div>
              <label htmlFor="workspace-password" className="block text-xs font-medium text-slate-700 mb-1.5">
                {needsSetup ? 'Create Password (minimum 8 characters)' : 'Workspace Password'}
              </label>
              <input
                id="workspace-password"
                type="password"
                autoComplete={needsSetup ? 'new-password' : 'current-password'}
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder="Enter password..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                required
              />
            </div>

            {needsSetup && (
              <div>
                <label htmlFor="workspace-password-confirm" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Confirm Password
                </label>
                <input
                  id="workspace-password-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPasswordInput}
                  onChange={(e) => setConfirmPasswordInput(e.target.value)}
                  placeholder="Re-enter password..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                  required
                />
              </div>
            )}

            {authError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
                {authError}
              </div>
            )}

            <button
              type="submit"
              disabled={authBusy}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {authBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {needsSetup ? 'Create Admin Password & Enter Studio' : 'Sign In'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const safeProjects = normalizeProjectList(projects);
  const activeProject = safeProjects.find((p) => p.id === activeProjectId) ?? null;

  const handleProjectCreated = (project: VideoProject) => {
    if (!isValidProject(project)) return;
    setProjects((prev) => applyProjectCreated(prev, project));
    setActiveProjectId(project.id);
    setActiveTab('studio');
  };

  const handleProjectUpdated = (updated: VideoProject) => {
    if (!isValidProject(updated)) return;
    setProjects((prev) => applyProjectUpdate(prev, updated));
  };

  const handleProjectDeleted = (deletedId: string) => {
    setProjects((prev) => {
      const remaining = normalizeProjectList(prev).filter((p) => p.id !== deletedId);
      setActiveProjectId(remaining[0]?.id ?? '');
      return remaining;
    });
  };

  const handleSelectProjectAndNavigate = (project: VideoProject, targetTab: AppTab) => {
    if (!isValidProject(project)) return;
    setActiveProjectId(project.id);
    setActiveTab(targetTab);
  };

  const currentNavLabel = NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? 'Workspace';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 border-r border-slate-200 bg-white">
        <div className="flex h-16 items-center px-6 border-b border-slate-200">
          <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            AI YouTube Agent
          </span>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4 space-y-2">
          {ytStatus?.channel ? (
            <button
              type="button"
              onClick={() => setActiveTab('analytics')}
              className="w-full text-left rounded-lg border border-slate-200 bg-slate-50 p-3 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 truncate">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                <span className="truncate">{ytStatus.channel.channel_title}</span>
              </div>
              <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
                {formatChannelQuotaSummary(ytStatus)}
              </div>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setActiveTab('analytics')}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer"
            >
              Connect YouTube Channel
            </button>
          )}

          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative flex w-64 flex-col bg-white border-r border-slate-200 z-10">
            <div className="flex h-16 items-center justify-between px-5 border-b border-slate-200">
              <span className="font-display text-base font-bold text-slate-900">
                AI YouTube Agent
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1 text-slate-500 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm font-medium cursor-pointer ${
                      active
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="border-t border-slate-200 p-3">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  handleLogout();
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden rounded-lg p-2 text-slate-600 hover:bg-slate-100 cursor-pointer"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 whitespace-nowrap">Workspace</span>
              <span className="text-slate-300">/</span>
              <span className="font-semibold text-slate-900 whitespace-nowrap">
                {currentNavLabel}
              </span>
              {activeProject && (activeTab === 'studio' || activeTab === 'preview') && (
                <>
                  <span className="text-slate-300 hidden sm:inline">/</span>
                  <span className="text-slate-600 truncate max-w-[260px] hidden sm:inline">
                    {activeProject.title}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="shrink-0">
            {activeTab !== 'studio' ? (
              <button
                type="button"
                onClick={() => setActiveTab('studio')}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Open Studio
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveTab('preview')}
                disabled={!activeProject?.video_path}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Review Preview
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-6">
          <div className="mx-auto max-w-[1320px]">
            {activeTab === 'dashboard' && (
              <DashboardView
                projects={safeProjects}
                ytStatus={ytStatus}
                onNavigate={setActiveTab}
                onSelectProject={handleSelectProjectAndNavigate}
              />
            )}

            {activeTab === 'research' && (
              <ResearchView onProjectCreated={handleProjectCreated} />
            )}

            {activeTab === 'studio' && (
              <StudioView
                projects={safeProjects}
                activeProject={activeProject}
                defaultSettings={defaultSettings}
                onSelectProject={(p) => p?.id && setActiveProjectId(p.id)}
                onProjectUpdated={handleProjectUpdated}
                onProjectCreated={handleProjectCreated}
                onProjectDeleted={handleProjectDeleted}
                onGoToPreview={() => setActiveTab('preview')}
              />
            )}

            {activeTab === 'preview' && (
              <PreviewApprovalView
                project={activeProject}
                channel={ytStatus?.channel ?? null}
                onProjectUpdated={handleProjectUpdated}
                onGoToUpload={() => setActiveTab('upload')}
                onBackToStudio={() => setActiveTab('studio')}
              />
            )}

            {activeTab === 'upload' && (
              <UploadView
                projects={safeProjects}
                activeProject={activeProject}
                channel={ytStatus?.channel ?? null}
                quota={ytStatus?.quota ?? null}
                onRefreshProjects={loadProjects}
                onGoToChannel={() => setActiveTab('analytics')}
              />
            )}

            {activeTab === 'analytics' && (
              <AnalyticsView
                ytStatus={ytStatus}
                onRefreshStatus={loadYtStatus}
              />
            )}

            {activeTab === 'history' && (
              <HistoryView onSelectProject={handleSelectProjectAndNavigate} />
            )}

            {activeTab === 'settings' && (
              <SettingsView onSettingsUpdated={setDefaultSettings} />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
