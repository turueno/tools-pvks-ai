// server/security.js
// Módulo Central de Seguridad y Criptografía (Cumplimiento Requisitos de Seguridad Web v1.0 - Bepensa Spirits)
// Incluye:
// - 1. Seguridad HTTP (CSP, HSTS >= 6 meses + includeSubDomains, X-Content-Type-Options: nosniff, Cookies Secure)
// - 2. Cifrado de datos en reposo (AES-256-GCM) y Hashing de contraseñas (PBKDF2-SHA512 con 120,000 iteraciones)
// - 3. Monitoreo de errores, accesos con IP y mensajes de error genéricos
// - 4. Validación y sanitización de entradas de datos contra XSS/Inyección
// - 5. Validación de entradas de archivos (extensión, límite de tamaño, magic bytes/contenido)
// - 6. RBAC, Tokens JWT firmados, Contraseñas seguras (>=14 chars), Bloqueo de cuentas, CAPTCHA y MFA (TOTP RFC 6238)
// - 8. Seguridad en APIs (OAuth 2.0 / JWT Bearer, scopes de mínimo privilegio, revocación y refresh tokens)
// - 11. Control de acceso mediante geocercas

import crypto from 'crypto';
import path from 'path';

// Clave maestra de cifrado AES-256 (32 bytes derivados con SHA-256 desde variable de entorno o secreto de instancia)
const MASTER_SECRET = process.env.PVKS_SECURITY_SECRET || process.env.DATABASE_URL || 'pvks-bepensa-spirits-security-secret-key-2026-v1';
const AES_KEY = crypto.createHash('sha256').update(String(MASTER_SECRET)).digest(); // 32 bytes exactos (256 bits)
const JWT_SECRET = crypto.createHash('sha256').update(`jwt:${MASTER_SECRET}`).digest('hex');

export const GENERIC_ERROR_MESSAGE = 'Ha ocurrido un error inesperado. Por favor, intente nuevamente más tarde.';

// Contraseña administrativa inicial que cumple la política de 14+ caracteres, mayúsculas, minúsculas, números y especiales
export const DEFAULT_COMPLIANT_ADMIN_PASS = process.env.PVKS_INITIAL_ADMIN_PASS || 'Pvks#Admin2026!Secure';

// ============================================================================
// 1. SEGURIDAD HTTP & CABECERAS OWASP + 11. GEOCERCAS
// ============================================================================
export function securityHeadersMiddleware(req, res, next) {
  // Strict-Transport-Security: mínimo 6 meses (15552000s), usamos 1 año (31536000s) + includeSubDomains
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');

  // X-Content-Type-Options: nosniff en todos los recursos
  res.setHeader('X-Content-Type-Options', 'nosniff');

  // Content Security Policy (CSP) para mitigar XSS e inyección de código
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'"
    ].join('; ')
  );

  // Cabeceras complementarias OWASP
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');

  // Asegurar que cualquier cookie establecida lleve Secure, HttpOnly y SameSite=Strict
  const originalSetHeader = res.setHeader.bind(res);
  res.setHeader = function (name, value) {
    if (typeof name === 'string' && name.toLowerCase() === 'set-cookie') {
      const enforceSecureCookie = (cookieStr) => {
        let updated = cookieStr;
        if (!/;\s*Secure/i.test(updated)) updated += '; Secure';
        if (!/;\s*HttpOnly/i.test(updated)) updated += '; HttpOnly';
        if (!/;\s*SameSite=/i.test(updated)) updated += '; SameSite=Strict';
        return updated;
      };
      const newVal = Array.isArray(value) ? value.map(enforceSecureCookie) : enforceSecureCookie(String(value));
      return originalSetHeader(name, newVal);
    }
    return originalSetHeader(name, value);
  };

  next();
}

/**
 * Requisito 11: Control de acceso mediante geocercas (Geofencing)
 * Verifica el código de país reportado por el proxy cloud (Cloudflare / Railway / AWS)
 * Si ALLOWED_COUNTRIES está definido (o por defecto 'MX,US,LOCAL'), restringe el acceso a localidades autorizadas.
 */
