import i18n from './index';

function resolveActiveLocale(locale?: string): 'zh-CN' | 'en' {
  const raw = locale || i18n.resolvedLanguage || i18n.language || 'zh-CN';
  if (raw === 'en' || raw === 'en-XA' || raw.startsWith('en-')) return 'en';
  return 'zh-CN';
}

function resolveIntlLocale(locale?: string): string {
  return resolveActiveLocale(locale) === 'en' ? 'en-US' : 'zh-CN';
}

/**
 * Format a timestamp into a localized relative string preserving AirNote's bucket thresholds:
 * < 60s -> just now, < 60m -> minutes ago, same day -> Today HH:mm, yesterday -> Yesterday HH:mm, else short date.
 */
export function formatRelativeTime(ts: number, locale?: string): string {
  const active = resolveActiveLocale(locale);
  const intlLocale = resolveIntlLocale(locale);
  const diff = Date.now() - ts;
  if (diff < 60_000) {
    return String(i18n.t('common:time.justNow', locale ? { lng: locale } : {}));
  }

  if (diff < 3600_000) {
    const mins = Math.max(1, Math.floor(diff / 60_000));
    try {
      const rtf = new Intl.RelativeTimeFormat(intlLocale, { numeric: 'always' });
      return rtf.format(-mins, 'minute');
    } catch {
      return String(
        i18n.t('common:time.minutesAgo', { count: mins, ...(locale ? { lng: locale } : {}) }),
      );
    }
  }

  const d = new Date(ts);
  const now = new Date();
  const hhmm = new Intl.DateTimeFormat(intlLocale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: active === 'en',
  }).format(d);

  if (d.toDateString() === now.toDateString()) {
    return String(
      i18n.t('common:time.today', { time: hhmm, ...(locale ? { lng: locale } : {}) }),
    );
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) {
    return String(
      i18n.t('common:time.yesterday', { time: hhmm, ...(locale ? { lng: locale } : {}) }),
    );
  }

  return new Intl.DateTimeFormat(intlLocale, {
    month: active === 'en' ? 'short' : 'numeric',
    day: 'numeric',
  }).format(d);
}

/**
 * Format a full date + time string for audit logs, user creation dates, and last-login timestamps.
 */
export function formatDateTime(ts: number | null | undefined, locale?: string): string {
  if (!ts) {
    return i18n.t('common:time.never', locale ? { lng: locale } : {});
  }
  const intlLocale = resolveIntlLocale(locale);
  return new Intl.DateTimeFormat(intlLocale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts));
}

export function formatShortDateTime(ts: number, locale?: string): string {
  const intlLocale = resolveIntlLocale(locale);
  return new Intl.DateTimeFormat(intlLocale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts));
}
