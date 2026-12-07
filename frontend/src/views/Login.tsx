import { useState } from 'preact/hooks';
import { useAuth } from '../auth';
import { useI18n } from '../i18n';
import { PwMeter } from '../components/PwMeter';

export function Login() {
  const { hasUser, login, verify2fa, cancel2fa, pending2fa, setup, setupTokenRequired } = useAuth();
  const { t, t2 } = useI18n();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const isSetup = !hasUser;

  // ── Step 2: authenticator code (2FA accounts) ────────────────
  if (!isSetup && pending2fa) {
    const handleVerify = async (e: Event) => {
      e.preventDefault();
      if (loading) return;
      setError('');
      setLoading(true);
      try {
        await verify2fa(code.trim());
        // success → token stored, Shell reroutes away from /login
      } catch (err: any) {
        setError(err.message || t2('رمز غير صالح', 'Invalid code'));
      } finally {
        setLoading(false);
      }
    };

    return (
      <div class="login-page">
        <div class="login-card">
          <div class="login-brand">
            <img src="/logo.png" alt="Madar" class="login-logo" />
            <h1 class="login-title">{t2('التحقق بخطوتين', 'Two-factor')}</h1>
            <p class="login-sub">{t('login.twoFactorHint')}</p>
          </div>
          <form onSubmit={handleVerify} class="login-form">
            <label class="field-label" for="login-otp">{t('login.twoFactor')}</label>
            <input
              id="login-otp"
              class="modern-input login-otp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="000000"
              maxLength={7}
              autoFocus
              dir="ltr"
              value={code}
              onInput={(e: any) => setCode(e.target.value)}
            />
            {error && <div class="login-error" role="alert">{error}</div>}
            <button class="btn-primary login-btn" type="submit" disabled={loading}>
              {loading ? t2('جارٍ التحقق…', 'Verifying…') : t('login.verify')}
            </button>
            <button
              class="btn-ghost sm login-back"
              type="button"
              onClick={() => { cancel2fa(); setCode(''); setError(''); }}
            >
              {t('login.backToLogin')}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    if (loading) return;

    if (!username.trim() || !password) {
      setError(t2('يرجى ملء جميع الحقول.', 'Please fill in all fields.'));
      return;
    }

    if (isSetup && password !== confirm) {
      setError(t('login.passwordMismatch'));
      return;
    }

    if (isSetup && password.length < 6) {
      setError(t2('كلمة المرور يجب أن تكون 6 أحرف على الأقل.', 'Password must be at least 6 characters.'));
      return;
    }

    if (isSetup && setupTokenRequired && !setupToken.trim()) {
      setError(t2('رمز الإعداد مطلوب.', 'Setup token is required.'));
      return;
    }

    setError('');
    setLoading(true);

    try {
      if (isSetup) {
        await setup(username.trim(), password, setupToken.trim());
      } else {
        await login(username.trim(), password);
        // requires2fa → pending2fa flips true and this component renders the code step
      }
    } catch (err: any) {
      setError(err.message || t('errors.generic'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div class="login-page">
      <div class="login-card">
        <div class="login-brand">
          <img src="/logo.png" alt="Madar" class="login-logo" />
          <h1 class="login-title">Madar</h1>
          <p class="login-sub">
            {isSetup ? t('login.setupHint') : t('login.subtitle')}
          </p>
          <span class="beta-chip login-beta" title="Beta software — features and data format may change">BETA</span>
        </div>

        <form onSubmit={handleSubmit} class="login-form">
          <label class="field-label" for="login-username">{t('login.username')}</label>
          <input
            id="login-username"
            class="modern-input"
            type="text"
            dir="auto"
            placeholder={t2('أدخل اسم المستخدم', 'Enter username')}
            autoComplete="username"
            autoFocus
            value={username}
            onInput={(e: any) => setUsername(e.target.value)}
          />

          <label class="field-label" for="login-password">{t('login.password')}</label>
          <input
            id="login-password"
            class="modern-input"
            type="password"
            dir="ltr"
            placeholder={isSetup ? t2('6 أحرف على الأقل', 'Min 6 characters') : t2('أدخل كلمة المرور', 'Enter password')}
            autoComplete={isSetup ? 'new-password' : 'current-password'}
            value={password}
            onInput={(e: any) => setPassword(e.target.value)}
          />
          {isSetup && password && <PwMeter pw={password} />}

          {isSetup && (
            <>
              <label class="field-label" for="login-confirm">{t('login.confirmPassword')}</label>
              <input
                id="login-confirm"
                class="modern-input"
                type="password"
                dir="ltr"
                placeholder={t('login.confirmPassword')}
                autoComplete="new-password"
                value={confirm}
                onInput={(e: any) => setConfirm(e.target.value)}
              />

              {setupTokenRequired && (<>
              <label class="field-label" for="login-setup-token">{t2('رمز الإعداد', 'Setup token')}</label>
              <input
                id="login-setup-token"
                class="modern-input"
                type="password"
                dir="ltr"
                placeholder={t2('أدخل رمز الإعداد', 'Enter setup token')}
                autoComplete="off"
                spellcheck={false}
                required
                aria-describedby="login-setup-token-hint"
                value={setupToken}
                onInput={(e: any) => setSetupToken(e.target.value)}
              />
              <div id="login-setup-token-hint" class="field-hint">
                {t2('يُعرَّف في ', 'As configured in ')}<code>WSD_SETUP_TOKEN</code>{t2(' على الخادم.', ' on the server.')}
              </div>

              </>)}
            </>
          )}

{error && <div class="login-error" role="alert">{error}</div>}

          <button class="btn-primary login-btn" type="submit" disabled={loading}>
            {loading
              ? isSetup
                ? t('login.creating')
                : t('login.signingIn')
              : isSetup
                ? t('login.createAccount')
                : t('login.signIn')}
          </button>
        </form>
      </div>
    </div>
  );
}
