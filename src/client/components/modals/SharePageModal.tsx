import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Link2, Lock, Paperclip, RefreshCw, Share2, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PageShareInfo } from '@shared/types';
import { ApiError, sharesApi, type UpsertPageSharePayload } from '@client/api/client';
import { getErrorMessage } from '@client/i18n/errors';
import { formatDateTime } from '@client/i18n/format';
import { copyTextToClipboard } from '@client/utils/markdown';

interface SharePageModalProps {
  pageId: string;
  pageTitle: string;
  shareChangeSeq?: number;
  shareProbeSeq?: number;
  draftUnsavedWarning?: boolean;
  onShareChanged?: (pageId: string, share: PageShareInfo | null) => void;
  onShareUnknown?: (pageId: string) => void;
  onClose: () => void;
  onToast: (message: string) => void;
}

type ExpiryOption = 'keep' | 'never' | '1d' | '7d' | '30d';
type PasswordAction = 'keep' | 'set' | 'clear';

const EXPIRY_DURATIONS_MS: Record<Exclude<ExpiryOption, 'keep' | 'never'>, number> = {
  '1d': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

export function SharePageModal({
  pageId,
  pageTitle,
  shareChangeSeq = 0,
  shareProbeSeq = 0,
  draftUnsavedWarning = false,
  onShareChanged,
  onShareUnknown,
  onClose,
  onToast,
}: SharePageModalProps) {
  const { t } = useTranslation(['workspace', 'common', 'errors']);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [share, setShare] = useState<PageShareInfo | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [remoteChangedNotice, setRemoteChangedNotice] = useState(false);

  const [passwordAction, setPasswordAction] = useState<PasswordAction>('clear');
  const [passwordInput, setPasswordInput] = useState('');
  const [allowAttachments, setAllowAttachments] = useState(false);
  const [expiryOption, setExpiryOption] = useState<ExpiryOption>('never');
  const [copied, setCopied] = useState(false);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  const processedChangeSeqRef = useRef(shareChangeSeq);
  const processedProbeSeqRef = useRef(shareProbeSeq);
  const opSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const shareRef = useRef<PageShareInfo | null>(share);
  shareRef.current = share;
  const onShareChangedRef = useRef(onShareChanged);
  onShareChangedRef.current = onShareChanged;
  const onShareUnknownRef = useRef(onShareUnknown);
  onShareUnknownRef.current = onShareUnknown;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      opSeqRef.current += 1;
    };
  }, []);

  const applyLoadedShare = useCallback(
    (existing: PageShareInfo | null) => {
      setShare(existing);
      onShareChangedRef.current?.(pageId, existing);
      if (existing) {
        setAllowAttachments(existing.allowAttachments);
        setExpiryOption(existing.expiresAt !== null ? 'keep' : 'never');
        setPasswordAction('keep');
      } else {
        setAllowAttachments(false);
        setExpiryOption('never');
        setPasswordAction('clear');
      }
      setPasswordInput('');
      setConfirmRegenerate(false);
      setConfirmRevoke(false);
      setRemoteChangedNotice(false);
    },
    [pageId],
  );

  const reloadShare = useCallback(async () => {
    const myOp = ++opSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await sharesApi.get(pageId);
      if (!mountedRef.current || opSeqRef.current !== myOp) return;
      applyLoadedShare(res.share);
    } catch (err) {
      if (!mountedRef.current || opSeqRef.current !== myOp) return;
      setLoadError(err);
      onShareUnknownRef.current?.(pageId);
    } finally {
      if (mountedRef.current && opSeqRef.current === myOp) {
        setLoading(false);
      }
    }
  }, [applyLoadedShare, pageId]);

  useEffect(() => {
    void reloadShare();
  }, [reloadShare]);

  const isDirty = useMemo(() => {
    if (!share) {
      return (
        passwordAction === 'set' ||
        passwordInput.length > 0 ||
        allowAttachments !== false ||
        expiryOption !== 'never'
      );
    }
    const baselineExpiry: ExpiryOption = share.expiresAt !== null ? 'keep' : 'never';
    return (
      passwordAction !== 'keep' ||
      passwordInput.length > 0 ||
      allowAttachments !== share.allowAttachments ||
      expiryOption !== baselineExpiry
    );
  }, [allowAttachments, expiryOption, passwordAction, passwordInput, share]);

  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  useEffect(() => {
    const hasShareEvent = shareChangeSeq !== processedChangeSeqRef.current;
    const hasProbeEvent = shareProbeSeq !== processedProbeSeqRef.current;
    if (!hasShareEvent && !hasProbeEvent) return;
    if (saving || loading) return;

    processedChangeSeqRef.current = shareChangeSeq;
    processedProbeSeqRef.current = shareProbeSeq;

    if (!isDirtyRef.current) {
      if (hasShareEvent) {
        void reloadShare();
      } else {
        // 断线重连或切回标签页时的例行探测：仅在服务端版本确有变化时更新状态
        const probeOp = ++opSeqRef.current;
        void sharesApi
          .get(pageId)
          .then((res) => {
            if (!mountedRef.current || opSeqRef.current !== probeOp) return;
            const cur = shareRef.current;
            if (
              (res.share?.id ?? null) !== (cur?.id ?? null) ||
              (res.share?.updatedAt ?? null) !== (cur?.updatedAt ?? null)
            ) {
              applyLoadedShare(res.share);
            }
          })
          .catch(() => {
            if (!mountedRef.current || opSeqRef.current !== probeOp) return;
            onShareUnknownRef.current?.(pageId);
          });
      }
      return;
    }

    // 表单有未保存编辑时，先核验服务端版本是否真正发生变化，避免切标签页触发误报
    const verifyOp = ++opSeqRef.current;
    void sharesApi
      .get(pageId)
      .then((res) => {
        if (!mountedRef.current || opSeqRef.current !== verifyOp) return;
        const cur = shareRef.current;
        if (
          (res.share?.id ?? null) !== (cur?.id ?? null) ||
          (res.share?.updatedAt ?? null) !== (cur?.updatedAt ?? null)
        ) {
          setRemoteChangedNotice(true);
        }
      })
      .catch(() => {
        if (!mountedRef.current || opSeqRef.current !== verifyOp) return;
        onShareUnknownRef.current?.(pageId);
      });
  }, [applyLoadedShare, loading, pageId, reloadShare, saving, shareChangeSeq, shareProbeSeq]);

  const handleClose = useCallback(() => {
    if (saving) return;
    onClose();
  }, [onClose, saving]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, saving]);

  const fullShareUrl = useMemo(() => {
    if (!share) return '';
    if (typeof window === 'undefined') return share.sharePath;
    return `${window.location.origin}${share.sharePath}`;
  }, [share]);

  const isExpired = Boolean(share?.expiresAt !== null && share && share.expiresAt <= Date.now());
  const needsNewExpiryForRegenerate = isExpired && expiryOption === 'keep';

  const resolveExpiresAtForSave = (): number | null | undefined => {
    if (expiryOption === 'keep') {
      return share ? share.expiresAt : null;
    }
    if (expiryOption === 'never') {
      return null;
    }
    return Date.now() + EXPIRY_DURATIONS_MS[expiryOption];
  };

  const reconcileOnWriteFailure = async (err: unknown, fallbackKey: string) => {
    if (err instanceof ApiError && err.code === 'SHARE_CONFLICT') {
      setRemoteChangedNotice(true);
      onToast(getErrorMessage(err));
      return;
    }
    onToast(getErrorMessage(err, fallbackKey));
    if (err instanceof ApiError && err.status === 400) {
      return;
    }
    const reconcileOp = ++opSeqRef.current;
    try {
      const latest = await sharesApi.get(pageId);
      if (!mountedRef.current || opSeqRef.current !== reconcileOp) return;
      applyLoadedShare(latest.share);
    } catch {
      if (!mountedRef.current || opSeqRef.current !== reconcileOp) return;
      onShareUnknownRef.current?.(pageId);
    }
  };

  const handleCopyLink = async (urlToCopy = fullShareUrl) => {
    if (!urlToCopy) return;
    const ok = await copyTextToClipboard(urlToCopy);
    if (!mountedRef.current) return;
    if (ok) {
      setCopied(true);
      onToast(t('workspace:share.linkCopied'));
      window.setTimeout(() => {
        if (mountedRef.current) setCopied(false);
      }, 1800);
    } else {
      onToast(t('workspace:share.copyFailed'));
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || draftUnsavedWarning || isExpired) return;

    if (passwordAction === 'set' && passwordInput.length < 4) {
      onToast(t('workspace:share.passwordTooShort'));
      return;
    }

    const payload: UpsertPageSharePayload = {
      passwordMode: passwordAction,
      allowAttachments,
      expiresAt: resolveExpiresAtForSave(),
      expectedShareId: share?.id ?? null,
      expectedUpdatedAt: share?.updatedAt ?? null,
      ...(passwordAction === 'set' ? { password: passwordInput } : {}),
    };

    const wasUnshared = !share;
    const myOp = ++opSeqRef.current;
    setSaving(true);
    try {
      const res = await sharesApi.upsert(pageId, payload);
      if (!mountedRef.current || opSeqRef.current !== myOp) return;
      applyLoadedShare(res.share);
      if (wasUnshared && typeof window !== 'undefined') {
        const createdUrl = `${window.location.origin}${res.share.sharePath}`;
        const copiedOk = await copyTextToClipboard(createdUrl);
        if (!mountedRef.current || opSeqRef.current !== myOp) return;
        onToast(copiedOk ? t('workspace:share.createdAndCopied') : t('workspace:share.created'));
      } else {
        onToast(t('workspace:share.settingsSaved'));
      }
    } catch (err) {
      if (!mountedRef.current || opSeqRef.current !== myOp) return;
      await reconcileOnWriteFailure(err, 'workspace:share.saveFailed');
    } finally {
      if (mountedRef.current && opSeqRef.current === myOp) {
        setSaving(false);
      }
    }
  };

  const handleRegenerate = async () => {
    if (saving || draftUnsavedWarning || needsNewExpiryForRegenerate || !share) return;
    if (passwordAction === 'set' && passwordInput.length < 4) {
      onToast(t('workspace:share.passwordTooShort'));
      return;
    }

    const myOp = ++opSeqRef.current;
    setSaving(true);
    try {
      const res = await sharesApi.regenerate(pageId, {
        passwordMode: passwordAction,
        allowAttachments,
        expiresAt: resolveExpiresAtForSave(),
        expectedShareId: share.id,
        expectedUpdatedAt: share.updatedAt,
        ...(passwordAction === 'set' ? { password: passwordInput } : {}),
      });
      if (!mountedRef.current || opSeqRef.current !== myOp) return;
      applyLoadedShare(res.share);
      if (typeof window !== 'undefined') {
        const nextUrl = `${window.location.origin}${res.share.sharePath}`;
        const copiedOk = await copyTextToClipboard(nextUrl);
        if (!mountedRef.current || opSeqRef.current !== myOp) return;
        onToast(copiedOk ? t('workspace:share.regeneratedAndCopied') : t('workspace:share.regenerated'));
      }
    } catch (err) {
      if (!mountedRef.current || opSeqRef.current !== myOp) return;
      await reconcileOnWriteFailure(err, 'workspace:share.saveFailed');
    } finally {
      if (mountedRef.current && opSeqRef.current === myOp) {
        setSaving(false);
      }
    }
  };

  const handleRevoke = async () => {
    if (saving || !share) return;
    const myOp = ++opSeqRef.current;
    setSaving(true);
    try {
      await sharesApi.revoke(pageId, {
        expectedShareId: share.id,
        expectedUpdatedAt: share.updatedAt,
      });
      if (!mountedRef.current || opSeqRef.current !== myOp) return;
      applyLoadedShare(null);
      onToast(t('workspace:share.revoked'));
      onClose();
    } catch (err) {
      if (!mountedRef.current || opSeqRef.current !== myOp) return;
      await reconcileOnWriteFailure(err, 'workspace:share.revokeFailed');
    } finally {
      if (mountedRef.current && opSeqRef.current === myOp) {
        setSaving(false);
      }
    }
  };

  return (
    <div
      onClick={handleClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(10, 15, 35, 0.45)', backdropFilter: 'blur(8px)' }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="crystal-card w-full max-w-lg rounded-3xl max-h-[90dvh] flex flex-col animate-crystal"
      >
        {/* Fixed Modal Header */}
        <div
          className="px-6 pt-5 pb-4 flex items-start justify-between gap-3 shrink-0"
          style={{ borderBottom: '1px solid var(--border-soft)' }}
        >
          <div className="min-w-0">
            <h3 className="text-base font-extrabold flex items-center gap-2">
              <Share2 className="w-4 h-4 shrink-0" style={{ color: 'var(--brand)' }} />
              <span>{t('workspace:share.modalTitle')}</span>
            </h3>
            <p className="text-xs mt-1 truncate" style={{ color: 'var(--text-muted)' }}>
              {pageTitle || t('workspace:page.untitled')}
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={handleClose}
            aria-label={t('common:actions.close')}
            className="w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
            style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
          >
            ✕
          </button>
        </div>

        {/* Scrollable Modal Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
          {draftUnsavedWarning && (
            <div
              className="p-3.5 rounded-2xl text-xs leading-relaxed"
              style={{
                background: 'rgba(244, 63, 94, 0.10)',
                border: '1px solid rgba(244, 63, 94, 0.28)',
                color: 'var(--text-primary)',
              }}
            >
              {t('workspace:share.draftUnsavedWarning')}
            </div>
          )}

          {remoteChangedNotice && (
            <div
              className="p-3.5 rounded-2xl flex items-center justify-between gap-3 text-xs"
              style={{
                background: 'rgba(245, 158, 11, 0.12)',
                border: '1px solid rgba(245, 158, 11, 0.32)',
                color: 'var(--text-primary)',
              }}
            >
              <span>{t('workspace:share.remoteChangedNotice')}</span>
              <button
                type="button"
                disabled={saving}
                onClick={() => void reloadShare()}
                className="min-h-9 px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 cursor-pointer disabled:opacity-45"
                style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
              >
                {t('workspace:share.reloadLatestButton')}
              </button>
            </div>
          )}

          {loading ? (
            <div className="py-8 text-center text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              {t('common:actions.loading')}
            </div>
          ) : loadError ? (
            <div
              className="p-4 rounded-2xl text-xs text-rose-500"
              style={{ background: 'rgba(244, 63, 94, 0.08)', border: '1px solid rgba(244, 63, 94, 0.25)' }}
            >
              {getErrorMessage(loadError, 'workspace:share.loadFailed')}
            </div>
          ) : (
            <form onSubmit={handleSave} className="space-y-4">
              {/* Active Link Box */}
              {share ? (
                <div
                  className="p-3.5 rounded-2xl space-y-2.5"
                  style={{ background: 'var(--glass-subtle)', border: '1px solid var(--border-soft)' }}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                      <Link2 className="w-3.5 h-3.5" style={{ color: 'var(--brand)' }} />
                      {t('workspace:share.activeLinkLabel')}
                    </span>
                    {isExpired ? (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-500/15 text-rose-500">
                        {t('workspace:share.expiredBadge')}
                      </span>
                    ) : (
                      <span
                        className="px-2 py-0.5 rounded-full text-[11px] font-semibold"
                        style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                      >
                        {t('workspace:share.activeBadge')}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={fullShareUrl}
                      onFocus={(e) => e.currentTarget.select()}
                      className="flex-1 min-w-0 min-h-9 px-3 py-2 rounded-xl text-[16px] md:text-xs font-mono-num outline-none"
                      style={{
                        background: 'var(--glass-input)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => void handleCopyLink()}
                      className="min-h-9 px-3 py-2 rounded-xl text-xs font-bold cursor-pointer inline-flex items-center gap-1.5 shrink-0"
                      style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                    >
                      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copied ? t('workspace:share.copiedButton') : t('common:actions.copy')}</span>
                    </button>
                  </div>

                  {share.expiresAt !== null && (
                    <p className="text-[11px] font-mono-num" style={{ color: 'var(--text-muted)' }}>
                      {isExpired
                        ? t('workspace:share.expiredAtText', { time: formatDateTime(share.expiresAt) })
                        : t('workspace:share.expiresAtText', { time: formatDateTime(share.expiresAt) })}
                    </p>
                  )}
                </div>
              ) : (
                <div
                  className="p-3.5 rounded-2xl text-xs leading-relaxed"
                  style={{
                    background: 'var(--glass-subtle)',
                    border: '1px solid var(--border-soft)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {t('workspace:share.introDescription')}
                </div>
              )}

              {/* Password Protection */}
              <div
                className="p-3.5 rounded-2xl space-y-2.5"
                style={{ background: 'var(--glass-subtle)', border: '1px solid var(--border-soft)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5" style={{ color: 'var(--brand)' }} />
                    <span>{t('workspace:share.passwordLabel')}</span>
                  </span>
                  {share?.hasPassword && (
                    <span
                      className="px-2 py-0.5 rounded-full text-[11px] font-semibold"
                      style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                    >
                      {t('workspace:share.passwordProtectedBadge')}
                    </span>
                  )}
                </div>

                {share?.hasPassword ? (
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ['keep', t('workspace:share.passwordKeep')],
                        ['set', t('workspace:share.passwordChange')],
                        ['clear', t('workspace:share.passwordClear')],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setPasswordAction(mode)}
                        className="min-h-9 py-1.5 px-2 rounded-xl text-xs font-semibold cursor-pointer transition-colors"
                        style={{
                          background:
                            passwordAction === mode ? 'var(--brand-soft)' : 'var(--glass-canvas)',
                          border: `1px solid ${passwordAction === mode ? 'var(--brand)' : 'var(--border-soft)'}`,
                          color: passwordAction === mode ? 'var(--brand)' : 'var(--text-secondary)',
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <label className="min-h-9 flex items-center justify-between gap-2 text-xs cursor-pointer">
                    <span style={{ color: 'var(--text-secondary)' }}>
                      {t('workspace:share.passwordEnableToggle')}
                    </span>
                    <input
                      type="checkbox"
                      checked={passwordAction === 'set'}
                      onChange={(e) => setPasswordAction(e.target.checked ? 'set' : 'clear')}
                      className="w-5 h-5 accent-indigo-500 cursor-pointer"
                    />
                  </label>
                )}

                {passwordAction === 'set' && (
                  <input
                    type="password"
                    minLength={4}
                    maxLength={64}
                    required
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder={t('workspace:share.passwordPlaceholder')}
                    className="w-full min-h-9 px-3.5 py-2 rounded-xl text-[16px] md:text-xs outline-none"
                    style={{
                      background: 'var(--glass-input)',
                      border: '1px solid var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  />
                )}
              </div>

              {/* Expiration */}
              <div
                className="p-3.5 rounded-2xl space-y-2"
                style={{ background: 'var(--glass-subtle)', border: '1px solid var(--border-soft)' }}
              >
                <div className="text-xs font-bold">{t('workspace:share.expiryLabel')}</div>
                <div className="flex flex-wrap gap-1.5">
                  {share?.expiresAt !== null && share !== null && (
                    <button
                      type="button"
                      onClick={() => setExpiryOption('keep')}
                      className="min-h-9 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
                      style={{
                        background:
                          expiryOption === 'keep' ? 'var(--brand-soft)' : 'var(--glass-canvas)',
                        border: `1px solid ${expiryOption === 'keep' ? 'var(--brand)' : 'var(--border-soft)'}`,
                        color: expiryOption === 'keep' ? 'var(--brand)' : 'var(--text-secondary)',
                      }}
                    >
                      {t('workspace:share.expiryKeep')}
                    </button>
                  )}
                  {(
                    [
                      ['never', t('workspace:share.expiryNever')],
                      ['1d', t('workspace:share.expiry1d')],
                      ['7d', t('workspace:share.expiry7d')],
                      ['30d', t('workspace:share.expiry30d')],
                    ] as const
                  ).map(([opt, label]) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setExpiryOption(opt)}
                      className="min-h-9 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
                      style={{
                        background:
                          expiryOption === opt ? 'var(--brand-soft)' : 'var(--glass-canvas)',
                        border: `1px solid ${expiryOption === opt ? 'var(--brand)' : 'var(--border-soft)'}`,
                        color: expiryOption === opt ? 'var(--brand)' : 'var(--text-secondary)',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Allow Attachment Downloads */}
              <label
                className="p-3.5 rounded-2xl flex items-center justify-between gap-3 cursor-pointer"
                style={{ background: 'var(--glass-subtle)', border: '1px solid var(--border-soft)' }}
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold flex items-center gap-1.5">
                    <Paperclip className="w-3.5 h-3.5" style={{ color: 'var(--brand)' }} />
                    <span>{t('workspace:share.allowAttachmentsLabel')}</span>
                  </div>
                  <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {t('workspace:share.allowAttachmentsHint')}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={allowAttachments}
                  onChange={(e) => setAllowAttachments(e.target.checked)}
                  className="w-5 h-5 accent-indigo-500 cursor-pointer shrink-0"
                />
              </label>

              {/* Primary Actions */}
              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleClose}
                  className="min-h-9 px-4 py-2 rounded-2xl text-xs font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
                >
                  {t('common:actions.cancel')}
                </button>
                {!isExpired && (
                  <button
                    type="submit"
                    disabled={saving || draftUnsavedWarning}
                    className="btn-crystal min-h-9 px-4 py-2 rounded-2xl text-xs font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {saving
                      ? t('common:actions.saving')
                      : share
                        ? t('workspace:share.saveButton')
                        : t('workspace:share.createButton')}
                  </button>
                )}
              </div>

              {/* Regenerate & Revoke Controls */}
              {share && (
                <div
                  className="pt-3 space-y-2"
                  style={{ borderTop: '1px solid var(--border-soft)' }}
                >
                  {needsNewExpiryForRegenerate && (
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {t('workspace:share.expiredRegenerateHint')}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {confirmRegenerate ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={saving || draftUnsavedWarning || needsNewExpiryForRegenerate}
                          onClick={() => void handleRegenerate()}
                          className="min-h-9 px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
                          style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                        >
                          {t('workspace:share.confirmRegenerate')}
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => setConfirmRegenerate(false)}
                          className="min-h-9 px-2 text-xs cursor-pointer disabled:opacity-45"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {t('common:actions.cancel')}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={saving || draftUnsavedWarning || needsNewExpiryForRegenerate}
                        onClick={() => {
                          setConfirmRevoke(false);
                          setConfirmRegenerate(true);
                        }}
                        className="min-h-9 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                        style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>{t('workspace:share.regenerateButton')}</span>
                      </button>
                    )}

                    {confirmRevoke ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleRevoke()}
                          className="min-h-9 px-3 py-1.5 rounded-xl text-xs font-bold text-rose-500 cursor-pointer"
                          style={{ background: 'rgba(244, 63, 94, 0.12)' }}
                        >
                          {t('workspace:share.confirmRevoke')}
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => setConfirmRevoke(false)}
                          className="min-h-9 px-2 text-xs cursor-pointer disabled:opacity-45"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {t('common:actions.cancel')}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => {
                          setConfirmRegenerate(false);
                          setConfirmRevoke(true);
                        }}
                        className="min-h-9 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-rose-500 cursor-pointer disabled:opacity-45"
                        style={{ background: 'rgba(244, 63, 94, 0.08)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{t('workspace:share.revokeButton')}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
