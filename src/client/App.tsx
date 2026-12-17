import { type MouseEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LocalePreference } from '@shared/locales';
import type {
  AppVersionManifest,
  AuthUser,
  PortalInfoResponse,
  SearchResultItem,
} from '@shared/types';
import { authApi, portalApi } from '@client/api/client';
import i18n, {
  applyLocalePreference,
  getStoredLocale,
  syncAuthenticatedUserLocale,
} from '@client/i18n';
import { BrandLogo } from '@client/components/BrandLogo';
import { LoginPage } from '@client/components/auth/LoginPage';
import { DesktopWorkspace } from '@client/components/desktop/DesktopWorkspace';
import { RemoteConflictModal } from '@client/components/modals/RemoteConflictModal';
import { type MobileScreen, MobileWorkspace } from '@client/components/mobile/MobileWorkspace';
import { QuickSearchModal } from '@client/components/search/QuickSearchModal';
import { PublicSharePage } from '@client/components/share/PublicSharePage';
import { UpdateBanner } from '@client/components/notifications/UpdateBanner';
import { ForceChangePasswordModal } from '@client/components/security/ForceChangePasswordModal';
import { SettingsModal } from '@client/components/settings/SettingsModal';
import {
  checkForAppUpdate,
  dismissAvailableUpdate,
  startAppVersionMonitor,
  syncAppUpdateNotificationForCurrentUser,
  useAppUpdate,
} from '@client/stores/appVersion';
import {
  reconcileAppliedAppUpdate,
  registerReloadAppHandler,
  setNotificationUser,
} from '@client/stores/notifications';
import { useWorkspace } from '@client/stores/useWorkspace';
import { createSerializedPreferenceController } from '@client/utils/asyncGuards';
import {
  burstSparkles,
  triggerEntranceSheen,
  useSpecularTracking,
} from '@client/utils/effects';
import {
  type ResolvedTheme,
  type ThemeMode,
  getSystemTheme,
  readStoredTheme,
  resolveTheme,
  saveStoredTheme,
  subscribeSystemTheme,
} from '@client/utils/theme';

interface AuthenticatedWorkspaceShellProps {
  user: AuthUser;
  portalInfo: PortalInfoResponse | null;
  theme: ThemeMode;
  resolvedTheme: ResolvedTheme;
  softGlow: boolean;
  availableUpdate: AppVersionManifest | null;
  checkingUpdate: boolean;
  reloadingApp: boolean;
  onSetTheme: (next: ThemeMode, evt?: MouseEvent) => void;
  onSetSoftGlow: (next: boolean, evt?: MouseEvent) => void;
  onUpdateLocale: (next: LocalePreference) => Promise<void>;
  onUserUpdated: (updated: AuthUser) => void;
  onCompleteLogout: () => Promise<void>;
  onRequireRelogin: (message: string) => void;
  onCheckUpdate: () => Promise<void>;
  onRefreshApp: () => void;
  onRegisterBeforeReload: (guard: (() => Promise<boolean>) | null) => void;
  onToast: (message: string) => void;
}

