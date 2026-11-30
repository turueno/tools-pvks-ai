// src/components/admin/MetaAdminAuthModal.jsx
// Modal de Autenticación Segura con CAPTCHA (Req 6.5), Bloqueo por intentos fallidos (Req 6.4),
// Autenticación Multifactor MFA TOTP (Req 6.6) y JWT Bearer (Req 6.2 & 8).

import React, { useState, useEffect, useCallback } from 'react';
import { useSuiteDictionary } from '../../context/useSuiteDictionary.js';
import { fetchCaptchaChallenge } from '../../logic/sync/pvksSyncClient.js';

export default function MetaAdminAuthModal() {
  const { isAuthModalOpen, closeAuthModal, loginMetaAdmin } = useSuiteDictionary();
  const [password, setPassword] = useState('');
  const [captchaChallenge, setCaptchaChallenge] = useState(null);
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');

  const loadNewCaptcha = useCallback(async () => {
    const ch = await fetchCaptchaChallenge();
    if (ch && ch.success) {
      setCaptchaChallenge(ch);
      setCaptchaAnswer('');
    }
  }, []);

  useEffect(() => {
    if (isAuthModalOpen) {
      setError('');
      setPassword('');
      setMfaCode('');
      setMfaRequired(false);
      loadNewCaptcha();
    }
  }, [isAuthModalOpen, loadNewCaptcha]);

  if (!isAuthModalOpen) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!password.trim()) {
      setError('Debe ingresar la contraseña maestra.');
      return;
    }

    if (!captchaChallenge?.captchaToken || !captchaAnswer.trim()) {
      setError('Por favor resuelva la verificación CAPTCHA contra accesos automatizados.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await loginMetaAdmin({
        password,
        captchaToken: captchaChallenge.captchaToken,
        captchaAnswer: captchaAnswer.trim(),
        mfaCode: mfaRequired ? mfaCode.trim() : undefined
      });

      if (res.success) {
        setPassword('');
        setCaptchaAnswer('');
        setMfaCode('');
      } else if (res.mfaRequired) {
        setMfaRequired(true);
        setError(res.error || 'Ingrese su código MFA de 6 dígitos.');
        await loadNewCaptcha();
      } else {
        setError(res.error || 'Credenciales inválidas.');
        await loadNewCaptcha();
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.65)',
        backdropFilter: 'blur(4px)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem'
      }}
      onClick={closeAuthModal}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '16px',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
          maxWidth: '460px',
          width: '100%',
          padding: '2rem',
          border: '1px solid #E2E8F0',
          position: 'relative'
        }}
        className="ritual-enter"
      >
        <button
          onClick={closeAuthModal}
          style={{
            position: 'absolute',
            top: '1rem',
            right: '1rem',
            background: 'none',
            border: 'none',
            fontSize: '1.25rem',
            cursor: 'pointer',
            color: '#94A3B8'
          }}
        >
          ✕
        </button>

        <div style={{ textAlign: 'center', marginBottom: '1.25rem' }}>
          <div
            style={{
              width: '54px',
              height: '54px',
              backgroundColor: '#FFF7ED',
              border: '2px solid #F6911E',
              borderRadius: '14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 12px auto',
              fontSize: '1.75rem'
            }}
          >
            🛡️
          </div>
          <span style={{ fontSize: '0.75rem', fontWeight: 800, color: '#C25E00', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
            Acceso Protegido · OAuth 2.0 / JWT
          </span>
          <h2 style={{ fontSize: '1.35rem', fontWeight: 800, color: '#191919', margin: '4px 0 6px 0' }}>
            Autenticación Meta-Administrador
          </h2>
          <p style={{ fontSize: '0.82rem', color: '#64748B', margin: 0, lineHeight: 1.45 }}>
            Sesión protegida con PBKDF2-SHA512, bloqueo automático ante intentos fallidos, CAPTCHA y MFA.
          </p>
        </div>

        <form onSubmit={handleSubmit}>
          <div style={{ marginBottom: '1rem' }}>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
              Contraseña Maestra (Mín. 14 caracteres):
            </label>
            <input
              type="password"
              autoFocus
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Ingresa la contraseña maestra..."
              style={{
                width: '100%',
                padding: '10px 14px',
                borderRadius: '8px',
                border: error ? '2px solid #EF4444' : '1px solid #CBD5E1',
                fontSize: '0.95rem',
                outline: 'none',
                boxSizing: 'border-box'
              }}
            />
          </div>

          {/* Reto CAPTCHA contra accesos automatizados (Requisito 6.5) */}
          <div style={{ marginBottom: '1rem', backgroundColor: '#F8FAFC', padding: '12px', borderRadius: '10px', border: '1px solid #E2E8F0' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
              <label style={{ fontSize: '0.76rem', fontWeight: 800, color: '#334155' }}>
                Verificación CAPTCHA Anti-Bot:
              </label>
              <button
                type="button"
                onClick={loadNewCaptcha}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#0284C7',
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                🔄 Nuevo reto
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              {captchaChallenge?.imageDataUrl ? (
                <img
                  src={captchaChallenge.imageDataUrl}
                  alt="Reto CAPTCHA"
                  style={{ height: '42px', borderRadius: '6px', border: '1px solid #334155' }}
                />
              ) : (
                <div style={{ padding: '8px 12px', backgroundColor: '#0F172A', color: '#FFFFFF', borderRadius: '6px', fontFamily: 'monospace', fontWeight: 700 }}>
                  {captchaChallenge?.question || 'Cargando...'}
                </div>
              )}
              <input
                type="text"
                inputMode="numeric"
                value={captchaAnswer}
                onChange={(e) => setCaptchaAnswer(e.target.value)}
                placeholder="Resultado"
                style={{
                  flex: 1,
                  padding: '9px 12px',
                  borderRadius: '8px',
                  border: '1px solid #CBD5E1',
                  fontSize: '0.9rem',
                  fontWeight: 700
                }}
              />
            </div>
          </div>

          {/* Campo MFA TOTP cuando está habilitado (Requisito 6.6) */}
          {mfaRequired && (
            <div style={{ marginBottom: '1rem', backgroundColor: '#FFF7ED', padding: '12px', borderRadius: '10px', border: '1px solid #FED7AA' }}>
              <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 800, color: '#9A3412', marginBottom: '6px' }}>
                🔐 Código de Autenticación Multifactor (MFA TOTP - 6 dígitos):
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
                placeholder="000000"
                style={{
                  width: '100%',
                  padding: '9px 12px',
                  borderRadius: '8px',
                  border: '1.5px solid #F97316',
                  fontSize: '1rem',
                  letterSpacing: '0.2em',
                  fontWeight: 800,
                  textAlign: 'center',
                  boxSizing: 'border-box'
                }}
              />
            </div>
          )}

          {error && (
            <div style={{ color: '#DC2626', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', padding: '8px 12px', borderRadius: '8px', fontSize: '0.8rem', marginBottom: '1rem', fontWeight: 600 }}>
              ⚠️ {error}
            </div>
          )}

          <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
            <button
              type="button"
              onClick={closeAuthModal}
              style={{
                backgroundColor: '#F1F5F9',
                color: '#475569',
                border: '1px solid #CBD5E1',
                padding: '8px 16px',
                borderRadius: '8px',
                fontSize: '0.86rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              style={{
                backgroundColor: '#F6911E',
                color: '#FFFFFF',
                border: 'none',
                padding: '8px 20px',
                borderRadius: '8px',
                fontSize: '0.86rem',
                fontWeight: 700,
                cursor: isSubmitting ? 'wait' : 'pointer',
                boxShadow: '0 2px 8px rgba(246, 145, 30, 0.35)'
              }}
            >
              {isSubmitting ? 'Verificando...' : 'Autenticar Sesión'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
