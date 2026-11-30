// src/logic/sync/pvksSyncClient.js
// Cliente de sincronización en tiempo real con soporte OAuth 2.0 / JWT Bearer,
// Renovación automática de tokens (refresh_token), CAPTCHA y MFA.

const API_BASE = '/api';
const ACCESS_TOKEN_KEY = 'pvks_jwt_access_token';
const REFRESH_TOKEN_KEY = 'pvks_jwt_refresh_token';
const TOKEN_EXP_KEY = 'pvks_jwt_expires_at';

export function getStoredAccessToken() {
  try {
    return sessionStorage.getItem(ACCESS_TOKEN_KEY) || null;
  } catch {
    return null;
  }
}

export function getStoredRefreshToken() {
  try {
    return sessionStorage.getItem(REFRESH_TOKEN_KEY) || null;
  } catch {
    return null;
  }
}

export function storeAuthTokens({ access_token, refresh_token, expires_at }) {
  try {
    if (access_token) sessionStorage.setItem(ACCESS_TOKEN_KEY, access_token);
    if (refresh_token) sessionStorage.setItem(REFRESH_TOKEN_KEY, refresh_token);
    if (expires_at) sessionStorage.setItem(TOKEN_EXP_KEY, expires_at);
  } catch {}
}

export function clearAuthTokens() {
  try {
    sessionStorage.removeItem(ACCESS_TOKEN_KEY);
    sessionStorage.removeItem(REFRESH_TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_EXP_KEY);
  } catch {}
}

/**
 * Construye cabeceras HTTP autenticadas con Bearer JWT
 */
export function getAuthHeaders(extraHeaders = {}) {
  const token = getStoredAccessToken();
  const headers = { ...extraHeaders };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

/**
 * Flujo OAuth 2.0 de renovación de token de acceso usando refresh_token (Requisito 6.2 y 8)
 */
export async function refreshAccessToken() {
  const refreshToken = getStoredRefreshToken();
  if (!refreshToken) return null;

  try {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: refreshToken
      })
    });
    if (!res.ok) {
      clearAuthTokens();
      return null;
    }
    const data = await res.json();
    if (data.success && data.access_token) {
      storeAuthTokens({
        access_token: data.access_token,
        expires_at: data.expires_at
      });
      return data.access_token;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Petición fetch autenticada con reintento automático vía refresh_token si expira el JWT
 */
export async function authorizedFetch(url, options = {}) {
  const headers = getAuthHeaders(options.headers || {});
  let res = await fetch(url, { ...options, headers });

  if (res.status === 401 && getStoredRefreshToken()) {
    const newToken = await refreshAccessToken();
    if (newToken) {
      const retryHeaders = { ...(options.headers || {}), Authorization: `Bearer ${newToken}` };
      res = await fetch(url, { ...options, headers: retryHeaders });
    }
  }
  return res;
}

/**
 * Solicitar un reto CAPTCHA firmado al servidor (Requisito 6.5)
 */
export async function fetchCaptchaChallenge() {
  try {
    const res = await fetch(`${API_BASE}/auth/captcha`);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Consultar estado de seguridad (MFA activo, estado de bloqueo)
 */
export async function fetchAuthSecurityStatus() {
  try {
    const res = await authorizedFetch(`${API_BASE}/auth/status`);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Iniciar sesión administrativa con verificación PBKDF2, CAPTCHA, bloqueo de cuenta y MFA
 */
export async function loginAdminWithServer({ password, captchaToken, captchaAnswer, mfaCode }) {
  try {
    const res = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'meta-admin',
        password,
        captchaToken,
        captchaAnswer,
        mfaCode
      })
    });
    const data = await res.json();
    if (res.ok && data.success && data.access_token) {
      storeAuthTokens(data);
    }
    return data;
  } catch {
    return {
      success: false,
      error: 'Ha ocurrido un error inesperado. Por favor, intente nuevamente más tarde.'
    };
  }
}

/**
 * Cambiar contraseña maestra cumpliendo política de 14+ caracteres y hashing PBKDF2
 */
export async function changeMasterPasswordOnServer({ currentPassword, newPassword, captchaToken, captchaAnswer }) {
  try {
    const res = await authorizedFetch(`${API_BASE}/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword, newPassword, captchaToken, captchaAnswer })
    });
    return await res.json();
  } catch {
    return {
      success: false,
      error: 'Ha ocurrido un error inesperado. Por favor, intente nuevamente más tarde.'
    };
  }
}

/**
 * Configurar o activar MFA TOTP en el servidor (Requisito 6.6)
 */
export async function setupMfaOnServer() {
  try {
    const res = await authorizedFetch(`${API_BASE}/auth/mfa/setup`, { method: 'POST' });
    return await res.json();
  } catch {
    return { success: false, error: 'No fue posible iniciar la configuración MFA.' };
  }
}

export async function verifyAndToggleMfaOnServer({ code, enable = true }) {
  try {
    const res = await authorizedFetch(`${API_BASE}/auth/mfa/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, enable })
    });
    return await res.json();
  } catch {
    return { success: false, error: 'Error al verificar código MFA.' };
  }
}