function AuthenticatedWorkspaceShell({
  user,
  portalInfo,
  theme,
  resolvedTheme,
  softGlow,
  availableUpdate,
  checkingUpdate,
  reloadingApp,
  onSetTheme,
  onSetSoftGlow,
  onUpdateLocale,
  onUserUpdated,
  onCompleteLogout,
  onRequireRelogin,
  onCheckUpdate,
  onRefreshApp,
  onRegisterBeforeReload,
  onToast,
}: AuthenticatedWorkspaceShellProps) {
  const { t } = useTranslation('common');
  const [mobileScreen, setMobileScreen] = useState<MobileScreen>('notebooks');
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const loggingOutRef = useRef(false);

  const handleSessionExpired = useCallback(() => {
    onRequireRelogin(t('status.sessionExpiredSignedOut'));
  }, [onRequireRelogin, t]);

  const handleServerReconnected = useCallback(() => {
    void checkForAppUpdate({ force: true });
  }, []);

  const workspace = useWorkspace(
    user.id,
    onToast,
    portalInfo?.realtimeTransport ?? 'sse',
    {
      interactionLocked: loggingOut || reloadingApp,
      onSessionExpired: handleSessionExpired,
      onServerReconnected: handleServerReconnected,
    },
  );

  const remoteConflictRef = useRef(workspace.remoteConflict);
  remoteConflictRef.current = workspace.remoteConflict;

  useEffect(() => {
    const guard = async (): Promise<boolean> => {
      if (remoteConflictRef.current) {
        onToast(t('update.saveFailedBeforeReload'));
        return false;
      }
      const outcome = await workspace.flushPendingSave({ silentAuthExpired: true });
      if (outcome !== 'saved' || remoteConflictRef.current) {
        onToast(t('update.saveFailedBeforeReload'));
        return false;
      }
      return true;
    };
    onRegisterBeforeReload(guard);
    return () => {
      onRegisterBeforeReload(null);
    };
  }, [onRegisterBeforeReload, onToast, t, workspace.flushPendingSave]);

  // Global keyboard shortcuts: ⌘K / Ctrl+K for search, Escape to close modals
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (loggingOutRef.current) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
        setSettingsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleLogout = async () => {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    workspace.setInteractionLocked(true);
    setLoggingOut(true);
    setSearchOpen(false);
    setSettingsOpen(false);
    let didExitWorkspace = false;
    try {
      const outcome = await workspace.flushPendingSave({ silentAuthExpired: true });
      if (outcome === 'auth_expired') {
        didExitWorkspace = true;
        onRequireRelogin(t('status.sessionExpiredSignedOut'));
        return;
      }
      if (outcome !== 'saved') {
        onToast(t('status.logoutSaveFailed'));
        return;
      }
      didExitWorkspace = true;
      await onCompleteLogout();
    } finally {
      if (!didExitWorkspace) {
        workspace.setInteractionLocked(false);
        loggingOutRef.current = false;
        setLoggingOut(false);
      }
    }
  };

  const handleSelectSearchPage = async (page: SearchResultItem) => {
    await workspace.jumpToPage(page.notebookId, page.sectionId, page.id);
    setMobileScreen('editor');
  };

  if (workspace.loading) {
    return (
      <main className="relative z-10 flex-1 flex items-center justify-center min-h-[100dvh]">
        <div className="crystal-card rounded-3xl px-8 py-6 flex items-center gap-3 animate-crystal">
          <BrandLogo size="sm" />
          <span className="text-sm font-semibold" style={{ color: 'var(--text-secondary)' }}>
            {t('status.loadingWorkspace')}
          </span>
        </div>
      </main>
    );
  }

  return (
    <>
      <DesktopWorkspace
        user={user}
        workspace={workspace}
        softGlow={softGlow}
        interactionLocked={loggingOut}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onLogout={() => void handleLogout()}
        onToast={onToast}
      />
      <MobileWorkspace
        user={user}
        workspace={workspace}
        screen={mobileScreen}
        onScreenChange={setMobileScreen}
        softGlow={softGlow}
        interactionLocked={loggingOut}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onLogout={() => void handleLogout()}
        onToast={onToast}
      />

      {/* Global Modals */}
      {!loggingOut && searchOpen && (
        <QuickSearchModal
          onClose={() => setSearchOpen(false)}
          onSelectPage={(p) => void handleSelectSearchPage(p)}
        />
      )}

      {!loggingOut && user.mustChangePassword && (
        <ForceChangePasswordModal
          softGlow={softGlow}
          onUpdated={onUserUpdated}
          onToast={onToast}
        />
      )}

      {!loggingOut && settingsOpen && (
        <SettingsModal
          currentUser={user}
          theme={theme}
          resolvedTheme={resolvedTheme}
          softGlow={softGlow}
          availableUpdate={availableUpdate}
          checkingUpdate={checkingUpdate}
          reloadingApp={reloadingApp}
          onSetTheme={onSetTheme}
          onSetSoftGlow={onSetSoftGlow}
          onUpdateLocale={onUpdateLocale}
          onUserUpdated={onUserUpdated}
          onDataImported={() => workspace.reloadAll()}
          onRequireRelogin={onRequireRelogin}
          onCheckUpdate={onCheckUpdate}
          onRefreshApp={onRefreshApp}
          onClose={() => setSettingsOpen(false)}
          onToast={onToast}
        />
      )}

      {!loggingOut && workspace.remoteConflict && (
        <RemoteConflictModal
          conflict={workspace.remoteConflict}
          localPage={workspace.activePage}
          onLoadRemote={workspace.resolveConflictLoadRemote}
          onKeepLocal={workspace.resolveConflictKeepLocal}
          onToast={onToast}
        />
      )}
    </>
  );
}

function parsePublicShareRoute(pathname: string, hash: string): { active: boolean; token: string } {
  if (/^\/s\/?$/.test(pathname)) {
    const rawHash = hash.startsWith('#') ? hash.slice(1) : hash;
    try {
      return { active: true, token: decodeURIComponent(rawHash.trim()) };
    } catch {
      return { active: true, token: '' };
    }
  }
  return { active: false, token: '' };
}

