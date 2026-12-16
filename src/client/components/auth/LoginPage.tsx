import {
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Download, Globe, Laptop, Lock, Monitor, Moon, ShieldCheck, Sparkles, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { LOCALE_OPTIONS } from '@shared/locales';
import type { AuthUser, PortalInfoResponse } from '@shared/types';
import { ApiError, authApi, portalApi } from '@client/api/client';
import { BrandLogo } from '@client/components/BrandLogo';
import { applyLocalePreference, getActiveLocale, getStoredLocale } from '@client/i18n';
import { getErrorMessage } from '@client/i18n/errors';
import { burstSparkles } from '@client/utils/effects';
import type { ThemeMode } from '@client/utils/theme';

interface LoginPageProps {
  theme: ThemeMode;
  softGlow: boolean;
  initialPortalInfo?: PortalInfoResponse | null;
  onSetTheme: (next: ThemeMode, evt?: MouseEvent) => void;
  onInitialized?: () => void;
  onAuthenticated: (user: AuthUser) => void;
  onToast: (message: string) => void;
}

function formatFileSize(bytes: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function LoginPage({
  theme,
  softGlow,
  initialPortalInfo = null,
  onSetTheme,
  onInitialized,
  onAuthenticated,
  onToast,
}: LoginPageProps) {
  const { t } = useTranslation(['auth', 'common']);
  const [step, setStep] = useState<'password' | '2fa'>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [setupUsername, setSetupUsername] = useState('');
  const [setupDisplayName, setSetupDisplayName] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirmPassword, setSetupConfirmPassword] = useState('');
  const [challengeToken, setChallengeToken] = useState('');
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [useRecovery, setUseRecovery] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [portalInfo, setPortalInfo] = useState<PortalInfoResponse | null>(initialPortalInfo);

  const digitRefs = useRef<Array<HTMLInputElement | null>>([]);
  const appVersion = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.2.0';

  useEffect(() => {
    if (initialPortalInfo) {
      setPortalInfo(initialPortalInfo);
      return;
    }
    let active = true;
    portalApi
      .info()
      .then((res) => {
        if (active) setPortalInfo(res);
      })
      .catch(() => {
        // Ignore portal info fetch failure so login stays uninterrupted
      });
    return () => {
      active = false;
    };
  }, [initialPortalInfo]);

  const isSetupMode = portalInfo?.initialized === false;

  const handleSetupSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedUsername = setupUsername.trim();
    const trimmedDisplayName = setupDisplayName.trim();
    if (!trimmedUsername) {
      setError(t('auth:setup.errUsernameRequired'));
      return;
    }
    if (!trimmedDisplayName) {
      setError(t('auth:setup.errDisplayNameRequired'));
      return;
    }
    if (setupPassword.length < 8) {
      setError(t('auth:setup.errPasswordMin'));
      return;
    }
    if (setupPassword !== setupConfirmPassword) {
      setError(t('auth:setup.errPasswordMismatch'));
      return;
    }

    setLoading(true);
    try {
      const res = await authApi.setupAdmin({
        username: trimmedUsername,
        displayName: trimmedDisplayName,
        password: setupPassword,
        locale: getStoredLocale(),
        welcomeLocale: getActiveLocale(),
      });
      setPortalInfo((prev) => (prev ? { ...prev, initialized: true } : prev));
      onInitialized?.();
      burstSparkles(null, softGlow);
      onToast(t('auth:setup.toastCreated'));
      onAuthenticated(res.user);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ALREADY_INITIALIZED') {
        setPortalInfo((prev) => (prev ? { ...prev, initialized: true } : prev));
        onInitialized?.();
        setError(t('auth:setup.errAlreadyInitialized'));
      } else {
        setError(getErrorMessage(err, 'auth:setup.errFailed'));
      }
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await authApi.login(username.trim(), password);
      if (res.status === 'requires_2fa') {
        setChallengeToken(res.challengeToken);
        setDigits(['', '', '', '', '', '']);
        setRecoveryCode('');
        setUseRecovery(false);
        setStep('2fa');
        window.setTimeout(() => digitRefs.current[0]?.focus(), 60);
      } else {
        burstSparkles(null, softGlow);
        onToast(t('auth:login.toastWelcome'));
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(getErrorMessage(err, 'auth:login.errFailed'));
    } finally {
      setLoading(false);
    }
  };

  const submit2fa = async (codeOverride?: string) => {
    setError(null);
    const code = useRecovery ? recoveryCode.trim() : (codeOverride ?? digits.join(''));
    if (!useRecovery && !/^\d{6}$/.test(code)) {
      setError(t('auth:twoFa.errTotpIncomplete'));
      return;
    }
    if (useRecovery && code.replace(/[\s-]+/g, '').length < 8) {
      setError(t('auth:twoFa.errRecoveryIncomplete'));
      return;
    }

    setLoading(true);
    try {
      const res = await authApi.verify2fa(challengeToken, code, useRecovery);
      burstSparkles(null, softGlow);
      onToast(useRecovery ? t('auth:twoFa.toastRecoverySuccess') : t('auth:twoFa.toastTotpSuccess'));
      onAuthenticated(res.user);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CHALLENGE_EXPIRED') {
        setStep('password');
      }
      setError(getErrorMessage(err, 'auth:twoFa.errFailed'));
    } finally {
      setLoading(false);
    }
  };

  const handleDigitChange = (idx: number, raw: string) => {
    const cleaned = raw.replace(/\D/g, '');
    if (!cleaned) {
      const next = [...digits];
      next[idx] = '';
      setDigits(next);
      return;
    }

    if (cleaned.length > 1) {
      const chars = cleaned.slice(0, 6).split('');
      const next = ['', '', '', '', '', ''];
      chars.forEach((ch, i) => {
        next[i] = ch;
      });
      setDigits(next);
      const focusIdx = Math.min(chars.length, 5);
      digitRefs.current[focusIdx]?.focus();
      if (chars.length === 6) {
        void submit2fa(next.join(''));
      }
      return;
    }

    const next = [...digits];
    next[idx] = cleaned;
    setDigits(next);
    if (idx < 5) {
      digitRefs.current[idx + 1]?.focus();
    } else if (next.every((d) => d.length === 1)) {
      void submit2fa(next.join(''));
    }
  };

  const handleDigitKeyDown = (idx: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !digits[idx] && idx > 0) {
      digitRefs.current[idx - 1]?.focus();
    }
  };

  const handleDigitPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (pasted.length > 0) {
      e.preventDefault();
      const next = ['', '', '', '', '', ''];
      pasted.split('').forEach((ch, i) => {
        next[i] = ch;
      });
      setDigits(next);
      digitRefs.current[Math.min(pasted.length, 5)]?.focus();
      if (pasted.length === 6) {
        void submit2fa(next.join(''));
      }
    }
  };

  const desktopClient = portalInfo?.desktopClient;
  const desktopSizeLabel = formatFileSize(desktopClient?.sizeBytes ?? null);

  const clientDownloadCard = (
    <div
      className="crystal-card rounded-3xl p-4 sm:p-5 flex items-center justify-between gap-4"
      style={{
        background: 'var(--glass-panel)',
        border: '1px solid var(--border-soft)',
      }}
    >
      <div className="flex items-center gap-3.5 min-w-0">
        <div
          className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
          style={{
            background: 'var(--brand-soft)',
            border: '1px solid var(--border-strong)',
            color: 'var(--brand)',
          }}
        >
          <Laptop className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold truncate">{t('auth:desktopCard.title')}</span>
            <span
              className="font-mono-num text-[11px] px-1.5 py-0.5 rounded-md"
              style={{
                background: 'var(--glass-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              v{appVersion}
            </span>
          </div>
          <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
            {desktopClient?.available
              ? t('auth:desktopCard.descAvailable', {
                  size: desktopSizeLabel ? ` · ${desktopSizeLabel}` : '',
                })
              : t('auth:desktopCard.descUnavailable')}
          </p>
        </div>
      </div>

      {desktopClient?.available && desktopClient.downloadUrl ? (
        <a
          href={desktopClient.downloadUrl}
          download={desktopClient.fileName}
          className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[36px] rounded-xl text-xs font-semibold transition-all hover:opacity-90"
          style={{
            background: 'var(--glass-elevated)',
            border: '1px solid var(--border-strong)',
            color: 'var(--text-primary)',
            boxShadow: 'var(--shadow-pill)',
          }}
        >
          <Download className="w-3.5 h-3.5" style={{ color: 'var(--brand)' }} />
          <span>{t('common:actions.download')}</span>
        </a>
      ) : (
        <span
          className="shrink-0 px-2.5 py-1.5 rounded-xl text-[11px] font-medium"
          style={{
            background: 'var(--glass-subtle)',
            color: 'var(--text-muted)',
            border: '1px solid var(--border-soft)',
          }}
        >
          {t('auth:desktopCard.internalOnly')}
        </span>
      )}
    </div>
  );

  return (
    <main className="relative z-10 flex-1 flex flex-col min-h-[100dvh] overflow-y-auto">
      {/* 顶部极简状态栏 */}
      <header className="w-full max-w-[960px] mx-auto px-5 sm:px-8 pt-5 sm:pt-7 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <BrandLogo size="sm" />
          <span className="text-sm font-bold tracking-tight">AirNote</span>
          <span
            className="font-mono-num text-[11px] px-2 py-0.5 rounded-full"
            style={{
              background: 'var(--glass-subtle)',
              border: '1px solid var(--border-soft)',
              color: 'var(--text-muted)',
            }}
          >
            v{appVersion}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const current = getActiveLocale();
              const idx = LOCALE_OPTIONS.findIndex((opt) => opt.code === current);
              const next = LOCALE_OPTIONS[(idx + 1) % LOCALE_OPTIONS.length];
              if (next) void applyLocalePreference(next.code);
            }}
            aria-label={t('common:language.switchAria')}
            title={t('common:language.switchAria')}
            className="h-9 px-2.5 rounded-xl flex items-center gap-1.5 text-xs font-semibold cursor-pointer transition-colors"
            style={{
              background: 'var(--glass-panel)',
              border: '1px solid var(--border-soft)',
              color: 'var(--text-secondary)',
            }}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>
              {LOCALE_OPTIONS.find((opt) => opt.code === getActiveLocale())?.shortLabel ??
                LOCALE_OPTIONS[0].shortLabel}
            </span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              const nextTheme: ThemeMode =
                theme === 'light' ? 'dark' : theme === 'dark' ? 'auto' : 'light';
              onSetTheme(nextTheme, e);
            }}
            aria-label={
              theme === 'light'
                ? t('auth:header.themeAriaToDark')
                : theme === 'dark'
                  ? t('auth:header.themeAriaToAuto')
                  : t('auth:header.themeAriaToLight')
            }
            title={
              theme === 'light'
                ? t('auth:header.themeTitleLight')
                : theme === 'dark'
                  ? t('auth:header.themeTitleDark')
                  : t('auth:header.themeTitleAuto')
            }
            className="w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer transition-colors"
            style={{
              background: 'var(--glass-panel)',
              border: '1px solid var(--border-soft)',
              color: 'var(--text-secondary)',
            }}
          >
            {theme === 'light' ? (
              <Sun className="w-4 h-4" />
            ) : theme === 'dark' ? (
              <Moon className="w-4 h-4" />
            ) : (
              <Monitor className="w-4 h-4" />
            )}
          </button>
        </div>
      </header>

      {/* 主体居中私有门户 */}
      <div className="flex-1 flex items-center justify-center px-4 sm:px-8 py-8 sm:py-10">
        <div className="w-full max-w-[920px] grid grid-cols-1 lg:grid-cols-[1.08fr_420px] gap-8 lg:gap-12 items-center">
          {/* 左侧：桌面端极简私有空间欢迎区 + 内部客户端下载 */}
          <section className="hidden lg:flex flex-col gap-6 pr-2">
            <div className="inline-flex items-center gap-2 self-start px-3 py-1.5 rounded-full text-xs font-medium"
              style={{
                background: 'var(--brand-soft)',
                border: '1px solid var(--border-strong)',
                color: 'var(--brand)',
              }}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{isSetupMode ? t('auth:portal.badgeSetup') : t('auth:portal.badgeLogin')}</span>
            </div>

            <div>
              <h1 className="text-4xl font-extrabold tracking-tight leading-[1.18]">
                {isSetupMode ? t('auth:portal.headlineSetup') : t('auth:portal.headlineLogin')}
              </h1>
              <p
                className="text-[15px] mt-4 leading-relaxed max-w-[400px]"
                style={{ color: 'var(--text-secondary)' }}
              >
                {isSetupMode ? t('auth:portal.descSetup') : t('auth:portal.descLogin')}
              </p>
            </div>

            <div className="flex flex-wrap gap-2.5">
              {(isSetupMode
                ? [
                    { icon: ShieldCheck, label: t('auth:portal.pillAutoLogin') },
                    { icon: Lock, label: t('auth:portal.pillCloseEntry') },
                  ]
                : [
                    { icon: Lock, label: t('auth:portal.pillInviteOnly') },
                    { icon: ShieldCheck, label: t('auth:portal.pillOptional2fa') },
                  ]
              ).map(({ icon: Icon, label }) => (
                <span
                  key={label}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium"
                  style={{
                    background: 'var(--glass-panel)',
                    border: '1px solid var(--border-soft)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <Icon className="w-3.5 h-3.5" style={{ color: 'var(--brand)' }} />
                  {label}
                </span>
              ))}
            </div>

            <div className="pt-2">{clientDownloadCard}</div>
          </section>

          {/* 右侧（移动端主视图）：琉璃登录卡片 */}
          <div className="w-full max-w-[420px] mx-auto lg:mx-0 flex flex-col gap-4">
            <div className="crystal-card specular-track w-full rounded-[32px] p-7 sm:p-8 animate-crystal">
              <div className="flex flex-col items-center text-center mb-7">
                <div className="mb-4">
                  <BrandLogo size="lg" />
                </div>
                <h2 className="text-2xl font-extrabold tracking-tight">
                  {isSetupMode
                    ? t('auth:card.titleSetup')
                    : step === 'password'
                      ? t('auth:card.titleLogin')
                      : t('auth:card.title2fa')}
                </h2>
                <p className="text-xs mt-1.5" style={{ color: 'var(--text-muted)' }}>
                  {isSetupMode
                    ? t('auth:card.subtitleSetup')
                    : step === 'password'
                      ? t('auth:card.subtitleLogin')
                      : t('auth:card.subtitle2fa')}
                </p>
              </div>

              {error && (
                <div
                  className="mb-4 px-3.5 py-2.5 rounded-2xl text-xs font-medium leading-relaxed animate-crystal"
                  style={{
                    background: 'rgba(244, 63, 94, 0.12)',
                    border: '1px solid rgba(244, 63, 94, 0.30)',
                    color: '#f43f5e',
                  }}
                >
                  {error}
                </div>
              )}

              {isSetupMode ? (
                <form onSubmit={handleSetupSubmit} className="space-y-3.5">
                  <div>
                    <label
                      htmlFor="setup-username"
                      className="block text-xs font-semibold mb-1.5"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {t('auth:setup.usernameLabel')}
                    </label>
                    <input
                      id="setup-username"
                      type="text"
                      autoComplete="username"
                      autoFocus
                      required
                      maxLength={100}
                      value={setupUsername}
                      onChange={(e) => setSetupUsername(e.target.value)}
                      placeholder={t('auth:setup.usernamePlaceholder')}
                      className="w-full px-4 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none transition-colors"
                      style={{
                        background: 'var(--glass-input)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="setup-display-name"
                      className="block text-xs font-semibold mb-1.5"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {t('auth:setup.displayNameLabel')}
                    </label>
                    <input
                      id="setup-display-name"
                      type="text"
                      autoComplete="name"
                      required
                      maxLength={60}
                      value={setupDisplayName}
                      onChange={(e) => setSetupDisplayName(e.target.value)}
                      placeholder={t('auth:setup.displayNamePlaceholder')}
                      className="w-full px-4 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none transition-colors"
                      style={{
                        background: 'var(--glass-input)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="setup-password"
                      className="block text-xs font-semibold mb-1.5"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {t('auth:setup.passwordLabel')}
                    </label>
                    <input
                      id="setup-password"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={8}
                      maxLength={128}
                      value={setupPassword}
                      onChange={(e) => setSetupPassword(e.target.value)}
                      placeholder={t('auth:setup.passwordPlaceholder')}
                      className="w-full px-4 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none transition-colors"
                      style={{
                        background: 'var(--glass-input)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="setup-confirm-password"
                      className="block text-xs font-semibold mb-1.5"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {t('auth:setup.confirmPasswordLabel')}
                    </label>
                    <input
                      id="setup-confirm-password"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={8}
                      maxLength={128}
                      value={setupConfirmPassword}
                      onChange={(e) => setSetupConfirmPassword(e.target.value)}
                      placeholder={t('auth:setup.confirmPasswordPlaceholder')}
                      className="w-full px-4 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none transition-colors"
                      style={{
                        background: 'var(--glass-input)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="btn-crystal w-full py-3 rounded-2xl text-sm font-semibold cursor-pointer mt-1"
                  >
                    {loading ? t('auth:setup.submitting') : t('auth:setup.submit')}
                  </button>

                  <div className="text-center pt-1.5">
                    <span
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px]"
                      style={{
                        background: 'var(--glass-subtle)',
                        border: '1px solid var(--border-soft)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <Lock className="w-3 h-3" />
                      {t('auth:setup.footerNote')}
                    </span>
                  </div>
                </form>
              ) : step === 'password' ? (
                <form onSubmit={handlePasswordSubmit} className="space-y-4">
                  <div>
                    <label
                      htmlFor="login-username"
                      className="block text-xs font-semibold mb-1.5"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {t('auth:login.usernameLabel')}
                    </label>
                    <input
                      id="login-username"
                      type="text"
                      autoComplete="username"
                      required
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder={t('auth:login.usernamePlaceholder')}
                      className="w-full px-4 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none transition-colors"
                      style={{
                        background: 'var(--glass-input)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="login-password"
                      className="block text-xs font-semibold mb-1.5"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {t('auth:login.passwordLabel')}
                    </label>
                    <input
                      id="login-password"
                      type="password"
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={t('auth:login.passwordPlaceholder')}
                      className="w-full px-4 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none transition-colors"
                      style={{
                        background: 'var(--glass-input)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="btn-crystal w-full py-3 rounded-2xl text-sm font-semibold cursor-pointer"
                  >
                    {loading ? t('auth:login.submitting') : t('auth:login.submit')}
                  </button>

                  <div className="text-center pt-2">
                    <span
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px]"
                      style={{
                        background: 'var(--glass-subtle)',
                        border: '1px solid var(--border-soft)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      <Lock className="w-3 h-3" />
                      {t('auth:login.footerNote')}
                    </span>
                  </div>
                </form>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submit2fa();
                  }}
                  className="space-y-5 animate-crystal"
                >
                  <div
                    className="p-3.5 rounded-2xl text-xs leading-relaxed"
                    style={{
                      background: 'var(--callout-bg)',
                      border: '1px solid var(--callout-border)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {useRecovery ? (
                      <>
                        {t('auth:twoFa.recoveryHintPrefix')}
                        <strong style={{ color: 'var(--text-primary)' }}>
                          {t('auth:twoFa.recoveryHintStrong')}
                        </strong>
                        {t('auth:twoFa.recoveryHintSuffix')}
                      </>
                    ) : (
                      <>
                        {t('auth:twoFa.totpHintPrefix')}
                        <strong style={{ color: 'var(--text-primary)' }}>
                          {t('auth:twoFa.totpHintStrong')}
                        </strong>
                        {t('auth:twoFa.totpHintSuffix')}
                      </>
                    )}
                  </div>

                  {useRecovery ? (
                    <input
                      type="text"
                      autoFocus
                      value={recoveryCode}
                      onChange={(e) => setRecoveryCode(e.target.value)}
                      placeholder={t('auth:twoFa.recoveryPlaceholder')}
                      className="font-mono-num w-full px-4 py-3 rounded-2xl text-center text-[16px] sm:text-lg font-bold tracking-[0.2em] uppercase outline-none"
                      style={{
                        background: 'var(--glass-input)',
                        border: '1.5px solid var(--brand)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  ) : (
                    <div className="grid grid-cols-6 gap-2">
                      {digits.map((digit, idx) => (
                        <input
                          key={idx}
                          ref={(el) => {
                            digitRefs.current[idx] = el;
                          }}
                          type="text"
                          inputMode="numeric"
                          autoComplete={idx === 0 ? 'one-time-code' : 'off'}
                          maxLength={6}
                          value={digit}
                          onChange={(e) => handleDigitChange(idx, e.target.value)}
                          onKeyDown={(e) => handleDigitKeyDown(idx, e)}
                          onPaste={handleDigitPaste}
                          aria-label={t('auth:twoFa.digitAria', { index: idx + 1 })}
                          className="font-mono-num h-12 rounded-2xl text-center text-[18px] font-bold outline-none transition-all"
                          style={{
                            background: 'var(--glass-input)',
                            border: digit ? '1.5px solid var(--brand)' : '1px solid var(--border-strong)',
                            color: 'var(--text-primary)',
                          }}
                        />
                      ))}
                    </div>
                  )}

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setStep('password');
                        setError(null);
                      }}
                      className="px-4 py-2.5 rounded-2xl text-xs font-semibold cursor-pointer"
                      style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
                    >
                      {t('common:actions.back')}
                    </button>
                    <button
                      type="submit"
                      disabled={loading}
                      className="btn-crystal flex-1 py-2.5 rounded-2xl text-sm font-semibold cursor-pointer"
                    >
                      {loading ? t('auth:twoFa.submitting') : t('auth:twoFa.submit')}
                    </button>
                  </div>

                  <div className="text-center">
                    <button
                      type="button"
                      onClick={() => {
                        setUseRecovery((prev) => !prev);
                        setError(null);
                      }}
                      className="text-xs font-semibold cursor-pointer hover:underline"
                      style={{ color: 'var(--brand)' }}
                    >
                      {useRecovery ? t('auth:twoFa.switchToTotp') : t('auth:twoFa.switchToRecovery')}
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* 移动端 / 窄屏：登录卡片下方轻巧呈现客户端下载条 */}
            <div className="lg:hidden">{clientDownloadCard}</div>
          </div>
        </div>
      </div>
    </main>
  );
}
