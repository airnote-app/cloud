import {
  type ChangeEvent,
  type FormEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw, Sparkles } from 'lucide-react';
import { LOCALE_OPTIONS, type LocalePreference } from '@shared/locales';
import type {
  AdminUserItem,
  AppVersionManifest,
  AuditLogItem,
  AuthUser,
  BackupVolumesRequiredDetails,
  UserRole,
} from '@shared/types';
import { ApiError, adminApi } from '@client/api/client';
import { getActiveLocale } from '@client/i18n';
import { getErrorMessage } from '@client/i18n/errors';
import { formatShortDateTime } from '@client/i18n/format';
import { BrandLogo } from '@client/components/BrandLogo';
import { SecuritySettingsPanel } from '@client/components/security/SecurityModal';
import { getActiveNotificationUserId, pushAppNotification } from '@client/stores/notifications';
import { burstSparkles } from '@client/utils/effects';
import { downloadBlob } from '@client/utils/markdown';
import type { ResolvedTheme, ThemeMode } from '@client/utils/theme';

type SettingsTab = 'appearance' | 'security' | 'users' | 'audit' | 'data' | 'about';

interface SettingsModalProps {
  currentUser: AuthUser;
  theme: ThemeMode;
  resolvedTheme: ResolvedTheme;
  softGlow: boolean;
  availableUpdate: AppVersionManifest | null;
  checkingUpdate: boolean;
  reloadingApp: boolean;
  onSetTheme: (next: ThemeMode, evt?: MouseEvent) => void;
  onSetSoftGlow: (next: boolean, evt?: MouseEvent) => void;
  onUpdateLocale: (next: LocalePreference) => Promise<void>;
  onUserUpdated: (user: AuthUser) => void;
  onDataImported: () => Promise<void>;
  onRequireRelogin: (message: string) => void;
  onCheckUpdate: () => Promise<void>;
  onRefreshApp: () => void;
  onClose: () => void;
  onToast: (message: string) => void;
}

