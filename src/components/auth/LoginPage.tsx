import { useEffect, useState } from 'react';
import type { AuthUser, SiteInfo } from '../../types';
import { confirmPasswordLink, getGoogleOAuthConfig, login, register, requestPasswordLink } from '../../services/authApi';
import { ApiError } from '../../services/apiClient';
import { useTabPill } from '../../hooks/useTabPill';
import { useCardResize } from '../../hooks/useCardResize';

type AuthMode = 'landing' | 'login' | 'register';

function ArrowLeft() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M10 12L6 8l4-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
    </svg>
  );
}

function translateGoogleError(slug: string): string {
  switch (slug) {
    case 'google_no_code': return 'No volvimos con un código válido de Google. Probá de nuevo.';
    case 'google_bad_state': return 'La sesión con Google expiró o fue manipulada. Probá de nuevo.';
    case 'google_verify_failed': return 'No pudimos verificar tu cuenta de Google. Probá de nuevo o usá el login por mail.';
    case 'google_unavailable': return 'El login con Google no está disponible en este momento.';
    case 'not_authorized': return 'Tu mail de Google no está autorizado. Pedile a tu administrador que te agregue como usuario permitido.';
    case 'account_pending': return 'Tu cuenta está pendiente de aprobación.';
    case 'account_disabled': return 'Tu cuenta fue rechazada o está desactivada.';
    case 'session_expired': return 'Tu sesión venció. Volvé a ingresar.';
    default: return 'No pudimos iniciar sesión con Google. Probá de nuevo.';
  }
}