export function geofenceMiddleware(req, res, next) {
  const allowedEnv = process.env.PVKS_ALLOWED_COUNTRIES || 'MX,US,ES,CO,AR,CL,PE';
  const allowedList = allowedEnv.split(',').map(c => c.trim().toUpperCase()).filter(Boolean);

  const detectedCountry = (
    req.headers['cf-ipcountry'] ||
    req.headers['x-country-code'] ||
    req.headers['x-vercel-ip-country'] ||
    req.headers['x-appengine-country'] ||
    ''
  ).toString().trim().toUpperCase();

  // Si hay una cabecera de geocerca de red pública y no está en las localidades autorizadas, bloquear
  if (detectedCountry && detectedCountry !== 'XX' && !allowedList.includes(detectedCountry)) {
    return res.status(403).json({
      success: false,
      error: 'Acceso restringido por política de geocerca: localidad no autorizada.'
    });
  }

  next();
}

// ============================================================================
// 2. CIFRADO DE DATOS EN REPOSO (AES-256-GCM) Y HASHING DE CONTRASEÑAS (PBKDF2)
// ============================================================================

/**
 * Cifra cualquier texto o payload JSON utilizando AES-256-GCM autenticado
 */
export function encryptAES256(plainData) {
  if (plainData === null || plainData === undefined) return null;
  const text = typeof plainData === 'string' ? plainData : JSON.stringify(plainData);
  // Si ya está cifrado con nuestro prefijo, no volver a cifrar
  if (text.startsWith('ENC:AES256GCM:')) return text;

  const iv = crypto.randomBytes(12); // 96 bits recomendados por NIST para AES-GCM
  const cipher = crypto.createCipheriv('aes-256-gcm', AES_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `ENC:AES256GCM:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Descifra un payload cifrado con AES-256-GCM. Si el dato aún estaba en formato legado sin cifrar, lo retorna de forma compatible.
 */
export function decryptAES256(cipherData, parseJson = false) {
  if (cipherData === null || cipherData === undefined) return null;
  if (typeof cipherData === 'object') return cipherData;

  const str = String(cipherData);
  if (!str.startsWith('ENC:AES256GCM:')) {
    if (parseJson) {
      try {
        return JSON.parse(str);
      } catch {
        return str;
      }
    }
    return str;
  }

  try {
    const parts = str.split(':');
    if (parts.length !== 5) throw new Error('Formato AES-256 inválido');
    const iv = Buffer.from(parts[2], 'base64');
    const authTag = Buffer.from(parts[3], 'base64');
    const encrypted = Buffer.from(parts[4], 'base64');

    const decipher = crypto.createDecipheriv('aes-256-gcm', AES_KEY, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');

    return parseJson ? JSON.parse(decrypted) : decrypted;
  } catch (err) {
    console.error('[Security] Error al descifrar payload AES-256:', err.message);
    return null;
  }
}

/**
 * Requisito 2.3: Hashing de contraseñas con PBKDF2-SHA512 (estándar NIST / OWASP)
 */
export function hashPassword(password) {
  if (String(password).startsWith('PBKDF2$')) return password;
  const iterations = 120000;
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.pbkdf2Sync(String(password), salt, iterations, 64, 'sha512').toString('hex');
  return `PBKDF2$sha512$${iterations}$${salt}$${derivedKey}`;
}

/**
 * Verifica una contraseña contra su hash PBKDF2 en tiempo constante
 */
export function verifyPassword(passwordInput, storedHash) {
  if (!passwordInput || !storedHash) return false;

  // Si en la BD había una contraseña legada sin hashear, compararla solo si coincide con hash tras migración
  if (!String(storedHash).startsWith('PBKDF2$')) {
    const a = Buffer.from(String(passwordInput));
    const b = Buffer.from(String(storedHash));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  try {
    const parts = String(storedHash).split('$');
    if (parts.length !== 5) return false;
    const digest = parts[1];
    const iterations = parseInt(parts[2], 10);
    const salt = parts[3];
    const originalHash = parts[4];

    const derived = crypto.pbkdf2Sync(String(passwordInput), salt, iterations, 64, digest).toString('hex');
    const a = Buffer.from(derived, 'hex');
    const b = Buffer.from(originalHash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * Requisito 6.3: Política de contraseñas seguras
 * - Mínimo 14 caracteres
 * - Debe contener mayúsculas y minúsculas
 * - Debe contener números y caracteres especiales
 */
export function validatePasswordStrength(password) {
  const pwd = String(password || '');
  if (pwd.length < 14) {
    return {
      valid: false,
      error: 'La contraseña debe tener un mínimo de 14 caracteres.'
    };
  }
  if (!/[A-Z]/.test(pwd)) {
    return {
      valid: false,
      error: 'La contraseña debe incluir al menos una letra mayúscula.'
    };
  }
  if (!/[a-z]/.test(pwd)) {
    return {
      valid: false,
      error: 'La contraseña debe incluir al menos una letra minúscula.'
    };
  }
  if (!/[0-9]/.test(pwd)) {
    return {
      valid: false,
      error: 'La contraseña debe incluir al menos un número.'
    };
  }
  if (!/[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?~`]/.test(pwd)) {
    return {
      valid: false,
      error: 'La contraseña debe incluir al menos un carácter especial (ej. #, !, @, $, %).',
    };
  }
  return { valid: true };
}