export function SettingsModal({
  currentUser,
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
  onDataImported,
  onRequireRelogin,
  onCheckUpdate,
  onRefreshApp,
  onClose,
  onToast,
}: SettingsModalProps) {
  const { t } = useTranslation(['settings', 'admin', 'data', 'common', 'notifications']);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const isAdmin = currentUser.role === 'admin';
  const [tab, setTab] = useState<SettingsTab>('appearance');
  const [savingLocale, setSavingLocale] = useState(false);

  const handleSelectLocale = async (next: LocalePreference) => {
    if (savingLocale) return;
    setSavingLocale(true);
    setError(null);
    try {
      await onUpdateLocale(next);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSavingLocale(false);
    }
  };

  // Users tab state
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('user');
  const [newLocale, setNewLocale] = useState<LocalePreference>(() => getActiveLocale());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteConfirmUser, setDeleteConfirmUser] = useState<AdminUserItem | null>(null);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);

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

  // Data Export/Import state
  const [exporting, setExporting] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  // 多选分卷备份时，除第 1 卷（数据卷）外的附件分卷，按文件名顺序依次导入
  const [importExtraFiles, setImportExtraFiles] = useState<File[]>([]);
  const [importMode, setImportMode] = useState<'merge' | 'overwrite' | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [newAdminUsername, setNewAdminUsername] = useState('');
  const [newAdminDisplayName, setNewAdminDisplayName] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [newAdminPasswordConfirm, setNewAdminPasswordConfirm] = useState('');
  const [importing, setImporting] = useState(false);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    setUsersLoading(true);
    try {
      const res = await adminApi.listUsers();
      setUsers(res.users);
    } catch (err) {
      setError(getErrorMessage(err, t('admin:users.errLoadUsers')));
    } finally {
      setUsersLoading(false);
    }
  }, [isAdmin, t]);

  const loadLogs = useCallback(
    async (page: number) => {
      if (!isAdmin) return;
      setLogsLoading(true);
      try {
        const res = await adminApi.listAuditLogs({ page, pageSize: PAGE_SIZE });
        setLogs(res.items);
        setLogsTotal(res.total);
        setLogsPage(res.page);
      } catch (err) {
        setError(getErrorMessage(err, t('admin:audit.errLoadLogs')));
      } finally {
        setLogsLoading(false);
      }
    },
    [isAdmin, t],
  );

  useEffect(() => {
    if (isAdmin && tab === 'users') {
      void loadUsers();
    }
  }, [isAdmin, tab, loadUsers]);

  useEffect(() => {
    if (isAdmin && tab === 'audit') {
      void loadLogs(logsPage);
    }
  }, [isAdmin, tab, logsPage, loadLogs]);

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
      setError(getErrorMessage(err, t('admin:users.errCreateUser')));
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
      setError(getErrorMessage(err, t('admin:users.errUpdateStatus')));
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (!deleteConfirmUser) return;
    const target = deleteConfirmUser;
    setError(null);
    setDeletingUserId(target.id);
    try {
      await adminApi.deleteUser(target.id);
      setUsers((prev) => prev.filter((item) => item.id !== target.id));
      setDeleteConfirmUser(null);
      onToast(t('admin:users.toastDeleted', { name: target.displayName }));
    } catch (err) {
      setError(getErrorMessage(err, t('admin:users.errDeleteUser')));
    } finally {
      setDeletingUserId(null);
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
      setError(getErrorMessage(err, t('admin:users.errResetPassword')));
    }
  };

  const handleReset2fa = async (u: AdminUserItem) => {
    setError(null);
    try {
      const res = await adminApi.reset2fa(u.id);
      setUsers((prev) => prev.map((item) => (item.id === u.id ? res.user : item)));
      onToast(t('admin:users.toastReset2fa', { name: u.displayName }));
    } catch (err) {
      setError(getErrorMessage(err, t('admin:users.errReset2fa')));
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

  const exportVolumes = async (totalVolumes: number, splitMb?: number) => {
    const expectedUserId = currentUser.id;
    for (let index = 1; index <= totalVolumes; index += 1) {
      if (!mountedRef.current || getActiveNotificationUserId() !== expectedUserId) return;
      onToast(t('data:export.toastExportingVolume', { index, total: totalVolumes }));
      const { blob, filename } = await adminApi.exportData({ volume: index, splitMb });
      if (!mountedRef.current || getActiveNotificationUserId() !== expectedUserId) return;
      downloadBlob(filename, blob);
    }
    if (!mountedRef.current || getActiveNotificationUserId() !== expectedUserId) return;
    const body = t('data:export.volumesNotificationBody', { total: totalVolumes });
    onToast(t('data:export.toastExportedVolumes', { total: totalVolumes }));
    pushAppNotification({
      title: t('notifications:items.backupExportedVolumesTitle'),
      titleKey: 'notifications:items.backupExportedVolumesTitle',
      body,
      bodyKey: 'data:export.volumesNotificationBody',
      bodyParams: { total: totalVolumes },
      category: 'backup',
      severity: 'success',
      persist: false,
      expectedUserId,
    });
  };

  const handleExportAllData = async (evt: MouseEvent, splitMb?: number) => {
    const expectedUserId = currentUser.id;
    setError(null);
    setExporting(true);
    try {
      try {
        const { blob, filename } = await adminApi.exportData({ splitMb });
        if (!mountedRef.current || getActiveNotificationUserId() !== expectedUserId) return;
        downloadBlob(filename, blob);
        burstSparkles(evt, softGlow);
        onToast(t('data:export.toastExportedSingle', { filename }));
        pushAppNotification({
          title: t('notifications:items.backupExportedTitle'),
          titleKey: 'notifications:items.backupExportedTitle',
          body: filename,
          category: 'backup',
          severity: 'success',
          persist: false,
          expectedUserId,
        });
      } catch (err) {
        const details = err instanceof ApiError ? (err.details as BackupVolumesRequiredDetails | undefined) : undefined;
        if (err instanceof ApiError && err.code === 'BACKUP_VOLUMES_REQUIRED' && details?.totalVolumes) {
          await exportVolumes(details.totalVolumes, splitMb);
          if (mountedRef.current && getActiveNotificationUserId() === expectedUserId) {
            burstSparkles(evt, softGlow);
          }
          return;
        }
        throw err;
      }
    } catch (err) {
      if (!mountedRef.current || getActiveNotificationUserId() !== expectedUserId) return;
      const message = getErrorMessage(err, t('data:export.errExportFailed'));
      setError(message);
      pushAppNotification({
        title: t('notifications:items.backupExportFailedTitle'),
        titleKey: 'notifications:items.backupExportFailedTitle',
        body: message,
        category: 'backup',
        severity: 'critical',
        dedupeKey: 'backup:export',
        persist: false,
        expectedUserId,
      });
    } finally {
      if (mountedRef.current) {
        setExporting(false);
      }
    }
  };

  const handleSelectImportFile = (e: ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const files = Array.from(e.target.files ?? []).sort((a, b) => a.name.localeCompare(b.name));
    setImportFile(files[0] ?? null);
    setImportExtraFiles(files.slice(1));
    setImportMode(null);
    setTotpCode('');
    setUseRecoveryCode(false);
    setNewAdminUsername('');
    setNewAdminDisplayName('');
    setNewAdminPassword('');
    setNewAdminPasswordConfirm('');
  };

  const handleExecuteImport = async (e: FormEvent) => {
    e.preventDefault();
    if (!importFile || !importMode) return;
    setError(null);

    if (importMode === 'overwrite') {
      if (!currentUser.totpEnabled) {
        setError(t('data:import.errNeed2fa'));
        return;
      }
      if (newAdminPassword !== newAdminPasswordConfirm) {
        setError(t('data:import.errPasswordMismatch'));
        return;
      }
    }

    const expectedUserId = currentUser.id;
    const isImportSessionAlive = () =>
      mountedRef.current && getActiveNotificationUserId() === expectedUserId;

    setImporting(true);
    try {
      const res = await adminApi.importData({
        file: importFile,
        mode: importMode,
        ...(importMode === 'overwrite'
          ? {
              totpCode: totpCode.trim(),
              isRecoveryCode: useRecoveryCode,
              newAdminUsername: newAdminUsername.trim(),
              newAdminDisplayName: newAdminDisplayName.trim(),
              newAdminPassword,
            }
          : {}),
      });
      if (!isImportSessionAlive()) return;

      if (res.requiresRelogin) {
        const pending = importExtraFiles.length;
        const pendingText =
          pending > 0 ? t('data:import.overwriteReloginPending', { count: pending }) : '';
        const msg = t('data:import.overwriteReloginMsg', {
          users: res.stats.users,
          pages: res.stats.pages,
          pending: pendingText,
        });
        pushAppNotification({
          title: t('notifications:items.backupOverwriteDoneTitle'),
          titleKey: 'notifications:items.backupOverwriteDoneTitle',
          body: msg,
          category: 'backup',
          severity: 'success',
          persist: false,
          expectedUserId,
        });
        onRequireRelogin(`✦ ${msg}`);
        return;
      }

      let attachmentsRestored = res.mode === 'attachments' ? res.stats.attachments : 0;
      for (let i = 0; i < importExtraFiles.length; i += 1) {
        if (!isImportSessionAlive()) return;
        onToast(
          t('data:import.toastImportingVolume', {
            index: i + 1,
            total: importExtraFiles.length,
          }),
        );
        const part = await adminApi.importData({ file: importExtraFiles[i], mode: 'merge' });
        if (!isImportSessionAlive()) return;
        attachmentsRestored += part.stats.attachments;
      }

      if (!isImportSessionAlive()) return;
      await onDataImported();
      if (!isImportSessionAlive()) return;
      setImportFile(null);
      setImportExtraFiles([]);
      setImportMode(null);
      const summary =
        res.mode === 'attachments'
          ? t('data:import.summaryAttachmentsOnly', { attachments: attachmentsRestored })
          : t('data:import.summaryMerged', {
              users: res.stats.users,
              notebooks: res.stats.notebooks,
              pages: res.stats.pages,
              extra:
                attachmentsRestored > 0
                  ? t('data:import.summaryExtraAttachments', { attachments: attachmentsRestored })
                  : '',
            });
      onToast(t('data:import.toastMergeDone', { summary }));
      pushAppNotification({
        title: t('notifications:items.backupMergeDoneTitle'),
        titleKey: 'notifications:items.backupMergeDoneTitle',
        body: summary,
        category: 'backup',
        severity: 'success',
        persist: false,
        expectedUserId: currentUser.id,
      });
    } catch (err) {
      if (!mountedRef.current || getActiveNotificationUserId() !== currentUser.id) return;
      const message = getErrorMessage(err, t('data:import.errImportFailed'));
      setError(message);
      pushAppNotification({
        title: t('notifications:items.backupImportFailedTitle'),
        titleKey: 'notifications:items.backupImportFailedTitle',
        body: message,
        category: 'backup',
        severity: 'critical',
        dedupeKey: 'backup:import',
        persist: false,
        expectedUserId: currentUser.id,
      });
    } finally {
      if (mountedRef.current) {
        setImporting(false);
      }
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
            <h3 className="text-base font-extrabold truncate">{t('settings:title')}</h3>
            <p className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
              {isAdmin ? t('settings:subtitleAdmin') : t('settings:subtitleUser')}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {isAdmin && tab === 'users' && (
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
          className="px-6 py-2.5 flex flex-wrap items-center gap-1.5 shrink-0"
          style={{ borderBottom: '1px solid var(--border-soft)' }}
        >
          <button
            type="button"
            onClick={() => {
              setTab('appearance');
              setError(null);
            }}
            className="px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors"
            style={{
              background: tab === 'appearance' ? 'var(--brand-soft)' : 'transparent',
              color: tab === 'appearance' ? 'var(--brand)' : 'var(--text-secondary)',
            }}
          >
            {t('settings:tabs.appearance')}
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('security');
              setError(null);
            }}
            className="px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors"
            style={{
              background: tab === 'security' ? 'var(--brand-soft)' : 'transparent',
              color: tab === 'security' ? 'var(--brand)' : 'var(--text-secondary)',
            }}
          >
            {t('settings:tabs.security')}
          </button>
          {isAdmin && (
            <>
              <button
                type="button"
                onClick={() => {
                  setTab('users');
                  setError(null);
                }}
                className="px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors"
                style={{
                  background: tab === 'users' ? 'var(--brand-soft)' : 'transparent',
                  color: tab === 'users' ? 'var(--brand)' : 'var(--text-secondary)',
                }}
              >
                {users.length > 0
                  ? t('settings:tabs.usersCount', { count: users.length })
                  : t('settings:tabs.users')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('audit');
                  setLogsPage(1);
                  setError(null);
                }}
                className="px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors"
                style={{
                  background: tab === 'audit' ? 'var(--brand-soft)' : 'transparent',
                  color: tab === 'audit' ? 'var(--brand)' : 'var(--text-secondary)',
                }}
              >
                {t('settings:tabs.audit')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('data');
                  setError(null);
                }}
                className="px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors"
                style={{
                  background: tab === 'data' ? 'var(--brand-soft)' : 'transparent',
                  color: tab === 'data' ? 'var(--brand)' : 'var(--text-secondary)',
                }}
              >
                {t('settings:tabs.data')}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              setTab('about');
              setError(null);
            }}
            className="px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition-colors"
            style={{
              background: tab === 'about' ? 'var(--brand-soft)' : 'transparent',
              color: tab === 'about' ? 'var(--brand)' : 'var(--text-secondary)',
            }}
          >
            {t('settings:tabs.about')}
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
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

          {/* ==================== Tab 1: 外观设置 ==================== */}
          {tab === 'appearance' && (
            <div className="space-y-4">
              {/* Theme Switch */}
              <div
                className="p-4 rounded-2xl space-y-3"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                }}
              >
                <div>
                  <div className="text-sm font-bold">{t('settings:appearance.themeTitle')}</div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {t('settings:appearance.themeDesc')}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <button
                    type="button"
                    onClick={(e) => onSetTheme('light', e)}
                    className="p-3.5 rounded-2xl text-left cursor-pointer transition-all"
                    style={{
                      background: theme === 'light' ? 'var(--brand-soft)' : 'var(--glass-input)',
                      border: `1.5px solid ${theme === 'light' ? 'var(--brand)' : 'var(--border-soft)'}`,
                    }}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-base">💎</span>
                      {theme === 'light' && (
                        <span
                          className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                          style={{ background: 'var(--brand)', color: '#fff' }}
                        >
                          {t('common:status.current')}
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-extrabold">{t('settings:appearance.themeLightTitle')}</div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {t('settings:appearance.themeLightDesc')}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => onSetTheme('dark', e)}
                    className="p-3.5 rounded-2xl text-left cursor-pointer transition-all"
                    style={{
                      background: theme === 'dark' ? 'var(--brand-soft)' : 'var(--glass-input)',
                      border: `1.5px solid ${theme === 'dark' ? 'var(--brand)' : 'var(--border-soft)'}`,
                    }}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-base">🌙</span>
                      {theme === 'dark' && (
                        <span
                          className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                          style={{ background: 'var(--brand)', color: '#fff' }}
                        >
                          {t('common:status.current')}
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-extrabold">{t('settings:appearance.themeDarkTitle')}</div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {t('settings:appearance.themeDarkDesc')}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => onSetTheme('auto', e)}
                    className="p-3.5 rounded-2xl text-left cursor-pointer transition-all"
                    style={{
                      background: theme === 'auto' ? 'var(--brand-soft)' : 'var(--glass-input)',
                      border: `1.5px solid ${theme === 'auto' ? 'var(--brand)' : 'var(--border-soft)'}`,
                    }}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-base">🌗</span>
                      {theme === 'auto' && (
                        <span
                          className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                          style={{ background: 'var(--brand)', color: '#fff' }}
                        >
                          {t('common:status.current')}
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-extrabold">{t('settings:appearance.themeAutoTitle')}</div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {t('settings:appearance.themeAutoDesc', {
                        mode:
                          resolvedTheme === 'dark'
                            ? t('settings:appearance.modeDark')
                            : t('settings:appearance.modeLight'),
                      })}
                    </div>
                  </button>
                </div>
              </div>

              {/* Glow Intensity */}
              <div
                className="p-4 rounded-2xl space-y-3"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                }}
              >
                <div>
                  <div className="text-sm font-bold">{t('settings:appearance.glowTitle')}</div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {t('settings:appearance.glowDesc')}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={(e) => onSetSoftGlow(false, e)}
                    className="p-3.5 rounded-2xl text-left cursor-pointer transition-all"
                    style={{
                      background: !softGlow ? 'var(--brand-soft)' : 'var(--glass-input)',
                      border: `1.5px solid ${!softGlow ? 'var(--brand)' : 'var(--border-soft)'}`,
                    }}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-base">✦</span>
                      {!softGlow && (
                        <span
                          className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                          style={{ background: 'var(--brand)', color: '#fff' }}
                        >
                          {t('common:status.current')}
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-extrabold">{t('settings:appearance.glowVividTitle')}</div>
                    <div className="text-[11px] mt-0.5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                      {t('settings:appearance.glowVividDesc')}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => onSetSoftGlow(true, e)}
                    className="p-3.5 rounded-2xl text-left cursor-pointer transition-all"
                    style={{
                      background: softGlow ? 'var(--brand-soft)' : 'var(--glass-input)',
                      border: `1.5px solid ${softGlow ? 'var(--brand)' : 'var(--border-soft)'}`,
                    }}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-base">🫧</span>
                      {softGlow && (
                        <span
                          className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                          style={{ background: 'var(--brand)', color: '#fff' }}
                        >
                          {t('common:status.current')}
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-extrabold">{t('settings:appearance.glowSoftTitle')}</div>
                    <div className="text-[11px] mt-0.5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                      {t('settings:appearance.glowSoftDesc')}
                    </div>
                  </button>
                </div>
              </div>

              {/* Language */}
              <div
                className="p-4 rounded-2xl space-y-3"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                }}
              >
                <div>
                  <div className="text-sm font-bold">{t('settings:appearance.languageTitle')}</div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {t('settings:appearance.languageDesc')}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <button
                    type="button"
                    disabled={savingLocale}
                    onClick={() => void handleSelectLocale(null)}
                    className="p-3.5 rounded-2xl text-left cursor-pointer transition-all disabled:opacity-60"
                    style={{
                      background: currentUser.locale === null ? 'var(--brand-soft)' : 'var(--glass-input)',
                      border: `1.5px solid ${currentUser.locale === null ? 'var(--brand)' : 'var(--border-soft)'}`,
                    }}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-base">🌐</span>
                      {currentUser.locale === null && (
                        <span
                          className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                          style={{ background: 'var(--brand)', color: '#fff' }}
                        >
                          {t('common:status.current')}
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-extrabold">{t('common:language.followBrowser')}</div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {t('common:language.followBrowserDesc')}
                    </div>
                  </button>

                  {LOCALE_OPTIONS.map((opt) => {
                    const active = currentUser.locale === opt.code;
                    return (
                      <button
                        key={opt.code}
                        type="button"
                        disabled={savingLocale}
                        onClick={() => void handleSelectLocale(opt.code)}
                        className="p-3.5 rounded-2xl text-left cursor-pointer transition-all disabled:opacity-60"
                        style={{
                          background: active ? 'var(--brand-soft)' : 'var(--glass-input)',
                          border: `1.5px solid ${active ? 'var(--brand)' : 'var(--border-soft)'}`,
                        }}
                      >
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="text-xs font-extrabold px-1.5 py-0.5 rounded-md" style={{ background: 'var(--glass-subtle)' }}>
                            {opt.shortLabel}
                          </span>
                          {active && (
                            <span
                              className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                              style={{ background: 'var(--brand)', color: '#fff' }}
                            >
                              {t('common:status.current')}
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-extrabold" lang={opt.code}>
                          {opt.nativeName}
                        </div>
                        <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {opt.code}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* ==================== Tab 2: 密码与 2FA (All Users) ==================== */}
          {tab === 'security' && (
            <SecuritySettingsPanel
              user={currentUser}
              softGlow={softGlow}
              onUserUpdated={onUserUpdated}
              onToast={onToast}
            />
          )}

          {/* ==================== Tab 3: 用户管理 (Admin Only) ==================== */}
          {isAdmin && tab === 'users' && (
            <>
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
                        <span style={{ color: 'var(--text-muted)' }}>
                          {t('admin:users.tempCredAccountLabel')}
                        </span>
                        <strong>{tempCredBanner.username}</strong>
                      </div>
                      <div>
                        <span style={{ color: 'var(--text-muted)' }}>
                          {t('admin:users.tempCredPasswordLabel')}
                        </span>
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

              {deleteConfirmUser && (
                <div
                  className="p-4 rounded-2xl space-y-3 animate-crystal"
                  style={{
                    background: 'rgba(244, 63, 94, 0.10)',
                    border: '1.5px solid rgba(244, 63, 94, 0.45)',
                  }}
                >
                  <div className="flex items-start gap-2.5">
                    <span className="text-base leading-none mt-0.5">⚠️</span>
                    <div className="space-y-1">
                      <div className="text-xs font-extrabold text-rose-500">
                        {t('admin:users.deleteConfirmTitle', {
                          name: deleteConfirmUser.displayName,
                          username: deleteConfirmUser.username,
                        })}
                      </div>
                      <div className="text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        {t('admin:users.deleteConfirmPrefix')}
                        <strong>{t('admin:users.deleteConfirmStrong1')}</strong>
                        {t('admin:users.deleteConfirmMid')}
                        <strong>{t('admin:users.deleteConfirmStrong2')}</strong>
                        {t('admin:users.deleteConfirmSuffix')}
                      </div>
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      disabled={deletingUserId !== null}
                      onClick={() => setDeleteConfirmUser(null)}
                      className="px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
                      style={{ background: 'var(--glass-input)', color: 'var(--text-secondary)' }}
                    >
                      {t('common:actions.cancel')}
                    </button>
                    <button
                      type="button"
                      disabled={deletingUserId !== null}
                      onClick={() => void handleConfirmDeleteUser()}
                      className="px-4 py-1.5 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-60"
                      style={{ background: '#e11d48' }}
                    >
                      {deletingUserId
                        ? t('admin:users.deleting')
                        : t('admin:users.confirmPermanentDelete')}
                    </button>
                  </div>
                </div>
              )}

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
                                {u.totpEnabled
                                  ? t('admin:users.badge2faOn')
                                  : t('admin:users.badge2faOff')}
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
                            <div
                              className="text-[11px] font-mono-num truncate mt-0.5"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {t('admin:users.lastLogin', {
                                username: u.username,
                                time: u.lastLoginAt
                                  ? formatShortDateTime(u.lastLoginAt)
                                  : t('common:time.neverLoggedIn'),
                              })}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => handleResetPassword(u, e)}
                            className="px-2.5 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer"
                            style={{
                              background: 'var(--glass-input)',
                              border: '1px solid var(--border-soft)',
                              color: 'var(--text-secondary)',
                            }}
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
                            <>
                              <button
                                type="button"
                                onClick={() => handleToggleStatus(u)}
                                className="px-2.5 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer"
                                style={{
                                  background:
                                    u.status === 'active'
                                      ? 'rgba(245, 158, 11, 0.12)'
                                      : 'rgba(16, 185, 129, 0.12)',
                                  color: u.status === 'active' ? '#d97706' : '#10b981',
                                }}
                              >
                                {u.status === 'active'
                                  ? t('admin:users.disable')
                                  : t('admin:users.enable')}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setError(null);
                                  setDeleteConfirmUser(u);
                                }}
                                className="px-2.5 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer"
                                style={{
                                  background: 'rgba(244, 63, 94, 0.12)',
                                  color: '#f43f5e',
                                }}
                              >
                                {t('common:actions.delete')}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* ==================== Tab 3: 安全审计日志 (Admin Only) ==================== */}
          {isAdmin && tab === 'audit' && (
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
                            {t(`admin:audit.actions.${item.action}`, {
                              defaultValue: item.action,
                            })}
                          </span>
                          <span
                            className="font-mono-num text-[10px] px-1.5 py-0.5 rounded"
                            style={{ background: 'var(--glass-input)', color: 'var(--text-muted)' }}
                          >
                            {item.action}
                          </span>
                        </div>
                        <div
                          className="text-[11px] mt-0.5 truncate"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {t('admin:audit.actorLabel')}
                          {item.actorDisplayName
                            ? `${item.actorDisplayName} (${item.actorUsername})`
                            : t('admin:audit.actorSystem')}
                          {item.targetInfo ? ` · ${item.targetInfo}` : ''}
                        </div>
                      </div>
                      <div
                        className="font-mono-num text-[11px] shrink-0 sm:text-right"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <div>{formatShortDateTime(item.createdAt)}</div>
                        <div>IP: {item.ipAddress || '-'}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {logsTotal > PAGE_SIZE && (
                <div className="flex items-center justify-between pt-2 text-xs">
                  <span style={{ color: 'var(--text-muted)' }}>
                    {t('admin:audit.pagination', {
                      total: logsTotal,
                      page: logsPage,
                      totalPages,
                    })}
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

          {/* ==================== Tab 4: 导入/导出 (Admin Only) ==================== */}
          {isAdmin && tab === 'data' && (
            <div className="space-y-4">
              {/* Export Card */}
              <div
                className="p-4 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                }}
              >
                <div className="space-y-1">
                  <div className="text-sm font-bold">{t('data:export.title')}</div>
                  <div className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    {t('data:export.descPrefix')}
                    <code className="font-mono-num">.airnote</code>
                    {t('data:export.descSuffix')}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={exporting}
                  onClick={(e) => void handleExportAllData(e)}
                  className="btn-crystal px-4 py-2 rounded-xl text-xs font-bold cursor-pointer shrink-0"
                >
                  {exporting ? t('data:export.exporting') : t('data:export.button')}
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  onClick={(e) => void handleExportAllData(e, 30)}
                  title={t('data:export.splitTitle')}
                  className="px-3 py-2 rounded-xl text-[11px] font-semibold cursor-pointer shrink-0"
                  style={{ background: 'var(--glass-input)', border: '1px solid var(--border-soft)' }}
                >
                  {t('data:export.splitButton')}
                </button>
              </div>

              {/* Import Card */}
              <div
                className="p-4 rounded-2xl space-y-3.5"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                }}
              >
                <div className="space-y-1">
                  <div className="text-sm font-bold">{t('data:import.title')}</div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t('data:import.descPrefix')}
                    <code className="font-mono-num">.airnote</code>
                    {t('data:import.descSuffix')}
                  </div>
                </div>

                <div>
                  <label
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
                    style={{
                      background: 'var(--glass-input)',
                      border: '1px dashed var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <span>{t('data:import.pickFile')}</span>
                    <input
                      type="file"
                      accept=".airnote,application/octet-stream"
                      multiple
                      className="hidden"
                      onChange={handleSelectImportFile}
                    />
                  </label>
                  {importFile && (
                    <span
                      className="ml-3 text-xs font-mono-num"
                      style={{ color: 'var(--brand)' }}
                    >
                      {t('data:import.selectedFile', {
                        name: importFile.name,
                        sizeKb: (importFile.size / 1024).toFixed(1),
                      })}
                      {importExtraFiles.length > 0 &&
                        t('data:import.selectedExtra', { count: importExtraFiles.length })}
                    </span>
                  )}
                </div>

                {importFile && (
                  <div className="space-y-3 pt-2" style={{ borderTop: '1px solid var(--border-soft)' }}>
                    <div className="text-xs font-bold">{t('data:import.modeQuestion')}</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setImportMode('merge');
                          setError(null);
                        }}
                        className="p-3 rounded-2xl text-left cursor-pointer transition-all"
                        style={{
                          background:
                            importMode === 'merge' ? 'var(--brand-soft)' : 'var(--glass-input)',
                          border: `1.5px solid ${importMode === 'merge' ? 'var(--brand)' : 'var(--border-soft)'}`,
                        }}
                      >
                        <div className="text-xs font-extrabold">{t('data:import.mergeTitle')}</div>
                        <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {t('data:import.mergeDesc')}
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setImportMode('overwrite');
                          setError(null);
                        }}
                        className="p-3 rounded-2xl text-left cursor-pointer transition-all"
                        style={{
                          background:
                            importMode === 'overwrite'
                              ? 'rgba(244, 63, 94, 0.12)'
                              : 'var(--glass-input)',
                          border: `1.5px solid ${importMode === 'overwrite' ? '#f43f5e' : 'var(--border-soft)'}`,
                        }}
                      >
                        <div className="text-xs font-extrabold text-rose-500">
                          {t('data:import.overwriteTitle')}
                        </div>
                        <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {t('data:import.overwriteDesc')}
                        </div>
                      </button>
                    </div>

                    {importMode === 'merge' && (
                      <form onSubmit={handleExecuteImport} className="flex justify-end pt-1">
                        <button
                          type="submit"
                          disabled={importing}
                          className="btn-crystal px-4 py-2 rounded-xl text-xs font-bold cursor-pointer"
                        >
                          {importing ? t('data:import.merging') : t('data:import.startMerge')}
                        </button>
                      </form>
                    )}

                    {importMode === 'overwrite' && (
                      <form
                        onSubmit={handleExecuteImport}
                        className="p-4 rounded-2xl space-y-3.5 animate-crystal"
                        style={{
                          background: 'rgba(244, 63, 94, 0.08)',
                          border: '1px solid rgba(244, 63, 94, 0.35)',
                        }}
                      >
                        <div className="text-xs font-extrabold text-rose-500">
                          {t('data:import.overwriteWarning')}
                        </div>

                        {!currentUser.totpEnabled ? (
                          <div
                            className="p-3 rounded-xl space-y-2"
                            style={{ background: 'var(--glass-elevated)' }}
                          >
                            <div className="text-xs font-bold text-amber-500">
                              {t('data:import.need2faTitle')}
                            </div>
                            <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                              {t('data:import.need2faDesc')}
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setTab('security');
                                setError(null);
                              }}
                              className="px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer"
                              style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                            >
                              {t('data:import.goEnable2fa')}
                            </button>
                          </div>
                        ) : (
                          <>
                            {/* Step 1: 2FA Verification */}
                            <div className="space-y-2">
                              <div className="flex items-center justify-between">
                                <span className="text-xs font-bold">
                                  {t('data:import.step1Title')}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setUseRecoveryCode((v) => !v);
                                    setTotpCode('');
                                  }}
                                  className="text-[11px] font-semibold cursor-pointer"
                                  style={{ color: 'var(--brand)' }}
                                >
                                  {useRecoveryCode
                                    ? t('data:import.useTotp')
                                    : t('data:import.useRecovery')}
                                </button>
                              </div>
                              <input
                                type="text"
                                required
                                inputMode={useRecoveryCode ? 'text' : 'numeric'}
                                value={totpCode}
                                onChange={(e) => setTotpCode(e.target.value)}
                                placeholder={
                                  useRecoveryCode
                                    ? t('data:import.recoveryPlaceholder')
                                    : t('data:import.totpPlaceholder')
                                }
                                className="w-full px-3.5 py-2 rounded-xl text-[16px] sm:text-xs font-mono-num outline-none"
                                style={{
                                  background: 'var(--glass-input)',
                                  border: '1px solid var(--border-strong)',
                                  color: 'var(--text-primary)',
                                }}
                              />
                            </div>

                            {/* Step 2: New Admin Info */}
                            <div className="space-y-2">
                              <div className="text-xs font-bold">
                                {t('data:import.step2Title')}
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                <input
                                  type="text"
                                  required
                                  value={newAdminUsername}
                                  onChange={(e) => setNewAdminUsername(e.target.value)}
                                  placeholder={t('data:import.newAdminUsernamePlaceholder')}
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
                                  value={newAdminDisplayName}
                                  onChange={(e) => setNewAdminDisplayName(e.target.value)}
                                  placeholder={t('data:import.newAdminDisplayNamePlaceholder')}
                                  className="px-3.5 py-2 rounded-xl text-[16px] sm:text-xs outline-none"
                                  style={{
                                    background: 'var(--glass-input)',
                                    border: '1px solid var(--border-strong)',
                                    color: 'var(--text-primary)',
                                  }}
                                />
                                <input
                                  type="password"
                                  required
                                  minLength={8}
                                  value={newAdminPassword}
                                  onChange={(e) => setNewAdminPassword(e.target.value)}
                                  placeholder={t('data:import.newAdminPasswordPlaceholder')}
                                  className="px-3.5 py-2 rounded-xl text-[16px] sm:text-xs outline-none"
                                  style={{
                                    background: 'var(--glass-input)',
                                    border: '1px solid var(--border-strong)',
                                    color: 'var(--text-primary)',
                                  }}
                                />
                                <input
                                  type="password"
                                  required
                                  minLength={8}
                                  value={newAdminPasswordConfirm}
                                  onChange={(e) => setNewAdminPasswordConfirm(e.target.value)}
                                  placeholder={t('data:import.newAdminPasswordConfirmPlaceholder')}
                                  className="px-3.5 py-2 rounded-xl text-[16px] sm:text-xs outline-none"
                                  style={{
                                    background: 'var(--glass-input)',
                                    border: '1px solid var(--border-strong)',
                                    color: 'var(--text-primary)',
                                  }}
                                />
                              </div>
                            </div>

                            <div className="flex justify-end gap-2 pt-1">
                              <button
                                type="button"
                                disabled={importing}
                                onClick={() => setImportMode(null)}
                                className="px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer"
                                style={{
                                  background: 'var(--glass-input)',
                                  color: 'var(--text-secondary)',
                                }}
                              >
                                {t('common:actions.cancel')}
                              </button>
                              <button
                                type="submit"
                                disabled={importing}
                                className="px-4 py-2 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-60"
                                style={{ background: '#e11d48' }}
                              >
                                {importing
                                  ? t('data:import.overwriting')
                                  : t('data:import.confirmOverwrite')}
                              </button>
                            </div>
                          </>
                        )}
                      </form>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ==================== Tab: 关于 (All Users) ==================== */}
          {tab === 'about' && (
            <div className="py-4 flex flex-col items-center text-center space-y-4 animate-crystal">
              <BrandLogo size="lg" />
              <div className="space-y-2">
                <h4 className="text-lg font-extrabold tracking-tight">AirNote</h4>
                <div className="flex items-center justify-center gap-2 flex-wrap">
                  <div
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold font-mono-num"
                    style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                  >
                    {t('settings:about.versionBadge', { version: __APP_VERSION__ })}
                  </div>
                  {!availableUpdate && (
                    <button
                      type="button"
                      disabled={checkingUpdate}
                      onClick={() => void onCheckUpdate()}
                      className="inline-flex items-center gap-1.5 min-h-[30px] px-3 py-1 rounded-full text-xs font-semibold cursor-pointer transition-colors disabled:opacity-60"
                      style={{
                        background: 'var(--glass-subtle)',
                        border: '1px solid var(--border-soft)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <RefreshCw className={`w-3 h-3 ${checkingUpdate ? 'animate-spin' : ''}`} />
                      <span>
                        {checkingUpdate
                          ? t('settings:about.checkingUpdate')
                          : t('settings:about.checkUpdate')}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {availableUpdate && (
                <div
                  className="w-full max-w-md px-4 py-3 rounded-2xl flex flex-col sm:flex-row items-center justify-between gap-3 text-left"
                  style={{
                    background: 'var(--callout-bg)',
                    border: '1px solid var(--callout-border)',
                  }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-7 h-7 rounded-xl flex items-center justify-center shrink-0"
                      style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                      aria-hidden="true"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div
                        className="text-xs font-bold"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {availableUpdate.version !== __APP_VERSION__
                          ? t('settings:about.updateAvailableVersion', {
                              version: availableUpdate.version,
                            })
                          : t('settings:about.updateAvailableBuild')}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={reloadingApp}
                    onClick={onRefreshApp}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-bold text-white cursor-pointer shrink-0 disabled:opacity-65"
                    style={{ background: 'var(--brand-grad)', boxShadow: 'var(--btn-glow)' }}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${reloadingApp ? 'animate-spin' : ''}`} />
                    <span>
                      {reloadingApp
                        ? t('common:update.refreshing')
                        : t('settings:about.refreshToUpdate')}
                    </span>
                  </button>
                </div>
              )}
              <p
                className="text-xs leading-relaxed max-w-md"
                style={{ color: 'var(--text-secondary)' }}
              >
                {t('settings:about.description')}
              </p>
              <div
                className="w-full max-w-md p-4 rounded-2xl grid grid-cols-2 gap-3 text-left text-xs"
                style={{
                  background: 'var(--glass-subtle)',
                  border: '1px solid var(--border-soft)',
                }}
              >
                <div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t('settings:about.currentVersionLabel')}
                  </div>
                  <div className="font-mono-num font-bold mt-0.5">v{__APP_VERSION__}</div>
                </div>
                <div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t('settings:about.storageLabel')}
                  </div>
                  <div className="font-bold mt-0.5">{t('settings:about.storageValue')}</div>
                </div>
                <div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t('settings:about.securityLabel')}
                  </div>
                  <div className="font-bold mt-0.5">{t('settings:about.securityValue')}</div>
                </div>
                <div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t('settings:about.backupFormatLabel')}
                  </div>
                  <div className="font-mono-num font-bold mt-0.5">
                    {t('settings:about.backupFormatValue')}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