export function LoginPage({ mode, next = '', onMode, onReady }: {
  mode: AuthMode;
  /** Adónde volver después de entrar (la pantalla de permiso de un asistente de IA). */
  next?: string;
  onMode: (mode: AuthMode) => void;
  onReady: (session: { user: AuthUser; sites: SiteInfo[] }) => void;
}) {
  const activeMode = mode === 'register' ? 'register' : 'login';
  const authPill = useTabPill<HTMLDivElement>(activeMode, 'underline');
  const authResizeRef = useCardResize<HTMLDivElement>(activeMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [nombre, setNombre] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setErrorText] = useState('');
  // Cuenta cada error para que el mismo mensaje dos veces seguidas vuelva a sacudir.
  const [errorCount, setErrorCount] = useState(0);
  const setError = (text: string) => { setErrorText(text); if (text) setErrorCount(count => count + 1); };
  const [success, setSuccess] = useState('');
  const [googleEnabled, setGoogleEnabled] = useState(false);
  // Token del link de contraseña que llega por mail (?password=...).
  const [passwordToken, setPasswordToken] = useState(() => new URLSearchParams(window.location.search).get('password') || '');
  const [passwordRepeat, setPasswordRepeat] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get('code');
    if (fromUrl) setCode(fromUrl.toUpperCase());
    const errSlug = params.get('error');
    if (errSlug) setError(translateGoogleError(errSlug));
    if (fromUrl || errSlug || params.get('password')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  useEffect(() => {
    getGoogleOAuthConfig().then(r => setGoogleEnabled(Boolean(r.enabled))).catch(() => setGoogleEnabled(false));
  }, []);

  const loginWithGoogle = () => {
    window.location.href = `/api/auth/google/login${next ? `?next=${encodeURIComponent(next)}` : ''}`;
  };

  const submitLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const session = await login({ email, password, nombre });
      if (!session.authenticated || !session.user || !session.sites?.length) throw new Error('No se pudo iniciar sesión.');
      onReady({ user: session.user, sites: session.sites });
    } catch (err) {
      // Cuenta sin contraseña: no es un error, le llegó un link por mail.
      if (err instanceof ApiError && err.data.passwordLinkSent) setSuccess(err.message);
      else setError(err instanceof Error ? err.message : 'No se pudo iniciar sesión.');
    } finally {
      setBusy(false);
    }
  };

  const forgotPassword = async () => {
    setError('');
    setSuccess('');
    if (!email.includes('@')) {
      setError('Escribí tu mail arriba y tocá de nuevo "Olvidé mi contraseña".');
      return;
    }
    setBusy(true);
    try {
      const response = await requestPasswordLink(email);
      setSuccess(response.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo pedir el link.');
    } finally {
      setBusy(false);
    }
  };

  const submitNewPassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setSuccess('');
    if (password !== passwordRepeat) {
      setError('Las contraseñas no coinciden.');
      return;
    }
    setBusy(true);
    try {
      const response = await confirmPasswordLink(passwordToken, password);
      setPasswordToken('');
      setPasswordRepeat('');
      setPassword('');
      if (response.email) setEmail(response.email);
      setSuccess(response.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la contraseña.');
    } finally {
      setBusy(false);
    }
  };

  if (passwordToken) {
    return (
      <main className="auth">
        <div className="auth-bg-orb" aria-hidden="true" />
        <form className="auth-panel" onSubmit={submitNewPassword}>
          <div className="auth-heading">
            <h1>Elegí tu contraseña</h1>
            <p>Mínimo 6 caracteres. Después entrás con tu mail y esta contraseña.</p>
          </div>
          <div className="auth-fields">
            <label>Contraseña nueva
              <input className="auth-input" type="password" required minLength={6} autoFocus value={password} onChange={event => setPassword(event.target.value)} autoComplete="new-password" />
            </label>
            <label>Repetila
              <input className="auth-input" type="password" required minLength={6} value={passwordRepeat} onChange={event => setPasswordRepeat(event.target.value)} autoComplete="new-password" />
            </label>
            {/* Receta error-state-shake, como en el escaneo de préstamos: el key la rearranca
                aunque se repita el mismo error (dos contraseñas mal seguidas). */}
            {error && <div key={`${error}:${errorCount}`} className="auth-msg is-error t-input is-shaking" role="alert">{error}</div>}
            <button className="auth-submit" type="submit" disabled={busy}>{busy ? 'Guardando…' : 'Guardar contraseña'}</button>
          </div>
        </form>
      </main>
    );
  }

  const submitRegister = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const session = await register({ email, nombre, code, password });
      setSuccess(session.message || 'Cuenta creada. Ya podés iniciar sesión con tu mail y contraseña.');
      setEmail('');
      setNombre('');
      setCode('');
      setPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo completar el registro.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth">
      <div className="auth-bg-orb" aria-hidden="true" />
      <header className="auth-top">
        <button type="button" className="auth-back" onClick={() => onMode('landing')}>
          <ArrowLeft />
          TechAsset
        </button>
      </header>

      <form className="auth-panel" onSubmit={activeMode === 'register' ? submitRegister : submitLogin}>
        <div className="auth-heading">
          <h1>{activeMode === 'register' ? 'Crear cuenta' : 'Ingresar'}</h1>
          <p>{activeMode === 'register' ? 'Necesitás un código de invitación de tu administrador.' : next ? 'Entrá con tu cuenta para conectar el asistente de IA.' : 'Usá tu mail autorizado para tu sede.'}</p>
        </div>

        <div className="auth-switch t-tabs" role="tablist" ref={authPill.ref}>
          <span className="t-tabs-pill" style={authPill.style} aria-hidden="true" />
          <button type="button" role="tab" aria-selected={activeMode === 'login'} data-tab-active={activeMode === 'login'} className={activeMode === 'login' ? 'active' : ''} onClick={() => onMode('login')}>Iniciar sesión</button>
          <button type="button" role="tab" aria-selected={activeMode === 'register'} data-tab-active={activeMode === 'register'} className={activeMode === 'register' ? 'active' : ''} onClick={() => onMode('register')}>Registrarse</button>
        </div>

        {/* Registrarse suma campos (nombre, código), así que el panel cambia de
            alto. Con el resize se estira en vez de dar un salto. */}
        <div className="auth-fields t-resize" ref={authResizeRef}>
          {activeMode === 'register' && (
            <label>Nombre
              <input className="auth-input" required value={nombre} onChange={event => setNombre(event.target.value)} placeholder="Tu nombre" autoComplete="name" />
            </label>
          )}
          <label>Mail
            <input className="auth-input" type="email" required value={email} onChange={event => setEmail(event.target.value)} placeholder="usuario@colegio.edu.ar" autoComplete="email" inputMode="email" />
          </label>
          <label>Contraseña
            <input className="auth-input" type="password" required minLength={6} value={password} onChange={event => setPassword(event.target.value)} placeholder="••••••••" autoComplete={activeMode === 'register' ? 'new-password' : 'current-password'} />
            {activeMode === 'login' && (
              <button type="button" className="auth-link" onClick={() => void forgotPassword()} disabled={busy}>
                Olvidé mi contraseña / es mi primera vez
              </button>
            )}
          </label>
          {activeMode === 'register' && (
            <label>Código de invitación
              <input className="auth-input" required value={code} onChange={event => setCode(event.target.value.toUpperCase())} placeholder="TA-XXXX-XXXX" autoComplete="off" />
            </label>
          )}

          {/* Receta error-state-shake, como en el escaneo de préstamos: el key la rearranca
                aunque se repita el mismo error (dos contraseñas mal seguidas). */}
            {error && <div key={`${error}:${errorCount}`} className="auth-msg is-error t-input is-shaking" role="alert">{error}</div>}
          {success && <div className="auth-msg is-ok">{success}</div>}

          <button className="auth-submit" type="submit" disabled={busy}>
            {busy ? 'Procesando…' : activeMode === 'register' ? 'Crear cuenta' : 'Ingresar'}
          </button>

          {activeMode === 'login' && googleEnabled && (
            <>
              <div className="auth-sep"><span>o</span></div>
              <button className="auth-google" type="button" onClick={loginWithGoogle}>
                <GoogleMark />
                Continuar con Google
              </button>
            </>
          )}
        </div>

        <p className="auth-note">Cada sede ve solo sus datos.</p>
      </form>
    </main>
  );
}
