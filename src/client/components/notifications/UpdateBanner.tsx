import { RefreshCw, Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AppVersionManifest } from '@shared/types';

interface UpdateBannerProps {
  currentVersion: string;
  availableUpdate: AppVersionManifest;
  reloading: boolean;
  onRefresh: () => void;
  onDismiss: () => void;
}

export function UpdateBanner({
  currentVersion,
  availableUpdate,
  reloading,
  onRefresh,
  onDismiss,
}: UpdateBannerProps) {
  const { t } = useTranslation('common');
  const versionChanged = availableUpdate.version !== currentVersion;

  const title = versionChanged
    ? t('update.titleVersion', { version: availableUpdate.version })
    : t('update.titleBuild');

  const description = versionChanged
    ? t('update.descVersion', { current: currentVersion, version: availableUpdate.version })
    : t('update.descBuild');

  return (
    <div
      className="fixed z-40 left-3 right-3 top-[max(12px,env(safe-area-inset-top))] md:top-auto md:left-auto md:bottom-6 md:right-6 md:w-[360px] pointer-events-none"
      role="status"
      aria-live="polite"
    >
      <div className="crystal-popover rounded-2xl p-3.5 pointer-events-auto animate-crystal">
        <div className="flex items-start gap-3">
          <span
            className="mt-0.5 w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
            style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
            aria-hidden="true"
          >
            <Sparkles className="w-4 h-4" />
          </span>

          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <div
                className="text-xs font-bold leading-snug"
                style={{ color: 'var(--text-primary)' }}
              >
                {title}
              </div>
              <button
                type="button"
                disabled={reloading}
                onClick={onDismiss}
                className="-mt-1 -mr-1 w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer transition-colors disabled:opacity-50 shrink-0"
                style={{ color: 'var(--text-muted)' }}
                aria-label={t('actions.close')}
                title={t('update.later')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p
              className="mt-1 text-[11px] leading-relaxed"
              style={{ color: 'var(--text-secondary)' }}
            >
              {description}
            </p>

            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                disabled={reloading}
                onClick={onRefresh}
                className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-bold text-white cursor-pointer transition-opacity disabled:opacity-65"
                style={{ background: 'var(--brand-grad)', boxShadow: 'var(--btn-glow)' }}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${reloading ? 'animate-spin' : ''}`} />
                <span>{reloading ? t('update.refreshing') : t('update.refreshNow')}</span>
              </button>

              <button
                type="button"
                disabled={reloading}
                onClick={onDismiss}
                className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer transition-colors disabled:opacity-50"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                  color: 'var(--text-secondary)',
                }}
              >
                {t('update.later')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
