import { type FormEvent, type MouseEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuthUser, TotpSetupResponse } from '@shared/types';
import { authApi } from '@client/api/client';
import { getErrorMessage } from '@client/i18n/errors';
import { burstSparkles } from '@client/utils/effects';

interface SecuritySettingsPanelProps {
  user: AuthUser;
  softGlow: boolean;
  onUserUpdated: (user: AuthUser) => void;
  onToast: (message: string) => void;
}

export function SecuritySettingsPanel({
  user,
  softGlow,
  onUserUpdated,
  onToast,
}: SecuritySettingsPanelProps) {
  const { t } = useTranslation(['security', 'common']);
  const [setupData, setSetupData] = useState<TotpSetupResponse | null>(null);
  const [confirmCode, setConfirmCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [tfaAction, setTfaAction] = useState<'disable' | 'reset' | null>(null);
  const [disableMode, setDisableMode] = useState<'password' | 'totp'>('password');
  const [disableSecret, setDisableSecret] = useState('');
  const [tfaLoading, setTfaLoading] = useState(false);
  const [tfaError, setTfaError] = useState<string | null>(null);

  // Change password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwdLoading, setPwdLoading] = useState(false);
  const [pwdError, setPwdError] = useState<string | null>(null);

  const copyText = async (text: string, label: string, evt?: MouseEvent) => {
    try {
      await navigator.clipboard.writeText(text);
      burstSparkles(evt, softGlow);
      onToast(t('security:copy.toastCopied', { label }));
    } catch {
      onToast(t('security:copy.toastCopyFailed', { label }));
    }
  };

  const handleToggleSwitch = async (evt: MouseEvent) => {
    setTfaError(null);
    setRecoveryCodes(null);

    if (user.totpEnabled) {
      setTfaAction((prev) => (prev === 'disable' ? null : 'disable'));
      setDisableSecret('');
      return;
    }

    if (setupData) {
      setSetupData(null);
      return;
    }

    setTfaLoading(true);
    try {
      const data = await authApi.setup2fa();
      setSetupData(data);
      setConfirmCode('');
      burstSparkles(evt, softGlow);
    } catch (err) {
      setTfaError(getErrorMessage(err, 'security:twoFa.errSetupFailed'));
    } finally {
      setTfaLoading(false);
    }
  };

  const handleConfirm2fa = async (e: FormEvent) => {
    e.preventDefault();
    if (!setupData) return;
    setTfaError(null);
    setTfaLoading(true);
    try {
      const res = await authApi.confirm2fa(setupData.setupToken, confirmCode.trim());
      setRecoveryCodes(res.recoveryCodes);
      setSetupData(null);
      setConfirmCode('');
      onUserUpdated({ ...user, totpEnabled: true });
      burstSparkles(null, softGlow);
      onToast(t('security:twoFa.toastEnabled'));
    } catch (err) {
      setTfaError(getErrorMessage(err, 'security:twoFa.errConfirmFailed'));
    } finally {
      setTfaLoading(false);
    }
  };

  const handleDisableOrReset2fa = async (e: FormEvent) => {
    e.preventDefault();
    if (!tfaAction) return;
    setTfaError(null);
    setTfaLoading(true);
    try {
      const payload =
        disableMode === 'password'
          ? { currentPassword: disableSecret }
          : { totpCode: disableSecret.trim() };
      await authApi.disable2fa(payload);
      const isReset = tfaAction === 'reset';
      setTfaAction(null);
      setDisableSecret('');
      onUserUpdated({ ...user, totpEnabled: false });

      if (isReset) {
        const data = await authApi.setup2fa();
        setSetupData(data);
        setConfirmCode('');
        onToast(t('security:twoFa.toastResetReady'));
      } else {
        onToast(t('security:twoFa.toastDisabled'));
      }
    } catch (err) {
      setTfaError(
        getErrorMessage(
          err,
          tfaAction === 'reset' ? 'security:twoFa.errResetFailed' : 'security:twoFa.errDisableFailed',
        ),
      );
    } finally {
      setTfaLoading(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwdError(null);
    if (newPassword.length < 8) {
      setPwdError(t('security:password.errMin'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwdError(t('security:password.errMismatch'));
      return;
    }

    setPwdLoading(true);
    try {
      const res = await authApi.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onUserUpdated(res.user);
      burstSparkles(null, softGlow);
      onToast(t('security:password.toastUpdated'));
    } catch (err) {
      setPwdError(getErrorMessage(err, 'security:password.errFailed'));
    } finally {
      setPwdLoading(false);
    }
  };

  const switchOn = user.totpEnabled || Boolean(setupData);

  return (
    <div className="space-y-5">
      {/* 2FA Section */}
      <section className="space-y-3">
        <div
          className="p-4 rounded-2xl flex items-center justify-between gap-3"
          style={{ background: 'var(--glass-subtle)', border: '1px solid var(--border-soft)' }}
        >
          <div>
            <div className="text-sm font-bold flex items-center gap-2">
              {t('security:twoFa.title')}
              <span
                className="text-[10px] px-2 py-0.5 rounded-full font-semibold"
                style={{
                  background: user.totpEnabled
                    ? 'rgba(16, 185, 129, 0.14)'
                    : 'var(--glass-hover)',
                  color: user.totpEnabled ? '#10b981' : 'var(--text-muted)',
                }}
              >
                {user.totpEnabled ? t('common:status.enabled') : t('common:status.disabled')}
              </span>
            </div>
            <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {t('security:twoFa.subtitle')}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {user.totpEnabled && (
              <button
                type="button"
                disabled={tfaLoading}
                onClick={() => {
                  setTfaError(null);
                  setRecoveryCodes(null);
                  setDisableSecret('');
                  setTfaAction((prev) => (prev === 'reset' ? null : 'reset'));
                }}
                className="px-2.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
                style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
              >
                {t('security:twoFa.resetButton')}
              </button>
            )}
            <button
              type="button"
              role="switch"
              aria-checked={switchOn}
              disabled={tfaLoading}
              onClick={handleToggleSwitch}
              className={`crystal-switch shrink-0 ${switchOn ? 'on' : ''}`}
            >
              <span className="crystal-switch-knob" />
            </button>
          </div>
        </div>

          {tfaError && (
            <div
              className="px-3.5 py-2.5 rounded-2xl text-xs font-medium"
              style={{
                background: 'rgba(244, 63, 94, 0.12)',
                border: '1px solid rgba(244, 63, 94, 0.30)',
                color: '#f43f5e',
              }}
            >
              {tfaError}
            </div>
          )}

          {/* Pending 2FA Setup Flow */}
          {setupData && !user.totpEnabled && (
            <div
              className="p-4 rounded-2xl space-y-4 animate-crystal"
              style={{ background: 'var(--callout-bg)', border: '1px solid var(--callout-border)' }}
            >
              <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t('security:twoFa.step1Title')}
              </div>

              {/* Desktop QR prominent */}
              <div className="hidden md:flex items-center gap-4">
                <img
                  src={setupData.qrCodeDataUrl}
                  alt={t('security:twoFa.qrAlt')}
                  className="w-36 h-36 rounded-2xl p-1.5 bg-white shrink-0 shadow-sm"
                />
                <div className="space-y-2.5 flex-1 min-w-0 text-left">
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {t('security:twoFa.desktopGuide')}
                  </p>
                  <div
                    className="p-2.5 rounded-xl font-mono-num text-[11px] font-bold break-all"
                    style={{ background: 'var(--glass-input)', border: '1px solid var(--border-soft)' }}
                  >
                    {setupData.secretFormatted}
                  </div>
                  <button
                    type="button"
                    onClick={(e) => copyText(setupData.secret, t('security:copy.secretLabel'), e)}
                    className="px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
                    style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                  >
                    {t('security:twoFa.copySecretDesktop')}
                  </button>
                </div>
              </div>

              {/* Mobile: prioritize Base32 copy + otpauth:// deep link, QR collapsible */}
              <div className="md:hidden space-y-3">
                <div
                  className="p-3 rounded-2xl font-mono-num text-xs font-bold flex items-center justify-between gap-2"
                  style={{ background: 'var(--glass-input)', border: '1px solid var(--border-soft)' }}
                >
                  <span className="break-all">{setupData.secretFormatted}</span>
                  <button
                    type="button"
                    onClick={(e) => copyText(setupData.secret, t('security:copy.secretLabel'), e)}
                    className="px-2.5 py-1.5 rounded-xl text-xs font-semibold shrink-0 cursor-pointer"
                    style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                  >
                    {t('security:twoFa.copySecretMobile')}
                  </button>
                </div>
                <a
                  href={setupData.otpauthUri}
                  className="block w-full text-center py-2.5 rounded-2xl text-xs font-bold"
                  style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                >
                  {t('security:twoFa.openAuthenticator')}
                </a>
                <details className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  <summary className="cursor-pointer select-none font-medium">
                    {t('security:twoFa.showQrSummary')}
                  </summary>
                  <div className="pt-3 flex justify-center">
                    <img
                      src={setupData.qrCodeDataUrl}
                      alt={t('security:twoFa.qrAlt')}
                      className="w-40 h-40 rounded-2xl p-1.5 bg-white shadow-sm"
                    />
                  </div>
                </details>
              </div>

              <form onSubmit={handleConfirm2fa} className="space-y-2 pt-2" style={{ borderTop: '1px solid var(--border-soft)' }}>
                <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {t('security:twoFa.step2Title')}
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={confirmCode}
                    onChange={(e) => setConfirmCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder={t('security:twoFa.codePlaceholder')}
                    className="font-mono-num flex-1 px-3.5 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none tracking-[0.2em]"
                    style={{
                      background: 'var(--glass-input)',
                      border: '1px solid var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  />
                  <button
                    type="submit"
                    disabled={tfaLoading || confirmCode.length !== 6}
                    className="btn-crystal px-5 rounded-2xl text-xs font-bold cursor-pointer shrink-0"
                  >
                    {tfaLoading ? t('security:twoFa.verifying') : t('security:twoFa.confirmEnable')}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* One-time Recovery Codes display */}
          {recoveryCodes && (
            <div
              className="p-4 rounded-2xl space-y-3 animate-crystal"
              style={{
                background: 'rgba(16, 185, 129, 0.10)',
                border: '1px solid rgba(16, 185, 129, 0.30)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-extrabold text-emerald-500">
                    {t('security:twoFa.recoveryTitle')}
                  </div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    {t('security:twoFa.recoverySubtitle')}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => copyText(recoveryCodes.join('\n'), t('security:copy.recoveryCodesLabel'), e)}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 cursor-pointer"
                  style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
                >
                  {t('security:twoFa.copyAllRecovery')}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {recoveryCodes.map((code) => (
                  <div
                    key={code}
                    className="font-mono-num text-center py-2 rounded-xl text-xs font-bold tracking-wider"
                    style={{ background: 'var(--glass-input)', border: '1px solid var(--border-soft)' }}
                  >
                    {code}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Disable / Reset 2FA Verification Form */}
          {tfaAction && user.totpEnabled && (
            <form
              onSubmit={handleDisableOrReset2fa}
              className="p-4 rounded-2xl space-y-3 animate-crystal"
              style={{
                background:
                  tfaAction === 'reset' ? 'rgba(99, 102, 241, 0.08)' : 'rgba(244, 63, 94, 0.06)',
                border:
                  tfaAction === 'reset'
                    ? '1px solid rgba(99, 102, 241, 0.28)'
                    : '1px solid rgba(244, 63, 94, 0.24)',
              }}
            >
              <div className="flex items-center justify-between">
                <span
                  className="text-xs font-bold"
                  style={{ color: tfaAction === 'reset' ? 'var(--brand)' : '#f43f5e' }}
                >
                  {tfaAction === 'reset'
                    ? t('security:twoFa.resetConfirmTitle')
                    : t('security:twoFa.disableConfirmTitle')}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setDisableMode((m) => (m === 'password' ? 'totp' : 'password'));
                    setDisableSecret('');
                  }}
                  className="text-[11px] font-semibold cursor-pointer"
                  style={{ color: 'var(--brand)' }}
                >
                  {disableMode === 'password' ? t('security:twoFa.useTotp') : t('security:twoFa.usePassword')}
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  type={disableMode === 'password' ? 'password' : 'text'}
                  inputMode={disableMode === 'totp' ? 'numeric' : undefined}
                  maxLength={disableMode === 'totp' ? 6 : 128}
                  required
                  value={disableSecret}
                  onChange={(e) =>
                    setDisableSecret(
                      disableMode === 'totp'
                        ? e.target.value.replace(/\D/g, '').slice(0, 6)
                        : e.target.value,
                    )
                  }
                  placeholder={
                    disableMode === 'password'
                      ? t('security:twoFa.passwordPlaceholder')
                      : t('security:twoFa.totpPlaceholder')
                  }
                  className="flex-1 px-3.5 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none"
                  style={{
                    background: 'var(--glass-input)',
                    border: '1px solid var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="submit"
                  disabled={tfaLoading}
                  className={`px-4 py-2 rounded-2xl text-xs font-bold text-white cursor-pointer shrink-0 ${
                    tfaAction === 'reset' ? 'btn-crystal' : 'bg-rose-500 hover:bg-rose-600'
                  }`}
                >
                  {tfaLoading
                    ? t('common:actions.processing')
                    : tfaAction === 'reset'
                      ? t('security:twoFa.submitReset')
                      : t('security:twoFa.submitDisable')}
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Change Password Section */}
        <section className="pt-4 space-y-3" style={{ borderTop: '1px solid var(--border-soft)' }}>
          <div>
            <h4 className="text-sm font-bold">{t('security:password.title')}</h4>
            <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {t('security:password.subtitle')}
            </p>
          </div>

          {pwdError && (
            <div
              className="px-3.5 py-2.5 rounded-2xl text-xs font-medium"
              style={{
                background: 'rgba(244, 63, 94, 0.12)',
                border: '1px solid rgba(244, 63, 94, 0.30)',
                color: '#f43f5e',
              }}
            >
              {pwdError}
            </div>
          )}

          <form onSubmit={handleChangePassword} className="space-y-2.5">
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder={t('security:password.currentPlaceholder')}
              className="w-full px-3.5 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none"
              style={{
                background: 'var(--glass-input)',
                border: '1px solid var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={t('security:password.newPlaceholder')}
                className="w-full px-3.5 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none"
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
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder={t('security:password.confirmPlaceholder')}
                className="w-full px-3.5 py-2.5 rounded-2xl text-[16px] sm:text-sm outline-none"
                style={{
                  background: 'var(--glass-input)',
                  border: '1px solid var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={pwdLoading}
                className="px-4 py-2 rounded-2xl text-xs font-bold cursor-pointer"
                style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
              >
                {pwdLoading ? t('common:actions.saving') : t('security:password.submit')}
              </button>
            </div>
          </form>
        </section>
    </div>
  );
}