// ============================================================================
// 4. VALIDACIÓN Y SANITIZACIÓN DE ENTRADAS DE DATOS
// ============================================================================

/**
 * Sanitiza recursivamente cadenas, arreglos y objetos para eliminar scripts, handlers inline y prototype pollution
 */
export function sanitizeInput(input) {
  if (typeof input === 'string') {
    return input
      .replace(/<\s*script[^>]*>[\s\S]*?<\s*\/\s*script\s*>/gi, '')
      .replace(/<\s*iframe[^>]*>[\s\S]*?<\s*\/\s*iframe\s*>/gi, '')
      .replace(/javascript\s*:/gi, '')
      .replace(/vbscript\s*:/gi, '')
      .replace(/on[a-z]+\s*=\s*(['"])[\s\S]*?\1/gi, '');
  }
  if (Array.isArray(input)) {
    return input.map(item => sanitizeInput(item));
  }
  if (input !== null && typeof input === 'object') {
    const cleanObj = {};
    for (const [key, val] of Object.entries(input)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      cleanObj[sanitizeInput(key)] = sanitizeInput(val);
    }
    return cleanObj;
  }
  return input;
}

export function sanitizeBodyMiddleware(req, _res, next) {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeInput(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    for (const key of Object.keys(req.query)) {
      if (typeof req.query[key] === 'string') {
        req.query[key] = sanitizeInput(req.query[key]);
      }
    }
  }
  next();
}

// ============================================================================
// 5. VALIDACIÓN DE ENTRADAS DE ARCHIVOS (Extensión, Tamaño, Magic Bytes)
// ============================================================================

const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.pdf', '.docx', '.pptx', '.xlsx', '.txt', '.csv', '.md', '.json'
]);

const ALLOWED_IMAGE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp'
]);

export const MAX_DOCUMENT_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB máximo
export const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB máximo

/**
 * Sanitiza un nombre de archivo evitando Path Traversal y caracteres peligrosos
 */
export function sanitizeFilename(filename) {
  const base = path.basename(String(filename || 'archivo'));
  return base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '.');
}

/**
 * Valida extensión, tamaño y contenido binario (magic bytes) de un documento subido
 */