/**
 * Obtener el diccionario de textos guardado en la base de datos
 */
export async function fetchCloudDictionary() {
  try {
    const res = await fetch(`${API_BASE}/dictionary`);
    if (!res.ok) return null;
    const json = await res.json();
    if (json.success && json.dictionary) {
      return json.dictionary;
    }
  } catch {}
  return null;
}

/**
 * Guardar el diccionario de textos en la base de datos (Requiere JWT Admin)
 */
export async function saveCloudDictionary(dictionary) {
  if (!getStoredAccessToken()) return false;
  try {
    const res = await authorizedFetch(`${API_BASE}/dictionary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dictionary })
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Obtener los datos de un Playbook específico de la base de datos
 */
export async function fetchCloudPlaybookData(projectId) {
  if (!projectId) return null;
  try {
    const res = await fetch(`${API_BASE}/playbooks/${encodeURIComponent(projectId)}`);
    if (!res.ok) return null;
    const json = await res.json();
    if (json.success && json.data) {
      return json.data;
    }
  } catch {}
  return null;
}

/**
 * Guardar los datos de un Playbook en la base de datos (Cifrado AES-256 en reposo)
 */
export async function saveCloudPlaybookData(projectId, data) {
  if (!projectId || !data || !getStoredAccessToken()) return false;
  try {
    const res = await authorizedFetch(`${API_BASE}/playbooks/${encodeURIComponent(projectId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data })
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Obtener todos los tokens blindados de clientes registrados en la nube
 */
export async function fetchCloudTokens() {
  if (!getStoredAccessToken()) return null;
  try {
    const res = await authorizedFetch(`${API_BASE}/tokens`);
    if (!res.ok) return null;
    const json = await res.json();
    if (json.success && Array.isArray(json.tokens)) {
      return json.tokens;
    }
  } catch {}
  return null;
}

/**
 * Guardar y firmar un token JWT de cliente en la nube
 */
export async function saveCloudToken(token) {
  if (!token || !getStoredAccessToken()) return null;
  try {
    const res = await authorizedFetch(`${API_BASE}/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token })
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Validar un token de cliente contra el servidor (firma JWT y revocación)
 */
export async function validateCloudToken(tokenString) {
  if (!tokenString) return null;
  try {
    const res = await fetch(`${API_BASE}/tokens/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: tokenString })
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Revocar un token en la nube de forma inmediata
 */
export async function revokeCloudToken(tokenId) {
  if (!tokenId || !getStoredAccessToken()) return false;
  try {
    const res = await authorizedFetch(`${API_BASE}/tokens/${encodeURIComponent(tokenId)}/revoke`, {
      method: 'POST'
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Registrar evento en la bitácora de auditoría en la nube
 */
export async function recordCloudAuditEvent(event) {
  if (!event) return false;
  try {
    await fetch(`${API_BASE}/audit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event })
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Recuperar bitácora de auditoría desde la nube
 */
export async function fetchCloudAuditLogs() {
  if (!getStoredAccessToken()) return [];
  try {
    const res = await authorizedFetch(`${API_BASE}/audit`);
    if (res.ok) {
      const data = await res.json();
      return data.logs || [];
    }
    return [];
  } catch {
    return [];
  }
}

/**
 * Reportar un error técnico desde el cliente al registro de errores del servidor (Requisito 3.1)
 */
export async function reportClientErrorToServer(modulo, descripcionTecnica, detalles = {}) {
  try {
    await fetch(`${API_BASE}/errors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modulo, descripcionTecnica, detalles })
    });
  } catch {}
}
