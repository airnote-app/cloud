import { type FormEvent, type MouseEvent, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LOCALE_OPTIONS, type LocalePreference } from '@shared/locales';
import type { AdminUserItem, AuditLogItem, AuthUser, UserRole } from '@shared/types';
import { adminApi } from '@client/api/client';
import { getActiveLocale } from '@client/i18n';
import { getErrorMessage } from '@client/i18n/errors';
import { formatShortDateTime } from '@client/i18n/format';
import { burstSparkles } from '@client/utils/effects';

interface AdminConsoleModalProps {
  currentUser: AuthUser;
  softGlow: boolean;
  onClose: () => void;
  onToast: (message: string) => void;
}

export function AdminConsoleModal({
  currentUser,
  softGlow,
  onClose,
  onToast,
}: AdminConsoleModalProps) {
  const { t, i18n } = useTranslation(['admin', 'common']);
  const [tab, setTab] = useState<'users' | 'audit'>('users');
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [usersLoading, setUsersLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);

  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('user');
  const [newLocale, setNewLocale] = useState<LocalePreference>(() => getActiveLocale());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const formatTime = (ts: number | null): string => {
    if (!ts) return t('common:time.neverLoggedIn');
    return formatShortDateTime(ts);
  };

  const getAuditActionLabel = (action: string): string => {
    const key = `admin:audit.actions.${action}`;
    return i18n.exists(key) ? String(t(key as never)) : action;
  };

  // One-time temporary password banner
  const [tempCredBanner, setTempCredBanner] = useState<{
    username: string;
    password: string;
    label: string;
  } | null>(null);

  // Audit logs state
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsPage, setLogsPage] = useState(1);
  const [logsLoading, setLogsLoading] = useState(false);
  const PAGE_SIZE = 15;

  const loadUsers = useCallback(async () => {
    setUsersLoading(true);
    try {
      const res = await adminApi.listUsers();
      setUsers(res.users);
    } catch (err) {
      setError(getErrorMessage(err, 'admin:users.errLoadUsers'));
    } finally {
      setUsersLoading(false);
    }
  }, []);

  const loadLogs = useCallback(async (page: number) => {
    setLogsLoading(true);
    try {
      const res = await adminApi.listAuditLogs({ page, pageSize: PAGE_SIZE });
      setLogs(res.items);
      setLogsTotal(res.total);
      setLogsPage(res.page);
    } catch (err) {
      setError(getErrorMessage(err, 'admin:audit.errLoadLogs'));
    } finally {
      setLogsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  useEffect(() => {
    if (tab === 'audit') {
      void loadLogs(logsPage);
    }
  }, [tab, logsPage, loadLogs]);

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await adminApi.createUser({
        username: newUsername.trim(),
        displayName: newDisplayName.trim(),
        role: newRole,
        locale: newLocale,
      });
      setUsers((prev) => [...prev, res.user]);
      setTempCredBanner({
        username: res.user.username,
        password: res.temporaryPassword,
        label: t('admin:users.tempCredCreatedLabel', { name: res.user.displayName }),
      });
      setNewUsername('');
      setNewDisplayName('');
      setNewRole('user');
      setNewLocale(getActiveLocale());
      setShowCreate(false);
      burstSparkles(null, softGlow);
      onToast(t('admin:users.toastCreated', { name: res.user.displayName }));
    } catch (err) {
      setError(getErrorMessage(err, 'admin:users.errCreateUser'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleStatus = async (u: AdminUserItem) => {
    setError(null);
    const nextStatus = u.status === 'active' ? 'disabled' : 'active';
    try {
      const res = await adminApi.updateUserStatus(u.id, nextStatus);
      setUsers((prev) => prev.map((item) => (item.id === u.id ? res.user : item)));
      onToast(
        nextStatus === 'disabled'
          ? t('admin:users.toastDisabled', { name: u.displayName })
          : t('admin:users.toastEnabled', { name: u.displayName }),
      );
    } catch (err) {
      setError(getErrorMessage(err, 'admin:users.errUpdateStatus'));
    }
  };

  const handleResetPassword = async (u: AdminUserItem, evt: MouseEvent) => {
    setError(null);
    try {
      const res = await adminApi.resetPassword(u.id);
      setTempCredBanner({
        username: u.username,
        password: res.temporaryPassword,
        label: t('admin:users.tempCredResetLabel', { name: u.displayName }),
      });
      setUsers((prev) =>
        prev.map((item) => (item.id === u.id ? { ...item, mustChangePassword: true } : item)),
      );
      burstSparkles(evt, softGlow);
      onToast(t('admin:users.toastResetPassword', { name: u.displayName }));
    } catch (err) {
      setError(getErrorMessage(err, 'admin:users.errResetPassword'));
    }
  };

  const handleReset2fa = async (u: AdminUserItem) => {
    setError(null);
    try {
      const res = await adminApi.reset2fa(u.id);
      setUsers((prev) => prev.map((item) => (item.id === u.id ? res.user : item)));
      onToast(t('admin:users.toastReset2fa', { name: u.displayName }));
    } catch (err) {
      setError(getErrorMessage(err, 'admin:users.errReset2fa'));
    }
  };

  const copyTempCred = async (evt: MouseEvent) => {
    if (!tempCredBanner) return;
    try {
      await navigator.clipboard.writeText(
        t('admin:users.tempCredClipboard', {
          username: tempCredBanner.username,
          password: tempCredBanner.password,
        }),
      );
      burstSparkles(evt, softGlow);
      onToast(t('admin:users.toastCopiedCred'));
    } catch {
      onToast(t('admin:users.toastCopyFailed'));
    }
  };

  const totalPages = Math.max(1, Math.ceil(logsTotal / PAGE_SIZE));

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(10, 15, 35, 0.45)', backdropFilter: 'blur(8px)' }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="crystal-card w-full max-w-2xl max-h-[88dvh] flex flex-col rounded-3xl overflow-hidden animate-crystal"
      >
        {/* Header */}
        <div
          className="px-6 py-4 flex items-center justify-between gap-3 shrink-0"
          style={{ borderBottom: '1px solid var(--border-soft)' }}
        >
          <div className="min-w-0">
            <h3 className="text-base font-extrabold truncate">{t('admin:console.title')}</h3>
            <p className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
              {t('admin:console.subtitle')}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {tab === 'users' && (
              <button
                type="button"
                onClick={() => {
                  setShowCreate((prev) => {
                    const next = !prev;
                    if (next) setNewLocale(getActiveLocale());
                    return next;
                  });
                  setError(null);
                }}
                className="btn-crystal px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer"
              >
                {showCreate ? t('admin:users.collapseForm') : t('admin:users.createToggle')}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common:actions.close')}
              className="w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer"
              style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
            >
              ✕
            </button>
          </div>
        </div>

        {/* Tab Bar */}
        <div
          className="px-6 py-2.5 flex items-center gap-2 shrink-0"
          style={{ borderBottom: '1px solid var(--border-soft)' }}
        >
          <button
            type="button"
            onClick={() => setTab('users')}
            className="px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors"
            style={{
              background: tab === 'users' ? 'var(--brand-soft)' : 'transparent',
              color: tab === 'users' ? 'var(--brand)' : 'var(--text-secondary)',
            }}
          >
            {t('admin:console.tabUsers', { count: users.length })}
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('audit');
              setLogsPage(1);
            }}
            className="px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors"
            style={{
              background: tab === 'audit' ? 'var(--brand-soft)' : 'transparent',
              color: tab === 'audit' ? 'var(--brand)' : 'var(--text-secondary)',
            }}
          >
            {t('admin:console.tabAudit')}
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {error && (
            <div
              className="px-3.5 py-2.5 rounded-2xl text-xs font-medium"
              style={{
                background: 'rgba(244, 63, 94, 0.12)',
                border: '1px solid rgba(244, 63, 94, 0.30)',
                color: '#f43f5e',
              }}
            >
              {error}
            </div>
          )}

          {tempCredBanner && (
            <div
              className="p-4 rounded-2xl space-y-2 animate-crystal"
              style={{
                background: 'rgba(16, 185, 129, 0.10)',
                border: '1px solid rgba(16, 185, 129, 0.30)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-emerald-500">
                  {t('admin:users.tempCredHeader', { label: tempCredBanner.label })}
                </span>
                <button
                  type="button"
                  onClick={() => setTempCredBanner(null)}
                  className="text-xs cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  ✕
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-mono-num text-xs space-y-0.5">
                  <div>
                    <span style={{ color: 'var(--text-muted)' }}>{t('admin:users.tempCredAccountLabel')}</span>
                    <strong>{tempCredBanner.username}</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--text-muted)' }}>{t('admin:users.tempCredPasswordLabel')}</span>
                    <strong className="select-all">{tempCredBanner.password}</strong>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={copyTempCred}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer"
                  style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                >
                  {t('admin:users.tempCredCopyButton')}
                </button>
              </div>
            </div>
          )}

          {tab === 'users' ? (
            <>
              {showCreate && (
                <form
                  onSubmit={handleCreateUser}
                  className="p-4 rounded-2xl space-y-3 animate-crystal"
                  style={{
                    background: 'var(--callout-bg)',
                    border: '1px solid var(--callout-border)',
                  }}
                >
                  <div className="text-xs font-bold">{t('admin:users.createTitle')}</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      required
                      value={newDisplayName}
                      onChange={(e) => setNewDisplayName(e.target.value)}
                      placeholder={t('admin:users.displayNamePlaceholder')}
                      className="px-3.5 py-2 rounded-xl text-[16px] sm:text-xs outline-none"
                      style={{
                        background: 'var(--glass-input)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <input
                      type="text"
                      required
                      value={newUsername}
                      onChange={(e) => setNewUsername(e.target.value)}
                      placeholder={t('admin:users.usernamePlaceholder')}
                      className="px-3.5 py-2 rounded-xl text-[16px] sm:text-xs outline-none"
                      style={{
                        background: 'var(--glass-input)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <select
                      value={newRole}
                      onChange={(e) => setNewRole(e.target.value as UserRole)}
                      className="px-3.5 py-2 rounded-xl text-[16px] sm:text-xs outline-none"
                      style={{
                        background: 'var(--glass-input)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <option value="user">{t('admin:users.roleMember')}</option>
                      <option value="admin">{t('admin:users.roleAdmin')}</option>
                    </select>
                    <select
                      value={newLocale ?? ''}
                      onChange={(e) =>
                        setNewLocale((e.target.value || null) as LocalePreference)
                      }
                      className="px-3.5 py-2 rounded-xl text-[16px] sm:text-xs outline-none"
                      style={{
                        background: 'var(--glass-input)',
                        border: '1px solid var(--border-strong)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <option value="">{t('admin:users.localeFollowBrowser')}</option>
                      {LOCALE_OPTIONS.map((opt) => (
                        <option key={opt.code} value={opt.code}>
                          {opt.nativeName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCreate(false)}
                      className="px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
                      style={{ background: 'var(--glass-subtle)', color: 'var(--text-secondary)' }}
                    >
                      {t('common:actions.cancel')}
                    </button>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="btn-crystal px-4 py-1.5 rounded-xl text-xs font-bold cursor-pointer"
                    >
                      {submitting ? t('admin:users.creating') : t('admin:users.confirmCreate')}
                    </button>
                  </div>
                </form>
              )}

              {usersLoading ? (
                <div className="py-12 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('admin:users.loading')}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {users.map((u) => {
                    const isSelf = u.id === currentUser.id;
                    return (
                      <div
                        key={u.id}
                        className="p-3.5 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        style={{
                          background: 'var(--glass-subtle)',
                          border: '1px solid var(--border-soft)',
                        }}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-9 h-9 rounded-xl btn-crystal flex items-center justify-center text-xs font-bold shrink-0">
                            {u.displayName.slice(0, 1)}
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-bold truncate">{u.displayName}</span>
                              {u.role === 'admin' && (
                                <span
                                  className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                                  style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                                >
                                  {t('admin:users.badgeAdmin')}
                                </span>
                              )}
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                                style={{
                                  background: u.totpEnabled
                                    ? 'rgba(16, 185, 129, 0.14)'
                                    : 'var(--glass-hover)',
                                  color: u.totpEnabled ? '#10b981' : 'var(--text-muted)',
                                }}
                              >
                                {u.totpEnabled ? t('admin:users.badge2faOn') : t('admin:users.badge2faOff')}
                              </span>
                              {u.status === 'disabled' && (
                                <span
                                  className="px-1.5 py-0.5 rounded text-[10px] font-semibold text-rose-500"
                                  style={{ background: 'rgba(244, 63, 94, 0.12)' }}
                                >
                                  {t('admin:users.badgeDisabled')}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono-num truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                              {t('admin:users.lastLogin', {
                                username: u.username,
                                time: formatTime(u.lastLoginAt),
                              })}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => handleResetPassword(u, e)}
                            className="px-2.5 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer"
                            style={{ background: 'var(--glass-input)', border: '1px solid var(--border-soft)', color: 'var(--text-secondary)' }}
                          >
                            {t('admin:users.resetPassword')}
                          </button>
                          {u.totpEnabled && (
                            <button
                              type="button"
                              onClick={() => handleReset2fa(u)}
                              className="px-2.5 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer"
                              style={{ background: 'rgba(245, 158, 11, 0.12)', color: '#d97706' }}
                            >
                              {t('admin:users.reset2fa')}
                            </button>
                          )}
                          {!isSelf && (
                            <button
                              type="button"
                              onClick={() => handleToggleStatus(u)}
                              className="px-2.5 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer"
                              style={{
                                background:
                                  u.status === 'active'
                                    ? 'rgba(244, 63, 94, 0.10)'
                                    : 'rgba(16, 185, 129, 0.12)',
                                color: u.status === 'active' ? '#f43f5e' : '#10b981',
                              }}
                            >
                              {u.status === 'active' ? t('admin:users.disable') : t('admin:users.enable')}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <>
              {logsLoading ? (
                <div className="py-12 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('admin:audit.loading')}
                </div>
              ) : logs.length === 0 ? (
                <div className="py-12 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t('admin:audit.empty')}
                </div>
              ) : (
                <div className="space-y-2">
                  {logs.map((item) => (
                    <div
                      key={item.id}
                      className="p-3 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                      style={{
                        background: 'var(--glass-subtle)',
                        border: '1px solid var(--border-soft)',
                      }}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold" style={{ color: 'var(--text-primary)' }}>
                            {getAuditActionLabel(item.action)}
                          </span>
                          <span
                            className="font-mono-num text-[10px] px-1.5 py-0.5 rounded"
                            style={{ background: 'var(--glass-input)', color: 'var(--text-muted)' }}
                          >
                            {item.action}
                          </span>
                        </div>
                        <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-secondary)' }}>
                          {t('admin:audit.actorLabel')}
                          {item.actorDisplayName
                            ? `${item.actorDisplayName} (${item.actorUsername})`
                            : t('admin:audit.actorSystem')}
                          {item.targetInfo ? ` · ${item.targetInfo}` : ''}
                        </div>
                      </div>
                      <div className="font-mono-num text-[11px] shrink-0 sm:text-right" style={{ color: 'var(--text-muted)' }}>
                        <div>{formatTime(item.createdAt)}</div>
                        <div>IP: {item.ipAddress || '-'}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {logsTotal > PAGE_SIZE && (
                <div className="flex items-center justify-between pt-2 text-xs">
                  <span style={{ color: 'var(--text-muted)' }}>
                    {t('admin:audit.pagination', { total: logsTotal, page: logsPage, totalPages })}
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={logsPage <= 1}
                      onClick={() => setLogsPage((p) => Math.max(1, p - 1))}
                      className="px-3 py-1 rounded-xl font-semibold cursor-pointer disabled:opacity-40"
                      style={{ background: 'var(--glass-subtle)' }}
                    >
                      {t('admin:audit.prevPage')}
                    </button>
                    <button
                      type="button"
                      disabled={logsPage >= totalPages}
                      onClick={() => setLogsPage((p) => Math.min(totalPages, p + 1))}
                      className="px-3 py-1 rounded-xl font-semibold cursor-pointer disabled:opacity-40"
                      style={{ background: 'var(--glass-subtle)' }}
                    >
                      {t('admin:audit.nextPage')}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