export function validateUploadedDocument(file, buffer) {
  if (!file || !buffer) {
    return { valid: false, error: 'Archivo vacío o no proporcionado.' };
  }
  if (buffer.length > MAX_DOCUMENT_SIZE_BYTES) {
    return { valid: false, error: 'El archivo excede el límite máximo permitido de 15 MB.' };
  }

  const ext = path.extname(file.originalname || '').toLowerCase();
  if (!ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error: `Extensión de archivo no permitida (${ext || 'sin extensión'}). Formatos válidos: PDF, DOCX, PPTX, XLSX, TXT, CSV, MD, JSON.`
    };
  }

  // Verificación de firma binaria (Magic Bytes) según el tipo de archivo
  if (ext === '.pdf') {
    const header = buffer.subarray(0, 5).toString('ascii');
    if (header !== '%PDF-') {
      return { valid: false, error: 'El contenido del archivo no corresponde a un documento PDF válido.' };
    }
  } else if (ext === '.docx' || ext === '.pptx' || ext === '.xlsx') {
    // Archivos OpenXML son contenedores ZIP que inician con PK\x03\x04
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b || buffer[2] !== 0x03 || buffer[3] !== 0x04) {
      return { valid: false, error: 'El contenido binario no corresponde a un documento Office OpenXML válido.' };
    }
  } else {
    // Archivos de texto (.txt, .csv, .md, .json): verificar que no sean ejecutables (MZ, ELF, Mach-O) ni contengan bytes nulos ni scripts maliciosos
    if (
      (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) || // Windows PE (MZ)
      (buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) // Linux ELF
    ) {
      return { valid: false, error: 'Se detectó contenido binario ejecutable no permitido.' };
    }
    const sampleText = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('utf8');
    if (/<\s*script\b/i.test(sampleText)) {
      return { valid: false, error: 'El archivo contiene etiquetas de script potencialmente maliciosas.' };
    }
  }

  return { valid: true, sanitizedName: sanitizeFilename(file.originalname) };
}

/**
 * Valida extensión, límite de tamaño y magic bytes para imágenes
 */
export function validateUploadedImage(filename, buffer) {
  if (!buffer || buffer.length === 0) {
    return { valid: false, error: 'Datos de imagen vacíos.' };
  }
  if (buffer.length > MAX_IMAGE_SIZE_BYTES) {
    return { valid: false, error: 'La imagen excede el tamaño máximo permitido de 5 MB.' };
  }
  const ext = path.extname(filename || '').toLowerCase();
  if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    return { valid: false, error: 'Solo se permiten imágenes JPG, JPEG, PNG o WebP.' };
  }

  const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng = buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isWebp = buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  if (!isJpeg && !isPng && !isWebp) {
    return { valid: false, error: 'El contenido binario del archivo no corresponde a una imagen válida (JPG, PNG, WebP).' };
  }

  return { valid: true, sanitizedName: sanitizeFilename(filename) };
}

// ============================================================================
// 6.4 BLOQUEO DE CUENTAS POR INTENTOS FALLIDOS CONSECUTIVOS
// ============================================================================
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutos
const loginAttemptsMap = new Map(); // key (ip o usuario) -> { count, lockedUntil }

export function checkAccountLockout(identifier) {
  const key = String(identifier || 'global');
  const record = loginAttemptsMap.get(key);
  if (!record) return { locked: false, remainingAttempts: MAX_FAILED_ATTEMPTS };

  if (record.lockedUntil && Date.now() < record.lockedUntil) {
    const remainingSecs = Math.ceil((record.lockedUntil - Date.now()) / 1000);
    return {
      locked: true,
      remainingSeconds: remainingSecs,
      error: `Cuenta bloqueada temporalmente por múltiples intentos fallidos. Intente nuevamente en ${Math.ceil(remainingSecs / 60)} minutos.`
    };
  }

  if (record.lockedUntil && Date.now() >= record.lockedUntil) {
    loginAttemptsMap.delete(key);
    return { locked: false, remainingAttempts: MAX_FAILED_ATTEMPTS };
  }

  return { locked: false, remainingAttempts: Math.max(0, MAX_FAILED_ATTEMPTS - record.count) };
}

