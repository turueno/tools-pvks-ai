// server/api.js
// Router de la API REST con Seguridad OAuth 2.0 / JWT, RBAC, CAPTCHA, MFA,
// Validación de Archivos, Cifrado AES-256 y Manejo Seguro de Errores.

import express from 'express';
import multer from 'multer';
import officeParser from 'officeparser';
import * as pdfParseModule from 'pdf-parse';
import fs from 'fs';
import path from 'path';
import {
  getDictionaryFromDb,
  saveDictionaryToDb,
  getPlaybookDataFromDb,
  savePlaybookDataToDb,
  getTokensFromDb,
  saveTokenToDb,
  revokeTokenInDb,
  getAuditLogsFromDb,
  recordAuditInDb,
  recordErrorInDb,
  getErrorLogsFromDb,
  getDbStatus,
  verifyMasterPassInDb,
  saveMasterPassToDb,
  getMfaConfigFromDb,
  saveMfaConfigToDb
} from './db.js';
import {
  GENERIC_ERROR_MESSAGE,
  encryptAES256,
  validatePasswordStrength,
  validateUploadedDocument,
  MAX_DOCUMENT_SIZE_BYTES,
  checkAccountLockout,
  recordFailedLoginAttempt,
  clearFailedLoginAttempts,
  generateCaptchaChallenge,
  verifyCaptchaChallenge,
  generateTotpSecret,
  generateTotpCode,
  verifyTotpCode,
  signJwt,
  verifyJwt,
  getClientIp,
  sanitizeInput
} from './security.js';

import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SESSIONS_DIR = path.resolve(__dirname, '../data/ingest_sessions');

const router = express.Router();

// Configuración de multer con límite estricto de tamaño (Requisito 5)
const upload = multer({
  dest: 'uploads/',
  limits: {
    fileSize: MAX_DOCUMENT_SIZE_BYTES,
    files: 1
  }
});

// Asegurar directorio de sesiones de ingesta y uploads
if (!fs.existsSync(SESSIONS_DIR)) {
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
}
if (!fs.existsSync('uploads/temp')) {
  fs.mkdirSync('uploads/temp', { recursive: true });
}

// ============================================================================
// MIDDLEWARE DE MONITOREO DE ACCESOS (Requisito 3.2) Y AUTORIZACIÓN RBAC / JWT (Requisito 6.1 & 8)
// ============================================================================

/**
 * Extrae y verifica el token Bearer JWT de la petición, comprobando también que no haya sido revocado
 */
async function extractVerifiedAuth(req) {
  const authHeader = req.headers.authorization || '';
  let tokenStr = null;
  if (authHeader.startsWith('Bearer ')) {
    tokenStr = authHeader.slice(7).trim();
  } else if (req.headers['x-access-token']) {
    tokenStr = String(req.headers['x-access-token']).trim();
  }

  if (!tokenStr) return { authenticated: false, error: 'NO_TOKEN' };

  const verification = verifyJwt(tokenStr);
  if (!verification.valid) {
    return { authenticated: false, error: verification.error };
  }

  const { payload } = verification;

  // Verificar si el token está en la lista de revocados
  if (payload.tid || payload.jti) {
    const dbTokens = await getTokensFromDb();
    const record = dbTokens.find(t => t.tokenId === payload.tid || t.tokenId === payload.jti);
    if (record && record.estado === 'REVOCADO') {
      return { authenticated: false, error: 'TOKEN_REVOKED' };
    }
  }

  return { authenticated: true, user: payload };
}

/**
 * Middleware RBAC: exige un JWT válido con uno de los roles y scopes autorizados (Principio de mínimo privilegio)
 */
function requireAuth(allowedRoles = ['admin'], requiredScope = null) {
  return async (req, res, next) => {
    try {
      const auth = await extractVerifiedAuth(req);
      if (!auth.authenticated) {
        await recordAuditInDb({
          tipo: 'ACCESO_DENEGADO_API',
          usuario: 'no_autenticado',
          ip: getClientIp(req),
          accion: `Intento de acceso sin token válido a ${req.method} ${req.originalUrl} (${auth.error})`
        });
        return res.status(401).json({
          success: false,
          error: 'No autorizado. Se requiere un token de acceso válido y vigente.'
        });
      }

      const userRole = auth.user.role || auth.user.rol || 'viewer';
      if (!allowedRoles.includes(userRole)) {
        await recordAuditInDb({
          tipo: 'VIOLACION_RBAC',
          usuario: auth.user.sub || auth.user.cli || userRole,
          ip: getClientIp(req),
          accion: `Rol '${userRole}' intentó ejecutar ${req.method} ${req.originalUrl} (requiere: ${allowedRoles.join(',')})`
        });
        return res.status(403).json({
          success: false,
          error: 'Permisos insuficientes para realizar esta operación (RBAC).'
        });
      }

      if (requiredScope && Array.isArray(auth.user.scopes) && !auth.user.scopes.includes(requiredScope) && !auth.user.scopes.includes('*')) {
        return res.status(403).json({
          success: false,
          error: 'El token no posee el permiso específico (scope) requerido para esta operación.'
        });
      }

      req.authUser = auth.user;
      next();
    } catch (err) {
      await recordErrorInDb('AUTH_MIDDLEWARE', err.message);
      res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
    }
  };
}

