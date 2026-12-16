import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuthUser } from '@shared/types';
import { authApi } from '@client/api/client';
import { getErrorMessage } from '@client/i18n/errors';
import { burstSparkles } from '@client/utils/effects';

interface ForceChangePasswordModalProps {
  softGlow: boolean;
  onUpdated: (user: AuthUser) => void;
  onToast: (message: string) => void;
}

export function ForceChangePasswordModal({
  softGlow,
  onUpdated,
  onToast,
}: ForceChangePasswordModalProps) {
  const { t } = useTranslation('auth');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError(t('forcePassword.errMin'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t('forcePassword.errMismatch'));
      return;
    }

    setLoading(true);
    try {
      const res = await authApi.changePassword(currentPassword, newPassword);
      burstSparkles(null, softGlow);
      onToast(t('forcePassword.toastSuccess'));
      onUpdated(res.user);
    } catch (err) {
      setError(getErrorMessage(err, 'auth:forcePassword.errFailed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(10, 15, 35, 0.55)', backdropFilter: 'blur(10px)' }}
    >
      <div className="crystal-card w-full max-w-md rounded-3xl p-6 space-y-4 animate-crystal">
        <div>
          <h3 className="text-base font-extrabold">{t('forcePassword.title')}</h3>
          <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
            {t('forcePassword.description')}
          </p>
        </div>

        {error && (
          <div
            className="px-3.5 py-2.5 rounded-2xl text-xs font-medium"
            style={{
              background: 'rgba(244, 63, 94, 0.12)',
              border: '1px solid rgba(244, 63, 94, 0.3)',
              color: '#f43f5e',
            }}
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
              {t('forcePassword.currentLabel')}
            </label>
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none"
              style={{
                background: 'var(--glass-input)',
                border: '1px solid var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
              {t('forcePassword.newLabel')}
            </label>
            <input
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none"
              style={{
                background: 'var(--glass-input)',
                border: '1px solid var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
              {t('forcePassword.confirmLabel')}
            </label>
            <input
              type="password"
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none"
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
            className="btn-crystal w-full py-2.5 rounded-2xl text-sm font-semibold cursor-pointer mt-2"
          >
            {loading ? t('forcePassword.submitting') : t('forcePassword.submit')}
          </button>
        </form>
      </div>
    </div>
  );
}