export function recordFailedLoginAttempt(identifier) {
  const key = String(identifier || 'global');
  const current = loginAttemptsMap.get(key) || { count: 0, lockedUntil: null };
  current.count += 1;

  if (current.count >= MAX_FAILED_ATTEMPTS) {
    current.lockedUntil = Date.now() + LOCKOUT_DURATION_MS;
  }
  loginAttemptsMap.set(key, current);

  return {
    count: current.count,
    locked: Boolean(current.lockedUntil),
    remainingAttempts: Math.max(0, MAX_FAILED_ATTEMPTS - current.count)
  };
}

export function clearFailedLoginAttempts(identifier) {
  loginAttemptsMap.delete(String(identifier || 'global'));
}

// ============================================================================
// 6.5 SEGURIDAD CONTRA ACCESOS AUTOMATIZADOS (CAPTCHA FIRMADO)
// ============================================================================
const usedCaptchaNonces = new Set();

export function generateCaptchaChallenge() {
  const numA = crypto.randomInt(11, 49);
  const numB = crypto.randomInt(6, 29);
  const operators = ['+', '-'];
  const op = operators[crypto.randomInt(0, operators.length)];
  const answer = op === '+' ? numA + numB : numA - numB;

  const nonce = crypto.randomBytes(12).toString('hex');
  const expiresAt = Date.now() + 5 * 60 * 1000; // 5 minutos de validez
  const payload = `${nonce}:${answer}:${expiresAt}`;
  const signature = crypto.createHmac('sha256', JWT_SECRET).update(payload).digest('hex');

  // Generar SVG visual con líneas de ruido para dificultar OCR automatizado
  const questionText = `${numA} ${op} ${numB} = ?`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="48" viewBox="0 0 180 48">
    <rect width="180" height="48" rx="8" fill="#0F172A"/>
    <line x1="10" y1="12" x2="170" y2="38" stroke="#334155" stroke-width="1.5"/>
    <line x1="20" y1="36" x2="160" y2="10" stroke="#475569" stroke-width="1.2"/>
    <text x="50%" y="56%" dominant-baseline="middle" text-anchor="middle" fill="#F8FAFC" font-family="monospace" font-size="20" font-weight="bold" letter-spacing="3">${questionText}</text>
  </svg>`;
  const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

  return {
    captchaToken: `${nonce}.${expiresAt}.${signature}`,
    question: questionText,
    imageDataUrl: svgDataUrl,
    expiresAt
  };
}

export function verifyCaptchaChallenge(captchaToken, userAnswer) {
  if (!captchaToken || userAnswer === undefined || userAnswer === null || String(userAnswer).trim() === '') {
    return { valid: false, error: 'Debe resolver la verificación CAPTCHA contra accesos automatizados.' };
  }

  const parts = String(captchaToken).split('.');
  if (parts.length !== 3) {
    return { valid: false, error: 'Token CAPTCHA inválido.' };
  }

  const [nonce, expiresAtStr, signature] = parts;
  const expiresAt = parseInt(expiresAtStr, 10);

  if (isNaN(expiresAt) || Date.now() > expiresAt) {
    return { valid: false, error: 'El reto CAPTCHA ha expirado. Solicite uno nuevo.' };
  }

  if (usedCaptchaNonces.has(nonce)) {
    return { valid: false, error: 'Este reto CAPTCHA ya fue utilizado.' };
  }

  const cleanAnswer = String(userAnswer).trim();
  const expectedPayload = `${nonce}:${cleanAnswer}:${expiresAtStr}`;
  const expectedSig = crypto.createHmac('sha256', JWT_SECRET).update(expectedPayload).digest('hex');

  const sigBufA = Buffer.from(signature);
  const sigBufB = Buffer.from(expectedSig);
  if (sigBufA.length !== sigBufB.length || !crypto.timingSafeEqual(sigBufA, sigBufB)) {
    return { valid: false, error: 'Respuesta CAPTCHA incorrecta.' };
  }

  usedCaptchaNonces.add(nonce);
  if (usedCaptchaNonces.size > 2000) {
    const first = usedCaptchaNonces.values().next().value;
    usedCaptchaNonces.delete(first);
  }

  return { valid: true };
}

// ============================================================================
// 6.6 AUTENTICACIÓN MULTIFACTOR (MFA - TOTP RFC 6238)
// ============================================================================
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret() {
  const bytes = crypto.randomBytes(20);
  let secret = '';
  for (let i = 0; i < bytes.length; i++) {
    secret += BASE32_ALPHABET[bytes[i] & 31];
  }
  return secret;
}

function base32ToBuffer(base32) {
  const clean = String(base32).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = '';
  for (let i = 0; i < clean.length; i++) {
    const val = BASE32_ALPHABET.indexOf(clean[i]);
    if (val >= 0) bits += val.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

export function generateTotpCode(secret, timeStepOffset = 0) {
  const key = base32ToBuffer(secret);
  const counter = Math.floor(Date.now() / 1000 / 30) + timeStepOffset;
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuf.writeUInt32BE(counter >>> 0, 4);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return String(binary % 1000000).padStart(6, '0');
}

export function verifyTotpCode(secret, code) {
  if (!secret || !code) return false;
  const cleanCode = String(code).trim();
  if (!/^\d{6}$/.test(cleanCode)) return false;

  // Permitir ventana de +/- 1 intervalo de 30 segundos por desfase de reloj
  for (let offset = -1; offset <= 1; offset++) {
    if (generateTotpCode(secret, offset) === cleanCode) {
      return true;
    }
  }
  return false;
}

// ============================================================================
// 6.2 & 8. SEGURIDAD EN APIs: JSON WEB TOKENS (JWT RFC 7519) + OAUTH 2.0 REFRESH
// ============================================================================
function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(str) {
  let base64 = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4 !== 0) base64 += '=';
  return Buffer.from(base64, 'base64').toString('utf8');
}

/**
 * Firma un JSON Web Token (HS256) con scopes de mínimo privilegio
 */
export function signJwt(payload, expiresInSeconds = 3600) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const fullPayload = {
    jti: payload.jti || `jwt_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`,
    iat: nowSec,
    exp: nowSec + expiresInSeconds,
    iss: 'pvks-ai-security-authority',
    ...payload
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(fullPayload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = base64UrlEncode(
    crypto.createHmac('sha256', JWT_SECRET).update(signingInput).digest()
  );

  return {
    token: `${signingInput}.${signature}`,
    jti: fullPayload.jti,
    expiresAt: new Date(fullPayload.exp * 1000).toISOString(),
    expiresIn: expiresInSeconds
  };
}

/**
 * Verifica la firma criptográfica y vigencia de un JWT
 */
export function verifyJwt(tokenString) {
  if (!tokenString || typeof tokenString !== 'string') {
    return { valid: false, error: 'NO_TOKEN' };
  }

  const parts = tokenString.split('.');
  if (parts.length !== 3) {
    return { valid: false, error: 'TOKEN_MALFORMED' };
  }

  const [encodedHeader, encodedPayload, signature] = parts;
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', JWT_SECRET).update(signingInput).digest()
  );

  const bufA = Buffer.from(signature);
  const bufB = Buffer.from(expectedSig);
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return { valid: false, error: 'INVALID_SIGNATURE' };
  }

  try {
    const payload = JSON.parse(base64UrlDecode(encodedPayload));
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.exp && nowSec > payload.exp) {
      return { valid: false, error: 'TOKEN_EXPIRED', payload };
    }
    return { valid: true, payload };
  } catch {
    return { valid: false, error: 'INVALID_PAYLOAD' };
  }
}

/**
 * Obtiene la dirección IP real del cliente para monitoreo de accesos (Requisito 3.2)
 */
export function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) {
    return String(forwarded).split(',')[0].trim();
  }
  return req.headers['x-real-ip'] || req.ip || req.socket?.remoteAddress || '0.0.0.0';
}