export function App() {
  const { t } = useTranslation('common');
  const [shareRoute, setShareRoute] = useState<{ active: boolean; token: string }>(() =>
    typeof window === 'undefined'
      ? { active: false, token: '' }
      : parsePublicShareRoute(window.location.pathname, window.location.hash),
  );
  const [user, setUser] = useState<AuthUser | null>(null);
  const [portalInfo, setPortalInfo] = useState<PortalInfoResponse | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(() => !shareRoute.active);
  const [theme, setTheme] = useState<ThemeMode>(readStoredTheme);
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(getSystemTheme);
  const [softGlow, setSoftGlow] = useState<boolean>(
    () => localStorage.getItem('airnote-glow') === 'soft',
  );

  const [toast, setToast] = useState<string | null>(null);
  const [reloadingApp, setReloadingApp] = useState(false);
  const reloadingAppRef = useRef(false);
  const beforeReloadGuardRef = useRef<(() => Promise<boolean>) | null>(null);
  const appUpdate = useAppUpdate();
  const authSessionEpochRef = useRef(0);
  const localeCtrlRef = useRef(createSerializedPreferenceController<LocalePreference>());
  const committedStoredLocaleRef = useRef<LocalePreference>(getStoredLocale());

  const showToast = useCallback((message: string) => {
    setToast(message);
  }, []);

  const registerBeforeReload = useCallback((guard: (() => Promise<boolean>) | null) => {
    beforeReloadGuardRef.current = guard;
  }, []);

  const handleRefreshApp = useCallback(async () => {
    if (reloadingAppRef.current) return;
    reloadingAppRef.current = true;
    setReloadingApp(true);
    try {
      const guard = beforeReloadGuardRef.current;
      if (guard) {
        const canReload = await guard();
        if (!canReload) {
          reloadingAppRef.current = false;
          setReloadingApp(false);
          return;
        }
      }
      window.location.reload();
    } catch {
      reloadingAppRef.current = false;
      setReloadingApp(false);
    }
  }, []);

  const handleCheckUpdate = useCallback(async () => {
    const result = await checkForAppUpdate({ force: true, manual: true });
    if (result.status === 'up-to-date') {
      showToast(t('update.toastUpToDate', { version: appUpdate.currentVersion }));
    } else if (result.status === 'error') {
      showToast(t('update.toastCheckFailed'));
    }
  }, [appUpdate.currentVersion, showToast, t]);

  useEffect(() => {
    if (shareRoute.active) return;
    return startAppVersionMonitor();
  }, [shareRoute.active]);

  useEffect(() => {
    const syncRoute = () => {
      setShareRoute(parsePublicShareRoute(window.location.pathname, window.location.hash));
    };
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('hashchange', syncRoute);
    };
  }, []);

  useEffect(() => {
    registerReloadAppHandler(handleRefreshApp);
    return () => {
      registerReloadAppHandler(null);
    };
  }, [handleRefreshApp]);

  useEffect(() => {
    return subscribeSystemTheme(setSystemTheme);
  }, []);

  const resolvedTheme = resolveTheme(theme, systemTheme);

  useSpecularTracking(resolvedTheme === 'dark' && !softGlow);

  useEffect(() => {
    document.documentElement.style.colorScheme = resolvedTheme;
  }, [resolvedTheme]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    setNotificationUser(user?.id ?? null);
    if (user) {
      reconcileAppliedAppUpdate(appUpdate.currentBuildId);
      syncAppUpdateNotificationForCurrentUser();
      localeCtrlRef.current.setCommitted(user.locale);
      committedStoredLocaleRef.current = user.locale ?? getStoredLocale();
    }
  }, [user?.id, appUpdate.currentBuildId]);

  useEffect(() => {
    if (shareRoute.active) {
      setCheckingAuth(false);
      return;
    }
    let active = true;
    const initEpoch = authSessionEpochRef.current;
    Promise.allSettled([authApi.me(), portalApi.info()])
      .then(([meRes, portalRes]) => {
        if (!active) return;
        if (authSessionEpochRef.current === initEpoch) {
          if (meRes.status === 'fulfilled') {
            setNotificationUser(meRes.value.user.id);
            setUser(meRes.value.user);
            void syncAuthenticatedUserLocale(meRes.value.user.locale);
          } else {
            setNotificationUser(null);
            setUser(null);
          }
        }
        if (portalRes.status === 'fulfilled') {
          setPortalInfo(portalRes.value);
        }
      })
      .finally(() => {
        if (active) setCheckingAuth(false);
      });
    return () => {
      active = false;
    };
  }, [shareRoute.active]);

  useEffect(() => {
    if (!checkingAuth) {
      triggerEntranceSheen(softGlow);
    }
  }, [checkingAuth, user?.id, softGlow]);

  const handleSetTheme = (next: ThemeMode, evt?: MouseEvent) => {
    if (next === theme) return;
    setTheme(next);
    saveStoredTheme(next);
    burstSparkles(evt, softGlow);
    if (next === 'auto') {
      showToast(
        t('theme.toastAuto', {
          resolved: systemTheme === 'dark' ? t('theme.darkName') : t('theme.lightName'),
        }),
      );
    } else {
      showToast(next === 'dark' ? t('theme.toastDark') : t('theme.toastLight'));
    }
  };

  const handleSetSoftGlow = (next: boolean, evt?: MouseEvent) => {
    if (next === softGlow) return;
    setSoftGlow(next);
    localStorage.setItem('airnote-glow', next ? 'soft' : 'brilliant');
    if (!next) burstSparkles(evt, false);
    showToast(next ? t('theme.toastGlowSoft') : t('theme.toastGlowVivid'));
  };

  const handleCompleteLogout = useCallback(async () => {
    authSessionEpochRef.current += 1;
    localeCtrlRef.current.invalidateSession();
    setNotificationUser(null);
    try {
      await authApi.logout();
    } catch {
      // Ignore network errors on logout and clear local session state
    }
    setUser(null);
    showToast(t('status.loggedOut'));
  }, [showToast, t]);

  const handleRequireRelogin = useCallback(
    (message: string) => {
      authSessionEpochRef.current += 1;
      localeCtrlRef.current.invalidateSession();
      setNotificationUser(null);
      setUser(null);
      showToast(message);
    },
    [showToast],
  );

  const handleUserUpdated = useCallback((updated: AuthUser) => {
    const capturedEpoch = authSessionEpochRef.current;
    setUser((prev) => {
      if (authSessionEpochRef.current !== capturedEpoch) return prev;
      if (!prev || prev.id !== updated.id) return prev;
      return { ...prev, ...updated };
    });
  }, []);

  const handleUpdateLocale = useCallback(
    async (next: LocalePreference): Promise<void> => {
      const current = user;
      if (!current) return;
      const capturedEpoch = authSessionEpochRef.current;
      const expectedUserId = current.id;

      await localeCtrlRef.current.update(next, {
        shouldSkip: (currentDesired) => {
          const effective = currentDesired !== undefined ? currentDesired : current.locale;
          return effective === next && (next !== null || getStoredLocale() === null);
        },
        persist: async (targetLocale) => {
          const res = await authApi.updateMe({ locale: targetLocale });
          if (authSessionEpochRef.current !== capturedEpoch || res.user.id !== expectedUserId) {
            return { applied: false, value: targetLocale };
          }
          committedStoredLocaleRef.current = res.user.locale;
          return { applied: true, value: res.user.locale };
        },
        onLatestCommitted: async (committedLocale, isStillLatest) => {
          if (!isStillLatest() || authSessionEpochRef.current !== capturedEpoch) return;
          const effectiveLocale = await applyLocalePreference(committedLocale);
          if (!isStillLatest() || authSessionEpochRef.current !== capturedEpoch) return;
          setUser((prev) =>
            prev && prev.id === expectedUserId ? { ...prev, locale: committedLocale } : prev,
          );
          showToast(String(i18n.t('settings:appearance.languageSaved', { lng: effectiveLocale })));
        },
        onLatestRollback: async (committedLocale, isStillLatest) => {
          if (committedLocale === undefined) return;
          if (!isStillLatest() || authSessionEpochRef.current !== capturedEpoch) return;
          const targetStoredLocale =
            committedLocale !== null ? committedLocale : committedStoredLocaleRef.current;
          await applyLocalePreference(targetStoredLocale);
          if (!isStillLatest() || authSessionEpochRef.current !== capturedEpoch) return;
          setUser((prev) =>
            prev && prev.id === expectedUserId ? { ...prev, locale: committedLocale } : prev,
          );
        },
      });
    },
    [user, showToast],
  );

  const rootClass = `airnote-root theme-${resolvedTheme} ${softGlow ? 'glow-soft' : ''}`;

  return (
    <div className={rootClass}>
      {/* Aurora Background Layer */}
      <div className="aurora-layer" aria-hidden="true">
        <div className="aurora-orb orb-1" />
        <div className="aurora-orb orb-2" />
        <div className="aurora-orb orb-3" />
        <span className="ambient-star" style={{ top: '10%', left: '15%', fontSize: 13 }}>
          ✦
        </span>
        <span
          className="ambient-star"
          style={{ top: '22%', right: '14%', fontSize: 11, animationDelay: '1s' }}
        >
          ✧
        </span>
        <span
          className="ambient-star"
          style={{ bottom: '18%', left: '26%', fontSize: 10, animationDelay: '0.6s' }}
        >
          ✦
        </span>
        <span
          className="ambient-star"
          style={{ top: '48%', right: '8%', fontSize: 14, animationDelay: '1.8s' }}
        >
          ✦
        </span>
        <span
          className="ambient-star"
          style={{ bottom: '12%', right: '32%', fontSize: 12, animationDelay: '2.4s' }}
        >
          ✧
        </span>
      </div>

      {shareRoute.active ? (
        <PublicSharePage
          key={shareRoute.token}
          token={shareRoute.token}
          theme={theme}
          softGlow={softGlow}
          onSetTheme={handleSetTheme}
          onToast={showToast}
        />
      ) : checkingAuth ? (
        <main className="relative z-10 flex-1 flex items-center justify-center min-h-[100dvh]">
          <div className="crystal-card rounded-3xl px-8 py-6 flex items-center gap-3 animate-crystal">
            <BrandLogo size="sm" />
            <span className="text-sm font-semibold" style={{ color: 'var(--text-secondary)' }}>
              {t('status.verifyingSession')}
            </span>
          </div>
        </main>
      ) : !user ? (
        <LoginPage
          theme={theme}
          softGlow={softGlow}
          initialPortalInfo={portalInfo}
          onSetTheme={handleSetTheme}
          onInitialized={() => {
            setPortalInfo((prev) => (prev ? { ...prev, initialized: true } : prev));
          }}
          onAuthenticated={(authedUser) => {
            authSessionEpochRef.current += 1;
            localeCtrlRef.current.invalidateSession();
            localeCtrlRef.current.setCommitted(authedUser.locale);
            committedStoredLocaleRef.current = authedUser.locale ?? getStoredLocale();
            setNotificationUser(authedUser.id);
            setPortalInfo((prev) => (prev ? { ...prev, initialized: true } : prev));
            setUser(authedUser);
            void syncAuthenticatedUserLocale(authedUser.locale);
          }}
          onToast={showToast}
        />
      ) : (
        <AuthenticatedWorkspaceShell
          key={user.id}
          user={user}
          portalInfo={portalInfo}
          theme={theme}
          resolvedTheme={resolvedTheme}
          softGlow={softGlow}
          availableUpdate={appUpdate.availableUpdate}
          checkingUpdate={appUpdate.checking}
          reloadingApp={reloadingApp}
          onSetTheme={handleSetTheme}
          onSetSoftGlow={handleSetSoftGlow}
          onUpdateLocale={handleUpdateLocale}
          onUserUpdated={handleUserUpdated}
          onCompleteLogout={handleCompleteLogout}
          onRequireRelogin={handleRequireRelogin}
          onCheckUpdate={handleCheckUpdate}
          onRefreshApp={() => void handleRefreshApp()}
          onRegisterBeforeReload={registerBeforeReload}
          onToast={showToast}
        />
      )}

      {!shareRoute.active &&
        appUpdate.availableUpdate &&
        appUpdate.dismissedBuildId !== appUpdate.availableUpdate.buildId && (
          <UpdateBanner
            currentVersion={appUpdate.currentVersion}
            availableUpdate={appUpdate.availableUpdate}
            reloading={reloadingApp}
            onRefresh={() => void handleRefreshApp()}
            onDismiss={dismissAvailableUpdate}
          />
        )}

      {/* Toast */}
      {toast && (
        <div
          className={`fixed right-6 z-50 px-4 py-2.5 rounded-2xl text-xs font-semibold text-white animate-crystal ${
            !shareRoute.active &&
            appUpdate.availableUpdate &&
            appUpdate.dismissedBuildId !== appUpdate.availableUpdate.buildId
              ? 'bottom-6 md:bottom-36'
              : 'bottom-6'
          }`}
          style={{
            background: 'linear-gradient(135deg, rgba(30, 41, 82, 0.94), rgba(79, 70, 229, 0.94))',
            border: '1px solid rgba(255, 255, 255, 0.28)',
          }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}
