import { ApiError } from '@client/api/client';
import i18n from './index';

interface StructuredErrorDetails {
  reason?: string;
  params?: Record<string, string | number>;
  issues?: Array<{
    path?: string;
    key?: string;
    params?: Record<string, string | number>;
  }>;
  retryAfterSeconds?: number;
  totalVolumes?: number;
  totalAttachmentBytes?: number;
  volumeLimitBytes?: number;
}

function asRecord(value: unknown): StructuredErrorDetails | null {
  if (!value || typeof value !== 'object') return null;
  return value as StructuredErrorDetails;
}

function buildInterpolationParams(details: StructuredErrorDetails | null): Record<string, string | number> {
  const params: Record<string, string | number> = {};
  if (!details) return params;
  if (details.params) {
    for (const [k, v] of Object.entries(details.params)) {
      params[k] = v;
    }
  }
  if (typeof details.retryAfterSeconds === 'number' && Number.isFinite(details.retryAfterSeconds)) {
    params.retryAfterSeconds = details.retryAfterSeconds;
    params.minutes = Math.max(1, Math.ceil(details.retryAfterSeconds / 60));
  }
  if (typeof details.totalVolumes === 'number') {
    params.totalVolumes = details.totalVolumes;
  }
  if (typeof details.totalAttachmentBytes === 'number') {
    params.totalMb = (details.totalAttachmentBytes / 1024 / 1024).toFixed(1);
  }
  if (typeof details.volumeLimitBytes === 'number') {
    params.limitMb = (details.volumeLimitBytes / 1024 / 1024).toFixed(1);
  }
  return params;
}

/**
 * Translate any API or runtime error into a localized, user-facing message.
 * Resolution order:
 *   1. details.issues[0].key -> errors:validation.<key>
 *   2. errors:codes.<CODE>.<details.reason>
 *   3. errors:codes.<CODE> (or errors:codes.<CODE>.default)
 *   4. Network / TypeError -> errors:network
 *   5. Explicit fallbackKey -> errors:unknown
 */
export function getErrorMessage(err: unknown, fallbackKey?: string, lng?: string): string {
  const lngOpt = lng ? { lng } : {};

  if (err instanceof ApiError) {
    const details = asRecord(err.details);
    const params = buildInterpolationParams(details);

    const firstIssue = details?.issues?.[0];
    if (firstIssue?.key) {
      const key = firstIssue.key.startsWith('validation.')
        ? `errors:${firstIssue.key}`
        : `errors:validation.${firstIssue.key}`;
      if (i18n.exists(key, lngOpt)) {
        return String(i18n.t(key as never, { ...params, ...(firstIssue.params ?? {}), ...lngOpt } as never));
      }
    }

    if (err.code) {
      if (details?.reason) {
        const reasonKey = `errors:codes.${err.code}.${details.reason}`;
        if (i18n.exists(reasonKey, lngOpt)) {
          return String(i18n.t(reasonKey as never, { ...params, ...lngOpt } as never));
        }
      }

      const defaultReasonKey = `errors:codes.${err.code}.default`;
      if (i18n.exists(defaultReasonKey, lngOpt)) {
        return String(i18n.t(defaultReasonKey as never, { ...params, ...lngOpt } as never));
      }

      const codeKey = `errors:codes.${err.code}`;
      if (i18n.exists(codeKey, lngOpt)) {
        const val = i18n.t(codeKey as never, { ...params, ...lngOpt } as never);
        if (typeof val === 'string') {
          return val;
        }
      }
    }

    if (fallbackKey) {
      if (i18n.exists(fallbackKey, lngOpt)) {
        return String(i18n.t(fallbackKey as never, lngOpt as never));
      }
      return fallbackKey;
    }

    if (err.message) {
      return err.message;
    }
  }

  if (err instanceof TypeError && /fetch|network|load failed/i.test(err.message)) {
    return String(i18n.t('errors:network' as never, lngOpt as never));
  }

  if (fallbackKey) {
    if (i18n.exists(fallbackKey, lngOpt)) {
      return String(i18n.t(fallbackKey as never, lngOpt as never));
    }
    return fallbackKey;
  }

  return String(i18n.t('errors:unknown' as never, lngOpt as never));
}
