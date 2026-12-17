import { type FormEvent, type MouseEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Globe, Lock, Monitor, Moon, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { LOCALE_OPTIONS } from '@shared/locales';
import type { PublicShareResponse } from '@shared/types';
import { sharesApi } from '@client/api/client';
import { BrandLogo } from '@client/components/BrandLogo';
import { NoteEditor } from '@client/components/editor/NoteEditor';
import { applyLocalePreference, getActiveLocale } from '@client/i18n';
import { getErrorMessage } from '@client/i18n/errors';
import { formatDateTime } from '@client/i18n/format';
import {
  buildPageMarkdownDocument,
  copyTextToClipboard,
  tiptapJsonToMarkdown,
} from '@client/utils/markdown';
import type { ThemeMode } from '@client/utils/theme';

interface PublicSharePageProps {
  token: string;
  theme: ThemeMode;
  softGlow: boolean;
  onSetTheme: (next: ThemeMode, evt?: MouseEvent) => void;
  onToast: (message: string) => void;
}

export function PublicSharePage({
  token,
  theme,
  softGlow,
  onSetTheme,
  onToast,
}: PublicSharePageProps) {
  const { t } = useTranslation(['workspace', 'common', 'errors']);
  const [loading, setLoading] = useState(Boolean(token));
  const [data, setData] = useState<PublicShareResponse | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [password, setPassword] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<unknown>(null);

  const reqSeqRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqSeqRef.current += 1;
    };
  }, []);

  const activeLocale = getActiveLocale();

  useEffect(() => {
    if (typeof document === 'undefined') return;
    let meta = document.querySelector('meta[name="robots"]') as HTMLMetaElement | null;
    const existed = Boolean(meta);
    const prevContent = meta?.getAttribute('content') ?? null;
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'robots';
      document.head.appendChild(meta);
    }
    meta.content = 'noindex, nofollow';
    return () => {
      if (!meta) return;
      if (!existed) {
        meta.remove();
      } else if (prevContent !== null) {
        meta.content = prevContent;
      } else {
        meta.removeAttribute('content');
      }
    };
  }, []);

  const loadShare = useCallback(async () => {
    const mySeq = ++reqSeqRef.current;
    if (!token) {
      setData(null);
      setLoadError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const res = await sharesApi.getPublic(token);
      if (!mountedRef.current || reqSeqRef.current !== mySeq) return;
      setData(res);
    } catch (err) {
      if (!mountedRef.current || reqSeqRef.current !== mySeq) return;
      setData(null);
      setLoadError(err);
    } finally {
      if (mountedRef.current && reqSeqRef.current === mySeq) {
        setLoading(false);
      }
    }
  }, [token]);

  useEffect(() => {
    void loadShare();
  }, [loadShare]);

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !password || unlocking) return;
    const mySeq = ++reqSeqRef.current;
    setUnlocking(true);
    setUnlockError(null);
    try {
      await sharesApi.unlockPublic(token, password);
      if (!mountedRef.current || reqSeqRef.current !== mySeq) return;
      setPassword('');
      await loadShare();
    } catch (err) {
      if (!mountedRef.current || reqSeqRef.current !== mySeq) return;
      setUnlockError(err);
    } finally {
      if (mountedRef.current) {
        setUnlocking(false);
      }
    }
  };

  const handleCopyMarkdown = async () => {
    if (!data || data.status !== 'ok') return;
    const mdBody = tiptapJsonToMarkdown(data.page.contentJson, data.page.contentText);
    const fullDoc = buildPageMarkdownDocument(
      { title: data.page.title, contentJson: data.page.contentJson, contentText: data.page.contentText },
      t('workspace:page.untitled'),
    );
    const textToCopy = fullDoc || mdBody;
    const ok = await copyTextToClipboard(textToCopy);
    onToast(ok ? t('workspace:toast.copiedEditorContent') : t('workspace:toast.copyFailed'));
  };

  const cycleTheme = (e: MouseEvent) => {
    const order: ThemeMode[] = ['auto', 'light', 'dark'];
    const idx = order.indexOf(theme);
    const next = order[(idx + 1) % order.length];
    onSetTheme(next, e);
  };

  const nextLocaleOption =
    LOCALE_OPTIONS.find((item) => item.code !== activeLocale) ?? LOCALE_OPTIONS[0];

  const resolvedLoadError = loadError
    ? getErrorMessage(loadError, 'workspace:share.publicUnavailableBody', activeLocale)
    : null;
  const resolvedUnlockError = unlockError
    ? getErrorMessage(unlockError, 'workspace:share.unlockFailed', activeLocale)
    : null;

  return (
    <main className="relative z-10 h-[100dvh] min-h-0 overflow-y-auto flex flex-col">
      {/* Top Bar */}
      <header className="w-full max-w-4xl mx-auto px-4 sm:px-6 pt-4 pb-2 flex items-center justify-between gap-3 shrink-0">
        <a
          href="/"
          className="inline-flex items-center gap-2.5 min-w-0 hover:opacity-90 transition-opacity"
        >
          <BrandLogo size="sm" />
          <div className="min-w-0">
            <div className="text-sm font-extrabold tracking-tight truncate">AirNote</div>
            <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-muted)' }}>
              {t('workspace:share.publicBadge')}
            </div>
          </div>
        </a>

        <div className="flex items-center gap-1.5 shrink-0">
          {data?.status === 'ok' && (
            <button
              type="button"
              onClick={() => void handleCopyMarkdown()}
              className="min-h-9 px-3 rounded-xl text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5"
              style={{
                background: 'var(--glass-subtle)',
                border: '1px solid var(--border-soft)',
                color: 'var(--text-secondary)',
              }}
            >
              <Copy className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t('common:actions.copy')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void applyLocalePreference(nextLocaleOption.code)}
            aria-label={t('common:language.switchAria')}
            title={t('common:language.switchAria')}
            className="min-h-9 px-2.5 rounded-xl text-xs font-semibold cursor-pointer inline-flex items-center gap-1"
            style={{
              background: 'var(--glass-subtle)',
              border: '1px solid var(--border-soft)',
              color: 'var(--text-secondary)',
            }}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>{nextLocaleOption.shortLabel}</span>
          </button>
          <button
            type="button"
            onClick={cycleTheme}
            aria-label={t('workspace:share.themeToggleAria')}
            title={t('workspace:share.themeToggleAria')}
            className="w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer"
            style={{
              background: 'var(--glass-subtle)',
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

      {/* Main Content */}
      <div className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 py-4 sm:py-6 pb-10 flex flex-col">
        {loading ? (
          <div className="flex-1 flex items-center justify-center">
            <div className="crystal-card rounded-3xl px-8 py-6 flex items-center gap-3 animate-crystal">
              <BrandLogo size="sm" />
              <span className="text-sm font-semibold" style={{ color: 'var(--text-secondary)' }}>
                {t('common:actions.loading')}
              </span>
            </div>
          </div>
        ) : resolvedLoadError || !data ? (
          <div className="flex-1 flex items-center justify-center">
            <div className="crystal-card w-full max-w-md rounded-3xl p-8 text-center space-y-3 animate-crystal">
              <div className="text-3xl">🔗</div>
              <h1 className="text-lg font-extrabold">{t('workspace:share.publicUnavailableTitle')}</h1>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                {resolvedLoadError || t('workspace:share.publicUnavailableBody')}
              </p>
            </div>
          </div>
        ) : data.status === 'locked' ? (
          <div className="flex-1 flex items-center justify-center">
            <form
              onSubmit={handleUnlock}
              className="crystal-card w-full max-w-md rounded-3xl p-7 space-y-4 animate-crystal"
            >
              <div className="flex items-center gap-3">
                <div
                  className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
                  style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                >
                  <Lock className="w-5 h-5" />
                </div>
                <div>
                  <h1 className="text-base font-extrabold">{t('workspace:share.lockedTitle')}</h1>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {t('workspace:share.lockedSubtitle')}
                  </p>
                </div>
              </div>

              <input
                type="password"
                autoFocus
                required
                maxLength={64}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t('workspace:share.lockedInputPlaceholder')}
                className="w-full min-h-11 px-4 py-3 rounded-2xl text-[16px] md:text-sm outline-none"
                style={{
                  background: 'var(--glass-input)',
                  border: '1px solid var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              />

              {resolvedUnlockError && (
                <div
                  className="px-3.5 py-2.5 rounded-xl text-xs font-medium text-rose-500"
                  style={{ background: 'rgba(244, 63, 94, 0.08)' }}
                >
                  {resolvedUnlockError}
                </div>
              )}

              <button
                type="submit"
                disabled={unlocking || !password}
                className="btn-crystal w-full min-h-11 py-3 rounded-2xl text-sm font-bold cursor-pointer disabled:opacity-50"
              >
                {unlocking ? t('common:actions.loading') : t('workspace:share.unlockButton')}
              </button>
            </form>
          </div>
        ) : (
          <article className="crystal-canvas rounded-3xl px-6 sm:px-12 py-7 sm:py-10 animate-crystal">
            <div className="max-w-[740px] mx-auto">
              <h1
                className="text-[24px] sm:text-[30px] font-extrabold tracking-tight break-words mb-3"
                style={{ color: 'var(--text-primary)' }}
              >
                {data.page.title || t('workspace:page.untitled')}
              </h1>

              <div
                className="flex flex-wrap items-center gap-2 pb-4 mb-5 text-xs"
                style={{ borderBottom: '1px solid var(--border-soft)', color: 'var(--text-muted)' }}
              >
                <span className="font-mono-num">
                  {t('workspace:share.publicUpdatedAt', {
                    time: formatDateTime(data.page.updatedAt),
                  })}
                </span>
                {data.expiresAt !== null && (
                  <>
                    <span>·</span>
                    <span className="font-mono-num">
                      {t('workspace:share.expiresAtText', {
                        time: formatDateTime(data.expiresAt),
                      })}
                    </span>
                  </>
                )}
              </div>

              <NoteEditor
                key={token}
                pageId={token}
                contentJson={data.page.contentJson}
                contentText={data.page.contentText}
                variant="desktop"
                softGlow={softGlow}
                editable={false}
                attachmentsOverride={data.attachments}
                onChange={() => {}}
                onToast={onToast}
              />
            </div>
          </article>
        )}
      </div>
    </main>
  );
}