// ============================================================================
// ENDPOINTS DE AUTENTICACIÓN, CAPTCHA, BLOQUEO, MFA Y OAUTH 2.0 / JWT (Requisitos 6 y 8)
// ============================================================================

// 6.5 Obtener reto CAPTCHA firmado contra accesos automatizados
router.get('/auth/captcha', (req, res) => {
  try {
    const challenge = generateCaptchaChallenge();
    res.json({
      success: true,
      captchaToken: challenge.captchaToken,
      question: challenge.question,
      imageDataUrl: challenge.imageDataUrl,
      expiresAt: challenge.expiresAt
    });
  } catch (err) {
    recordErrorInDb('AUTH_CAPTCHA_GEN', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// Consultar estado público de seguridad (si MFA está activo, sin exponer secretos)
router.get('/auth/status', async (req, res) => {
  try {
    const clientIp = getClientIp(req);
    const lockout = checkAccountLockout(clientIp);
    const mfa = await getMfaConfigFromDb();
    const auth = await extractVerifiedAuth(req);

    res.json({
      success: true,
      mfaEnabled: mfa.enabled,
      locked: lockout.locked,
      remainingAttempts: lockout.remainingAttempts,
      authenticated: auth.authenticated,
      role: auth.authenticated ? (auth.user.role || auth.user.rol) : null
    });
  } catch (err) {
    await recordErrorInDb('AUTH_STATUS', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// 6.1, 6.2, 6.4, 6.5, 6.6, 8: Inicio de sesión administrativo con CAPTCHA, Lockout, PBKDF2, MFA y emisión de JWT + Refresh Token
router.post('/auth/login', async (req, res) => {
  const clientIp = getClientIp(req);
  try {
    const { username = 'meta-admin', password, captchaToken, captchaAnswer, mfaCode } = req.body || {};

    // 1. Verificar bloqueo de cuenta por intentos fallidos consecutivos (Requisito 6.4)
    const lockoutStatus = checkAccountLockout(clientIp);
    if (lockoutStatus.locked) {
      await recordAuditInDb({
        tipo: 'LOGIN_BLOQUEADO',
        usuario: username,
        ip: clientIp,
        accion: 'Intento de inicio de sesión rechazado por cuenta bloqueada temporalmente.'
      });
      return res.status(429).json({
        success: false,
        locked: true,
        error: lockoutStatus.error
      });
    }

    // 2. Verificar CAPTCHA contra accesos automatizados (Requisito 6.5)
    const captchaCheck = verifyCaptchaChallenge(captchaToken, captchaAnswer);
    if (!captchaCheck.valid) {
      return res.status(400).json({
        success: false,
        error: captchaCheck.error
      });
    }

    // 3. Verificar contraseña contra hash PBKDF2-SHA512 (Requisito 2.3)
    const isPasswordValid = await verifyMasterPassInDb(password);
    if (!isPasswordValid) {
      const failInfo = recordFailedLoginAttempt(clientIp);
      await recordAuditInDb({
        tipo: 'LOGIN_FALLIDO',
        usuario: username,
        ip: clientIp,
        accion: `Contraseña incorrecta. Intentos restantes antes de bloqueo: ${failInfo.remainingAttempts}`
      });
      return res.status(401).json({
        success: false,
        locked: failInfo.locked,
        remainingAttempts: failInfo.remainingAttempts,
        error: failInfo.locked
          ? 'La cuenta se ha bloqueado automáticamente tras 5 intentos fallidos consecutivos.'
          : `Credenciales inválidas. Intentos restantes: ${failInfo.remainingAttempts}.`
      });
    }

    // 4. Verificar Autenticación Multifactor (MFA TOTP) si está activa (Requisito 6.6)
    const mfaConfig = await getMfaConfigFromDb();
    if (mfaConfig.enabled && mfaConfig.secret) {
      if (!mfaCode) {
        return res.status(200).json({
          success: false,
          mfaRequired: true,
          error: 'Ingrese el código de 6 dígitos de su aplicación de Autenticación Multifactor (MFA).'
        });
      }
      const isTotpValid = verifyTotpCode(mfaConfig.secret, mfaCode);
      if (!isTotpValid) {
        recordFailedLoginAttempt(clientIp);
        await recordAuditInDb({
          tipo: 'MFA_FALLIDO',
          usuario: username,
          ip: clientIp,
          accion: 'Código MFA TOTP inválido durante inicio de sesión.'
        });
        return res.status(401).json({
          success: false,
          mfaRequired: true,
          error: 'Código MFA inválido o expirado.'
        });
      }
    }

    // 5. Éxito: limpiar contador de intentos fallidos y emitir tokens OAuth 2.0 / JWT con tiempo de vida limitado
    clearFailedLoginAttempts(clientIp);

    const accessTokenObj = signJwt(
      {
        sub: username,
        role: 'admin',
        scopes: ['playbooks:read', 'playbooks:write', 'dictionary:write', 'tokens:manage', 'audit:read', 'ingest:write', 'settings:write'],
        token_use: 'access'
      },
      3600 // 1 hora de vida para el access_token
    );

    const refreshTokenObj = signJwt(
      {
        sub: username,
        role: 'admin',
        scopes: ['auth:refresh'],
        token_use: 'refresh'
      },
      7 * 24 * 3600 // 7 días para renovación segura
    );

    await recordAuditInDb({
      tipo: 'LOGIN_EXITOSO',
      usuario: username,
      ip: clientIp,
      accion: 'Inicio de sesión administrativo exitoso con emisión de JWT.'
    });

    // Configurar cookie con atributo Secure, HttpOnly y SameSite=Strict (Requisito 1.2)
    res.setHeader(
      'Set-Cookie',
      `pvks_session_jwt=${accessTokenObj.token}; Path=/; Max-Age=3600; Secure; HttpOnly; SameSite=Strict`
    );

    res.json({
      success: true,
      token_type: 'Bearer',
      access_token: accessTokenObj.token,
      refresh_token: refreshTokenObj.token,
      expires_in: accessTokenObj.expiresIn,
      expires_at: accessTokenObj.expiresAt,
      role: 'admin'
    });
  } catch (err) {
    await recordErrorInDb('AUTH_LOGIN', err.message, { ip: clientIp });
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// 8. Renovación segura de tokens mediante flujo OAuth 2.0 (grant_type = refresh_token)
router.post('/auth/refresh', async (req, res) => {
  const clientIp = getClientIp(req);
  try {
    const { refresh_token, grant_type = 'refresh_token' } = req.body || {};
    if (grant_type !== 'refresh_token' || !refresh_token) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere grant_type=refresh_token y un refresh_token válido.'
      });
    }

    const verification = verifyJwt(refresh_token);
    if (!verification.valid || verification.payload?.token_use !== 'refresh') {
      return res.status(401).json({
        success: false,
        error: 'El token de renovación es inválido o ha expirado.'
      });
    }

    // Verificar que el token no esté revocado
    const dbTokens = await getTokensFromDb();
    const record = dbTokens.find(t => t.tokenId === verification.payload.jti || t.tokenId === verification.payload.tid);
    if (record && record.estado === 'REVOCADO') {
      return res.status(401).json({
        success: false,
        error: 'El token ha sido revocado.'
      });
    }

    const { sub, role = 'viewer', playbookId = null } = verification.payload;
    const scopes = role === 'admin'
      ? ['playbooks:read', 'playbooks:write', 'dictionary:write', 'tokens:manage', 'audit:read', 'ingest:write', 'settings:write']
      : ['playbooks:read'];

    const newAccess = signJwt(
      {
        sub,
        role,
        playbookId,
        scopes,
        token_use: 'access'
      },
      3600
    );

    await recordAuditInDb({
      tipo: 'TOKEN_RENOVADO',
      usuario: sub || role,
      ip: clientIp,
      accion: 'Renovación de token de acceso mediante flujo OAuth 2.0 refresh_token.'
    });

    res.json({
      success: true,
      token_type: 'Bearer',
      access_token: newAccess.token,
      expires_in: newAccess.expiresIn,
      expires_at: newAccess.expiresAt
    });
  } catch (err) {
    await recordErrorInDb('AUTH_REFRESH', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// 6.3 Cambio / Recuperación de contraseña maestra con validación de 14+ caracteres, complejidad y CAPTCHA
router.post('/auth/change-password', requireAuth(['admin'], 'settings:write'), async (req, res) => {
  const clientIp = getClientIp(req);
  try {
    const { currentPassword, newPassword, captchaToken, captchaAnswer } = req.body || {};

    // Si incluye CAPTCHA (flujo con protección anti-automatización), validarlo
    if (captchaToken) {
      const captchaRes = verifyCaptchaChallenge(captchaToken, captchaAnswer);
      if (!captchaRes.valid) {
        return res.status(400).json({ success: false, error: captchaRes.error });
      }
    }

    if (currentPassword) {
      const currentOk = await verifyMasterPassInDb(currentPassword);
      if (!currentOk) {
        return res.status(401).json({ success: false, error: 'La contraseña actual proporcionada es incorrecta.' });
      }
    }

    // Validar política de contraseña segura (Mínimo 14 caracteres, mayúsculas, minúsculas, números y especiales)
    const strength = validatePasswordStrength(newPassword);
    if (!strength.valid) {
      return res.status(400).json({ success: false, error: strength.error });
    }

    await saveMasterPassToDb(newPassword);
    await recordAuditInDb({
      tipo: 'CAMBIO_CONTRASENA',
      usuario: req.authUser?.sub || 'meta-admin',
      ip: clientIp,
      accion: 'Contraseña maestra actualizada cumpliendo política de complejidad (14+ caracteres y hashing PBKDF2).'
    });

    res.json({
      success: true,
      message: 'Contraseña actualizada y almacenada con hash PBKDF2-SHA512 exitosamente.'
    });
  } catch (err) {
    await recordErrorInDb('AUTH_CHANGE_PASS', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// 6.6 Configurar / Activar Autenticación Multifactor (MFA TOTP)
router.post('/auth/mfa/setup', requireAuth(['admin'], 'settings:write'), async (req, res) => {
  try {
    const secret = generateTotpSecret();
    const otpauthUrl = `otpauth://totp/ToolsPVKS:MetaAdmin?secret=${secret}&issuer=ToolsPVKS`;
    // Guardar secreto pendiente de activación
    const current = await getMfaConfigFromDb();
    await saveMfaConfigToDb({ enabled: current.enabled, secret });

    res.json({
      success: true,
      secret,
      otpauthUrl,
      sampleCurrentCode: generateTotpCode(secret)
    });
  } catch (err) {
    await recordErrorInDb('AUTH_MFA_SETUP', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

router.post('/auth/mfa/verify', requireAuth(['admin'], 'settings:write'), async (req, res) => {
  const clientIp = getClientIp(req);
  try {
    const { code, enable = true } = req.body || {};
    const mfa = await getMfaConfigFromDb();
    if (!mfa.secret) {
      return res.status(400).json({ success: false, error: 'Primero debe generar un secreto MFA.' });
    }

    if (enable && !verifyTotpCode(mfa.secret, code)) {
      return res.status(400).json({ success: false, error: 'El código de verificación TOTP de 6 dígitos es incorrecto.' });
    }

    await saveMfaConfigToDb({ enabled: Boolean(enable), secret: mfa.secret });
    await recordAuditInDb({
      tipo: enable ? 'MFA_ACTIVADO' : 'MFA_DESACTIVADO',
      usuario: req.authUser?.sub || 'meta-admin',
      ip: clientIp,
      accion: `Autenticación Multifactor (MFA TOTP) ${enable ? 'habilitada' : 'deshabilitada'}.`
    });

    res.json({
      success: true,
      mfaEnabled: Boolean(enable),
      message: enable ? 'Autenticación Multifactor (MFA) activada correctamente.' : 'MFA desactivado.'
    });
  } catch (err) {
    await recordErrorInDb('AUTH_MFA_VERIFY', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// ============================================================================
// 5. INGESTIÓN DE ARCHIVOS CON VALIDACIÓN DE EXTENSIÓN, TAMAÑO Y CONTENIDO + CIFRADO AES-256
// ============================================================================
router.post('/ingest/extract', requireAuth(['admin'], 'ingest:write'), (req, res, next) => {
  upload.single('file')(req, res, (multerErr) => {
    if (multerErr) {
      return res.status(400).json({
        success: false,
        error: multerErr.code === 'LIMIT_FILE_SIZE'
          ? 'El archivo excede el límite máximo permitido de 15 MB.'
          : 'Error en la carga del archivo.'
      });
    }
    next();
  });
}, async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: 'No se subió ningún archivo' });
  }

  const filePath = req.file.path;
  try {
    const dataBuffer = fs.readFileSync(filePath);

    // Requisito 5: Validar extensión, tamaño y contenido binario (magic bytes)
    const validation = validateUploadedDocument(req.file, dataBuffer);
    if (!validation.valid) {
      fs.unlink(filePath, () => {});
      await recordAuditInDb({
        tipo: 'ARCHIVO_RECHAZADO',
        usuario: req.authUser?.sub || 'admin',
        ip: getClientIp(req),
        accion: `Archivo rechazado (${req.file.originalname}): ${validation.error}`
      });
      return res.status(400).json({ success: false, error: validation.error });
    }

    const safeOriginalName = validation.sanitizedName;
    let text = '';

    if (safeOriginalName.toLowerCase().endsWith('.pdf')) {
      const p = new pdfParseModule.PDFParse({ data: new Uint8Array(dataBuffer) });
      await p.load();
      const pdfResult = await p.getText();
      text = pdfResult.text;
    } else if (
      safeOriginalName.toLowerCase().endsWith('.txt') ||
      safeOriginalName.toLowerCase().endsWith('.md') ||
      safeOriginalName.toLowerCase().endsWith('.csv') ||
      safeOriginalName.toLowerCase().endsWith('.json')
    ) {
      text = dataBuffer.toString('utf-8');
    } else {
      officeParser.setDecompressionLocation('uploads/temp');
      text = await officeParser.parseOfficeAsync(filePath);
    }

    // Sanitizar el texto extraído contra inyección de scripts (Requisito 4)
    const cleanText = sanitizeInput(text || '');

    // Generar sessionId único
    const cleanSlug = safeOriginalName.replace(/\.[^/.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30) || 'doc';
    const sessionId = `${cleanSlug}-${Date.now().toString(36)}`;
    const sessionPath = path.join(SESSIONS_DIR, sessionId);
    const inputsPath = path.join(sessionPath, 'inputs');

    fs.mkdirSync(inputsPath, { recursive: true });

    // Guardar texto extraído cifrado en reposo con AES-256-GCM (Requisito 2.2)
    fs.writeFileSync(path.join(sessionPath, 'raw_text.enc'), encryptAES256(cleanText), 'utf-8');

    const sessionMeta = {
      sessionId,
      originalName: safeOriginalName,
      fileSize: req.file.size,
      charCount: cleanText.length,
      encryption: 'AES-256-GCM',
      createdAt: new Date().toISOString(),
      status: 'extracted_pending_synthesis'
    };
    fs.writeFileSync(path.join(sessionPath, 'session_meta.json'), JSON.stringify(sessionMeta, null, 2), 'utf-8');

    // Limpiar archivo temporal de multer
    fs.unlink(filePath, () => {});

    await recordAuditInDb({
      tipo: 'ARCHIVO_PROCESADO',
      usuario: req.authUser?.sub || 'admin',
      ip: getClientIp(req),
      accion: `Extracción y cifrado AES-256 exitosos para archivo ${safeOriginalName} (${req.file.size} bytes)`
    });

    res.json({
      success: true,
      text: cleanText,
      sessionId,
      originalName: safeOriginalName,
      charCount: cleanText.length
    });
  } catch (error) {
    await recordErrorInDb('INGEST_EXTRACT', error.message, { file: req.file?.originalname });
    if (req.file && req.file.path) {
      fs.unlink(req.file.path, () => {});
    }
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// Guardar borrador FPO en la sesión (Cifrado con AES-256) y sincronizar con base de datos
router.post('/ingest/save-draft', requireAuth(['admin'], 'ingest:write'), async (req, res) => {
  try {
    const { sessionId, playbookProject, dataset } = req.body;
    if (!playbookProject || !playbookProject.id) {
      return res.status(400).json({ success: false, error: 'Datos de proyecto incompletos' });
    }

    const safeSessionId = sessionId ? String(sessionId).replace(/[^a-zA-Z0-9_-]/g, '') : null;
    if (safeSessionId) {
      const sessionPath = path.join(SESSIONS_DIR, safeSessionId);
      if (fs.existsSync(sessionPath)) {
        fs.writeFileSync(
          path.join(sessionPath, 'fpo_playbook_meta.enc'),
          encryptAES256(playbookProject),
          'utf-8'
        );
        fs.writeFileSync(
          path.join(sessionPath, 'fpo_dataset.enc'),
          encryptAES256(dataset || {}),
          'utf-8'
        );
      }
    }

    if (dataset) {
      await savePlaybookDataToDb(playbookProject.id, dataset);
    }

    await recordAuditInDb({
      tipo: 'BORRADOR_GUARDADO',
      usuario: req.authUser?.sub || 'admin',
      ip: getClientIp(req),
      accion: `Guardado cifrado AES-256 de Playbook ${playbookProject.id}`
    });

    res.json({ success: true, message: 'Borrador FPO guardado y cifrado exitosamente' });
  } catch (err) {
    await recordErrorInDb('INGEST_SAVE_DRAFT', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// Listar sesiones de ingesta registradas (Solo Admin)
router.get('/ingest/sessions', requireAuth(['admin'], 'ingest:write'), async (req, res) => {
  try {
    if (!fs.existsSync(SESSIONS_DIR)) {
      return res.json({ success: true, sessions: [] });
    }
    const dirs = fs.readdirSync(SESSIONS_DIR);
    const sessions = [];
    dirs.forEach(d => {
      const metaPath = path.join(SESSIONS_DIR, d, 'session_meta.json');
      if (fs.existsSync(metaPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
          sessions.push(meta);
        } catch {}
      }
    });
    res.json({ success: true, sessions });
  } catch (err) {
    await recordErrorInDb('INGEST_LIST_SESSIONS', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// ============================================================================
// 3.3 HEALTH CHECK SEGURO (Sin exponer rutas internas, errores técnicos ni credenciales)
// ============================================================================
router.get('/health', (_req, res) => {
  const dbInfo = getDbStatus();
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    storageMode: dbInfo.storageMode,
    postgresActive: dbInfo.postgresActive,
    securityControls: {
      headers: 'OWASP-Compliant (CSP, HSTS, X-Content-Type-Options)',
      encryptionAtRest: dbInfo.encryptionAtRest,
      passwordHashing: dbInfo.passwordHashing,
      apiAuth: 'OAuth2 / JWT Bearer (HS256)'
    }
  });
});

// ============================================================================
// DICCIONARIO DE COPYS (Lectura para la UI, Escritura exclusiva con JWT Admin)
// ============================================================================
router.get('/dictionary', async (_req, res) => {
  try {
    const dict = await getDictionaryFromDb();
    res.json({ success: true, dictionary: dict });
  } catch (err) {
    await recordErrorInDb('API_DICTIONARY_GET', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

router.post('/dictionary', requireAuth(['admin'], 'dictionary:write'), async (req, res) => {
  try {
    const { dictionary } = req.body;
    if (!dictionary || typeof dictionary !== 'object') {
      return res.status(400).json({ success: false, error: 'Diccionario inválido' });
    }
    await saveDictionaryToDb(dictionary);
    await recordAuditInDb({
      tipo: 'DICCIONARIO_ACTUALIZADO',
      usuario: req.authUser?.sub || 'admin',
      ip: getClientIp(req),
      accion: 'Actualización de diccionario estructural de la Suite.'
    });
    res.json({ success: true, message: 'Diccionario persistido con éxito' });
  } catch (err) {
    await recordErrorInDb('API_DICTIONARY_POST', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// ============================================================================
// PLAYBOOK DATASETS (Lectura supervisada, Escritura protegida por RBAC Admin)
// ============================================================================
router.get('/playbooks/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const data = await getPlaybookDataFromDb(id);
    if (!data) {
      return res.status(404).json({ success: false, error: 'Playbook no encontrado' });
    }
    await recordAuditInDb({
      tipo: 'CONSULTA_PLAYBOOK',
      usuario: 'lectura_web',
      ip: getClientIp(req),
      playbookId: id,
      accion: `Consulta de datos del Playbook ${id}`
    });
    res.json({ success: true, data });
  } catch (err) {
    await recordErrorInDb('API_PLAYBOOK_GET', err.message, { playbookId: req.params?.id });
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

router.post('/playbooks/:id', requireAuth(['admin'], 'playbooks:write'), async (req, res) => {
  try {
    const { id } = req.params;
    const { data } = req.body;
    if (!data || typeof data !== 'object') {
      return res.status(400).json({ success: false, error: 'Datos de Playbook inválidos' });
    }
    await savePlaybookDataToDb(id, data);
    await recordAuditInDb({
      tipo: 'MODIFICACION_PLAYBOOK',
      usuario: req.authUser?.sub || 'admin',
      ip: getClientIp(req),
      playbookId: id,
      accion: `Actualización cifrada AES-256 de Playbook ${id}`
    });
    res.json({ success: true, message: `Playbook ${id} persistido y cifrado con éxito` });
  } catch (err) {
    await recordErrorInDb('API_PLAYBOOK_POST', err.message, { playbookId: req.params?.id });
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// ============================================================================
// 8. TOKENS BLINDADOS JWT PARA CLIENTES (Emisión, Validación y Revocación Inmediata)
// ============================================================================
router.get('/tokens', requireAuth(['admin'], 'tokens:manage'), async (_req, res) => {
  try {
    const tokens = await getTokensFromDb();
    res.json({ success: true, tokens });
  } catch (err) {
    await recordErrorInDb('API_TOKENS_GET', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

router.post('/tokens', requireAuth(['admin'], 'tokens:manage'), async (req, res) => {
  try {
    const { token } = req.body;
    if (!token || !token.tokenId) {
      return res.status(400).json({ success: false, error: 'Token inválido' });
    }

    // Firmar criptográficamente el token de cliente como un JWT con scopes de mínimo privilegio (Requisito 8)
    const expSeconds = token.fechaExpiracion
      ? Math.max(60, Math.floor((new Date(token.fechaExpiracion).getTime() - Date.now()) / 1000))
      : 30 * 24 * 3600;

    const role = token.rol === 'reviewer' ? 'reviewer' : 'viewer';
    const scopes = role === 'reviewer'
      ? [`playbook:${token.playbookId}:read`, `playbook:${token.playbookId}:export`]
      : [`playbook:${token.playbookId}:read`];

    const signedClientJwt = signJwt(
      {
        jti: token.tokenId,
        tid: token.tokenId,
        pid: token.playbookId,
        cli: token.clienteDestino,
        rol: role,
        role,
        scopes,
        res: token.restrictToPlaybook ? 1 : 0,
        token_use: 'client_share'
      },
      expSeconds
    );

    const recordToSave = {
      ...token,
      jwtToken: signedClientJwt.token
    };

    await saveTokenToDb(recordToSave);
    await recordAuditInDb({
      tipo: 'TOKEN_EMITIDO',
      usuario: req.authUser?.sub || 'admin',
      ip: getClientIp(req),
      tokenId: token.tokenId,
      playbookId: token.playbookId,
      accion: `Emisión de JWT de cliente (${role}) para ${token.clienteDestino} con scopes: ${scopes.join(', ')}`
    });

    res.json({
      success: true,
      message: 'Token JWT firmado y guardado en la nube',
      jwtToken: signedClientJwt.token
    });
  } catch (err) {
    await recordErrorInDb('API_TOKENS_POST', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// Validar un token de cliente en el servidor (comprobando firma JWT, expiración y estado de revocación)
router.post('/tokens/validate', async (req, res) => {
  try {
    const { token } = req.body || {};
    if (!token) {
      return res.status(400).json({ success: false, valid: false, error: 'NO_TOKEN' });
    }

    const dbTokens = await getTokensFromDb();

    // Si es un JWT firmado (3 segmentos separados por punto)
    if (String(token).split('.').length === 3) {
      const verified = verifyJwt(token);
      if (!verified.valid) {
        return res.json({
          success: true,
          valid: false,
          error: verified.error,
          mensaje: verified.error === 'TOKEN_EXPIRED'
            ? 'El periodo de vigencia de este enlace de consulta ha finalizado.'
            : 'La firma criptográfica del enlace no es válida.'
        });
      }
      const tid = verified.payload.tid || verified.payload.jti;
      const record = dbTokens.find(t => t.tokenId === tid);
      if (record && record.estado === 'REVOCADO') {
        return res.json({
          success: true,
          valid: false,
          error: 'REVOCADO',
          mensaje: 'Este enlace de acceso ha sido revocado inmediatamente por el administrador.'
        });
      }

      await recordAuditInDb({
        tipo: 'ACCESO_TOKEN_CLIENTE',
        usuario: verified.payload.cli || 'cliente',
        ip: getClientIp(req),
        tokenId: tid,
        playbookId: verified.payload.pid,
        accion: `Acceso autenticado con JWT de cliente al Playbook ${verified.payload.pid}`
      });

      return res.json({
        success: true,
        valid: true,
        tokenRecord: record || {
          tokenId: tid,
          playbookId: verified.payload.pid,
          clienteDestino: verified.payload.cli,
          rol: verified.payload.rol || 'viewer',
          restrictToPlaybook: verified.payload.res === 1
        }
      });
    }

    // Compatibilidad con tokens Base64 registrados previamente en la base de datos
    const matched = dbTokens.find(t => t.encodedToken === token || t.tokenId === token);
    if (!matched) {
      return res.json({
        success: true,
        valid: false,
        error: 'TOKEN_NO_REGISTRADO',
        mensaje: 'El enlace proporcionado no está registrado o no es válido.'
      });
    }
    if (matched.estado === 'REVOCADO') {
      return res.json({
        success: true,
        valid: false,
        error: 'REVOCADO',
        mensaje: 'Este enlace de acceso ha sido revocado por el administrador.'
      });
    }
    if (matched.fechaExpiracion && new Date() > new Date(matched.fechaExpiracion)) {
      return res.json({
        success: true,
        valid: false,
        error: 'EXPIRADO',
        mensaje: 'El periodo de vigencia de este enlace ha finalizado.'
      });
    }

    await recordAuditInDb({
      tipo: 'ACCESO_TOKEN_CLIENTE',
      usuario: matched.clienteDestino || 'cliente',
      ip: getClientIp(req),
      tokenId: matched.tokenId,
      playbookId: matched.playbookId,
      accion: `Acceso validado al Playbook ${matched.playbookId}`
    });

    return res.json({
      success: true,
      valid: true,
      tokenRecord: matched
    });
  } catch (err) {
    await recordErrorInDb('API_TOKEN_VALIDATE', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// Revocación inmediata de token (Requisito 8)
router.post('/tokens/:id/revoke', requireAuth(['admin'], 'tokens:manage'), async (req, res) => {
  try {
    const { id } = req.params;
    await revokeTokenInDb(id);
    await recordAuditInDb({
      tipo: 'TOKEN_REVOCADO',
      usuario: req.authUser?.sub || 'admin',
      ip: getClientIp(req),
      tokenId: id,
      accion: `Revocación inmediata del token ${id}`
    });
    res.json({ success: true, message: `Token ${id} revocado inmediatamente en la nube` });
  } catch (err) {
    await recordErrorInDb('API_TOKEN_REVOKE', err.message, { tokenId: req.params?.id });
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// ============================================================================
// 3.1 & 3.2 BITÁCORA DE AUDITORÍA DE ACCESOS Y REGISTRO DE ERRORES
// ============================================================================
router.get('/audit', requireAuth(['admin'], 'audit:read'), async (_req, res) => {
  try {
    const logs = await getAuditLogsFromDb();
    res.json({ success: true, logs });
  } catch (err) {
    await recordErrorInDb('API_AUDIT_GET', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

router.post('/audit', async (req, res) => {
  try {
    const { event } = req.body;
    if (!event || typeof event !== 'object') {
      return res.status(400).json({ success: false, error: 'Evento de auditoría inválido' });
    }
    // Inyectar siempre la dirección IP real detectada por el servidor (Requisito 3.2)
    await recordAuditInDb({
      ...event,
      ip: getClientIp(req),
      usuario: event.usuario || event.cliente || 'usuario_web'
    });
    res.json({ success: true, message: 'Evento de auditoría registrado' });
  } catch (err) {
    await recordErrorInDb('API_AUDIT_POST', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// Endpoint para que el frontend (ViewErrorBoundary) registre errores técnicos sin exponerlos al usuario (Requisito 3.1)
router.post('/errors', async (req, res) => {
  try {
    const { modulo = 'FRONTEND_UI', descripcionTecnica = 'Error en cliente', detalles = {} } = req.body || {};
    await recordErrorInDb(modulo, descripcionTecnica, {
      ...detalles,
      ip: getClientIp(req)
    });
    res.json({ success: true });
  } catch {
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

router.get('/errors', requireAuth(['admin'], 'audit:read'), async (_req, res) => {
  try {
    const errors = await getErrorLogsFromDb();
    res.json({ success: true, errors });
  } catch (err) {
    await recordErrorInDb('API_ERRORS_GET', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

// ============================================================================
// CONFIGURACIONES DE CONTRASEÑA MAESTRA (Solo actualización segura con PBKDF2, NUNCA lectura en texto plano)
// ============================================================================
router.get('/settings/master-pass', (_req, res) => {
  // Por cumplimiento del Requisito 2.3 y 6.3, jamás se expone la contraseña ni su hash por GET
  res.status(403).json({
    success: false,
    error: 'Por políticas de seguridad, las contraseñas están hasheadas con PBKDF2 y no pueden ser consultadas.'
  });
});

router.post('/settings/master-pass', requireAuth(['admin'], 'settings:write'), async (req, res) => {
  try {
    const { masterPass } = req.body || {};
    const strength = validatePasswordStrength(masterPass);
    if (!strength.valid) {
      return res.status(400).json({ success: false, error: strength.error });
    }
    await saveMasterPassToDb(masterPass);
    await recordAuditInDb({
      tipo: 'CAMBIO_CONTRASENA',
      usuario: req.authUser?.sub || 'admin',
      ip: getClientIp(req),
      accion: 'Actualización de contraseña maestra con hash PBKDF2-SHA512.'
    });
    res.json({ success: true, message: 'Contraseña maestra actualizada de forma segura.' });
  } catch (err) {
    await recordErrorInDb('API_MASTER_PASS_POST', err.message);
    res.status(500).json({ success: false, error: GENERIC_ERROR_MESSAGE });
  }
});

export default router;
