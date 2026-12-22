// server/db.js
// Gestor de persistencia híbrido: PostgreSQL (Railway DATABASE_URL) con fallback a Almacén JSON
// Implementa Cifrado en Reposo AES-256-GCM (Req 2.2), Hashing de Contraseñas PBKDF2 (Req 2.3),
// Bitácora de Accesos con IP (Req 3.2) y Bitácora de Errores Técnicos (Req 3.1).

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';
import {
  encryptAES256,
  decryptAES256,
  hashPassword,
  verifyPassword,
  DEFAULT_COMPLIANT_ADMIN_PASS
} from './security.js';

const { Pool } = pg;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, '../data');
const LOCAL_STORE_FILE = path.join(DATA_DIR, 'cloud_store.json');

// Variables de estado
let pgPool = null;
let isPostgresActive = false;
let detectedUrlName = null;
let fileCache = {
  settings: {},
  dictionary: {},
  playbooks: {},
  tokens: [],
  audit: [],
  errors: []
};

// Cargar o inicializar archivo local de respaldo
function initFileStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(LOCAL_STORE_FILE)) {
      const raw = fs.readFileSync(LOCAL_STORE_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      fileCache = {
        settings: parsed.settings || {},
        dictionary: parsed.dictionary || {},
        playbooks: parsed.playbooks || {},
        tokens: parsed.tokens || [],
        audit: parsed.audit || [],
        errors: parsed.errors || []
      };
    } else {
      saveFileStore();
    }

    // Asegurar que la contraseña maestra en reposo esté migrada a política segura v2 (PBKDF2-SHA512)
    const currentPass = fileCache.settings?.master_pass;
    const isPolicyV2 = Boolean(fileCache.settings?.master_pass_policy_v2);
    if (!currentPass || currentPass === 'pvks2026' || !String(currentPass).startsWith('PBKDF2$') || !isPolicyV2) {
      fileCache.settings.master_pass = hashPassword(DEFAULT_COMPLIANT_ADMIN_PASS);
      fileCache.settings.master_pass_policy_v2 = true;
      saveFileStore();
      console.log('[DB] Contraseña maestra migrada a política segura v2 (PBKDF2-SHA512).');
    }

    // Permitir rotación explícita mediante variable de entorno PVKS_RESET_ADMIN_PASS
    if (process.env.PVKS_RESET_ADMIN_PASS && process.env.PVKS_RESET_ADMIN_PASS.trim().length > 0) {
      const resetPass = process.env.PVKS_RESET_ADMIN_PASS;
      const fp = crypto.createHash('sha256').update(resetPass).digest('hex');
      if (fileCache.settings.reset_env_fingerprint !== fp) {
        fileCache.settings.master_pass = hashPassword(resetPass);
        fileCache.settings.master_pass_policy_v2 = true;
        fileCache.settings.reset_env_fingerprint = fp;
        saveFileStore();
        console.log('[DB] Contraseña maestra restablecida mediante PVKS_RESET_ADMIN_PASS.');
      }
    }

    console.log('[DB] Almacén de respaldo local inicializado en:', LOCAL_STORE_FILE);
  } catch (err) {
    console.warn('[DB] Advertencia al inicializar almacén local:', err.message);
  }
}

function saveFileStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(LOCAL_STORE_FILE, JSON.stringify(fileCache, null, 2), 'utf-8');
  } catch (err) {
    console.error('[DB] Error al guardar en almacén local:', err.message);
  }
}

// Inicializar la conexión a PostgreSQL si DATABASE_URL existe
export async function initDatabase() {
  initFileStore();

  const rawConnection =
    process.env.DATABASE_URL ||
    process.env.DATABASE_PRIVATE_URL ||
    process.env.DATABASE_PUBLIC_URL ||
    (process.env.PGHOST ? `postgresql://${process.env.PGUSER || 'postgres'}:${process.env.PGPASSWORD || ''}@${process.env.PGHOST}:${process.env.PGPORT || 5432}/${process.env.PGDATABASE || 'railway'}` : null);

  const connectionString = (rawConnection && rawConnection.trim().length > 0) ? rawConnection.trim() : null;

  if (process.env.DATABASE_URL && process.env.DATABASE_URL.trim()) detectedUrlName = 'DATABASE_URL';
  else if (process.env.DATABASE_PRIVATE_URL && process.env.DATABASE_PRIVATE_URL.trim()) detectedUrlName = 'DATABASE_PRIVATE_URL';
  else if (process.env.DATABASE_PUBLIC_URL && process.env.DATABASE_PUBLIC_URL.trim()) detectedUrlName = 'DATABASE_PUBLIC_URL';
  else if (process.env.PGHOST && process.env.PGHOST.trim()) detectedUrlName = 'PGHOST';

  if (!connectionString) {
    console.log('[DB] Operando en modo Disco Persistente / Almacén Cloud Cifrado (/app/data).');
    return { type: 'file', active: true };
  }

  try {
    console.log(`[DB] Conectando a PostgreSQL de Railway usando ${detectedUrlName}...`);
    pgPool = new Pool({
      connectionString,
      ssl: connectionString.includes('localhost') || connectionString.includes('.railway.internal')
        ? false
        : {
            rejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED === 'true',
            minVersion: 'TLSv1.3'
          },
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000
    });

    const client = await pgPool.connect();
    console.log('[DB] ¡Conexión exitosa a PostgreSQL!');

    // Crear tablas automáticas si no existen
    await client.query(`
      CREATE TABLE IF NOT EXISTS pvks_settings (
        key VARCHAR(255) PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS pvks_dictionary (
        key VARCHAR(255) PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS pvks_playbooks (
        project_id VARCHAR(255) PRIMARY KEY,
        data_json JSONB NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS pvks_tokens (
        token_id VARCHAR(255) PRIMARY KEY,
        payload_json JSONB NOT NULL,
        estado VARCHAR(50) DEFAULT 'ACTIVO',
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS pvks_audit (
        id SERIAL PRIMARY KEY,
        tipo VARCHAR(100) NOT NULL,
        detalles_json JSONB NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS pvks_error_logs (
        id SERIAL PRIMARY KEY,
        modulo VARCHAR(150) NOT NULL,
        descripcion_tecnica TEXT NOT NULL,
        detalles_json JSONB,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    client.release();
    isPostgresActive = true;
    console.log('[DB] Esquema relacional de tablas verificado.');
    return { type: 'postgres', active: true };
  } catch (err) {
    console.error('[DB] Fallo al conectar con PostgreSQL:', err.message);
    isPostgresActive = false;
    return { type: 'file_fallback', active: true, error: err.message };
  }
}

// Operaciones para el Diccionario de Copys (Meta-Admin)
export async function getDictionaryFromDb() {
  if (isPostgresActive && pgPool) {
    try {
      const res = await pgPool.query('SELECT key, value FROM pvks_dictionary');
      const dict = {};
      for (const row of res.rows) {
        dict[row.key] = row.value;
      }
      return dict;
    } catch (e) {
      await recordErrorInDb('DB_DICTIONARY_READ', e.message);
    }
  }
  return fileCache.dictionary || {};
}

export async function saveDictionaryToDb(dictObj) {
  if (!dictObj || typeof dictObj !== 'object') return false;

  fileCache.dictionary = { ...(fileCache.dictionary || {}), ...dictObj };
  saveFileStore();

  if (isPostgresActive && pgPool) {
    try {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');
        for (const [key, value] of Object.entries(dictObj)) {
          await client.query(`
            INSERT INTO pvks_dictionary (key, value, updated_at)
            VALUES ($1, $2, NOW())
            ON CONFLICT (key) DO UPDATE
            SET value = EXCLUDED.value, updated_at = NOW()
          `, [key, String(value)]);
        }
        await client.query('COMMIT');
        return true;
      } catch (e) {
        await client.query('ROLLBACK');
        await recordErrorInDb('DB_DICTIONARY_WRITE', e.message);
      } finally {
        client.release();
      }
    } catch (err) {
      await recordErrorInDb('DB_CLIENT_CONNECT', err.message);
    }
  }
  return true;
}

// Operaciones para Playbook Datasets con Cifrado en Reposo AES-256-GCM (Requisito 2.2)
export async function getPlaybookDataFromDb(projectId) {
  if (!projectId) return null;

  if (isPostgresActive && pgPool) {
    try {
      const res = await pgPool.query('SELECT data_json FROM pvks_playbooks WHERE project_id = $1', [projectId]);
      if (res.rows.length > 0) {
        const rawData = res.rows[0].data_json;
        if (rawData && rawData.__encrypted_aes256) {
          return decryptAES256(rawData.cipherText, true);
        }
        return rawData;
      }
    } catch (e) {
      await recordErrorInDb('DB_PLAYBOOK_READ', `Playbook ${projectId}: ${e.message}`);
    }
  }
  try {
    if (fs.existsSync(LOCAL_STORE_FILE)) {
      const raw = fs.readFileSync(LOCAL_STORE_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      fileCache = {
        settings: parsed.settings || fileCache.settings || {},
        dictionary: parsed.dictionary || {},
        playbooks: parsed.playbooks || {},
        tokens: parsed.tokens || [],
        audit: parsed.audit || [],
        errors: parsed.errors || []
      };
    }
  } catch {}

  const stored = fileCache.playbooks?.[projectId] || null;
  if (!stored) return null;
  if (typeof stored === 'string' && stored.startsWith('ENC:AES256GCM:')) {
    return decryptAES256(stored, true);
  }
  if (stored && stored.__encrypted_aes256) {
    return decryptAES256(stored.cipherText, true);
  }
  return stored;
}

export async function savePlaybookDataToDb(projectId, dataObj) {
  if (!projectId || !dataObj) return false;

  // Cifrar con AES-256-GCM antes de almacenar en reposo (Requisito 2.2)
  const cipherText = encryptAES256(dataObj);
  const encryptedEnvelope = {
    __encrypted_aes256: true,
    algorithm: 'AES-256-GCM',
    cipherText,
    updatedAt: new Date().toISOString()
  };

  if (!fileCache.playbooks) fileCache.playbooks = {};
  fileCache.playbooks[projectId] = encryptedEnvelope;
  saveFileStore();

  if (isPostgresActive && pgPool) {
    try {
      await pgPool.query(`
        INSERT INTO pvks_playbooks (project_id, data_json, updated_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (project_id) DO UPDATE
        SET data_json = EXCLUDED.data_json, updated_at = NOW()
      `, [projectId, encryptedEnvelope]);
      return true;
    } catch (e) {
      await recordErrorInDb('DB_PLAYBOOK_WRITE', `Playbook ${projectId}: ${e.message}`);
    }
  }
  return true;
}

// Operaciones para Tokens Blindados (Clientes) con Cifrado en Reposo AES-256-GCM
export async function getTokensFromDb() {
  if (isPostgresActive && pgPool) {
    try {
      const res = await pgPool.query('SELECT payload_json, estado FROM pvks_tokens ORDER BY updated_at DESC');
      return res.rows.map(r => {
        const raw = r.payload_json;
        const unpacked = (raw && raw.__encrypted_aes256) ? (decryptAES256(raw.cipherText, true) || {}) : raw;
        return {
          ...unpacked,
          estado: r.estado
        };
      });
    } catch (e) {
      await recordErrorInDb('DB_TOKENS_READ', e.message);
    }
  }
  return (fileCache.tokens || []).map(t => {
    if (t && t.__encrypted_aes256) {
      const unpacked = decryptAES256(t.cipherText, true) || {};
      return { ...unpacked, estado: t.estado || unpacked.estado || 'ACTIVO' };
    }
    return t;
  });
}

export async function saveTokenToDb(tokenObj) {
  if (!tokenObj || !tokenObj.tokenId) return false;

  const encryptedEnvelope = {
    tokenId: tokenObj.tokenId,
    estado: tokenObj.estado || 'ACTIVO',
    __encrypted_aes256: true,
    cipherText: encryptAES256(tokenObj)
  };

  const existingIdx = (fileCache.tokens || []).findIndex(t => t.tokenId === tokenObj.tokenId);
  if (existingIdx >= 0) {
    fileCache.tokens[existingIdx] = encryptedEnvelope;
  } else {
    fileCache.tokens = [encryptedEnvelope, ...(fileCache.tokens || [])];
  }
  saveFileStore();

  if (isPostgresActive && pgPool) {
    try {
      await pgPool.query(`
        INSERT INTO pvks_tokens (token_id, payload_json, estado, updated_at)
        VALUES ($1, $2, $3, NOW())
        ON CONFLICT (token_id) DO UPDATE
        SET payload_json = EXCLUDED.payload_json, estado = EXCLUDED.estado, updated_at = NOW()
      `, [tokenObj.tokenId, encryptedEnvelope, tokenObj.estado || 'ACTIVO']);
      return true;
    } catch (e) {
      await recordErrorInDb('DB_TOKEN_WRITE', e.message);
    }
  }
  return true;
}

export async function revokeTokenInDb(tokenId) {
  if (!tokenId) return false;

  const tokens = await getTokensFromDb();
  const target = tokens.find(t => t.tokenId === tokenId);
  if (target) {
    target.estado = 'REVOCADO';
    target.fechaRevocacion = new Date().toISOString();
    await saveTokenToDb(target);
  } else if (fileCache.tokens) {
    fileCache.tokens = fileCache.tokens.map(t => t.tokenId === tokenId ? { ...t, estado: 'REVOCADO' } : t);
    saveFileStore();
  }

  if (isPostgresActive && pgPool) {
    try {
      await pgPool.query(`
        UPDATE pvks_tokens
        SET estado = 'REVOCADO',
            updated_at = NOW()
        WHERE token_id = $1
      `, [tokenId]);
      return true;
    } catch (e) {
      await recordErrorInDb('DB_TOKEN_REVOKE', e.message);
    }
  }
  return true;
}

// Operaciones para Bitácora de Auditoría de Accesos (Requisito 3.2: usuario, IP, fecha, hora, acción)
export async function getAuditLogsFromDb() {
  if (isPostgresActive && pgPool) {
    try {
      const res = await pgPool.query('SELECT tipo, detalles_json, created_at FROM pvks_audit ORDER BY created_at DESC LIMIT 300');
      return res.rows.map(r => ({
        tipo: r.tipo,
        ...r.detalles_json,
        fecha: r.created_at
      }));
    } catch (e) {
      await recordErrorInDb('DB_AUDIT_READ', e.message);
    }
  }
  return fileCache.audit || [];
}

export async function recordAuditInDb(auditObj) {
  if (!auditObj) return false;

  const nowIso = auditObj.fecha || auditObj.timestamp || new Date().toISOString();
  const [fechaParte, horaParteRaw] = nowIso.split('T');
  const horaParte = (horaParteRaw || '').replace('Z', '');

  const normalizedEvent = {
    ...auditObj,
    usuario: auditObj.usuario || auditObj.cliente || 'anonimo',
    ip: auditObj.ip || '127.0.0.1',
    fecha: nowIso,
    fechaDia: fechaParte,
    hora: horaParte,
    accion: auditObj.accion || auditObj.detalles || auditObj.tipo || 'ACCESO'
  };

  fileCache.audit = [normalizedEvent, ...(fileCache.audit || []).slice(0, 299)];
  saveFileStore();

  if (isPostgresActive && pgPool) {
    try {
      await pgPool.query(`
        INSERT INTO pvks_audit (tipo, detalles_json, created_at)
        VALUES ($1, $2, NOW())
      `, [normalizedEvent.tipo || 'ACCESO', normalizedEvent]);
      return true;
    } catch (e) {
      console.error('[DB] Error guardando auditoría en Postgres:', e.message);
    }
  }
  return true;
}

// Operaciones para Monitoreo y Registro de Errores Técnicos (Requisito 3.1: fecha, hora, módulo afectado y descripción técnica)
export async function recordErrorInDb(modulo, descripcionTecnica, extraDetails = {}) {
  try {
    const nowIso = new Date().toISOString();
    const [fecha, horaRaw] = nowIso.split('T');
    const errorEntry = {
      id: `err_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: nowIso,
      fecha,
      hora: (horaRaw || '').replace('Z', ''),
      modulo: modulo || 'CORE_SERVER',
      descripcionTecnica: String(descripcionTecnica || 'Error no especificado'),
      detalles: extraDetails
    };

    fileCache.errors = [errorEntry, ...(fileCache.errors || []).slice(0, 299)];
    saveFileStore();

    if (isPostgresActive && pgPool) {
      await pgPool.query(
        `INSERT INTO pvks_error_logs (modulo, descripcion_tecnica, detalles_json, created_at)
         VALUES ($1, $2, $3, NOW())`,
        [errorEntry.modulo, errorEntry.descripcionTecnica, errorEntry]
      );
    }
    return true;
  } catch (err) {
    console.error('[ErrorLogger] Fallo al registrar error en almacenamiento:', err.message);
    return false;
  }
}

export async function getErrorLogsFromDb() {
  if (isPostgresActive && pgPool) {
    try {
      const res = await pgPool.query('SELECT modulo, descripcion_tecnica, detalles_json, created_at FROM pvks_error_logs ORDER BY created_at DESC LIMIT 200');
      return res.rows.map(r => ({
        modulo: r.modulo,
        descripcionTecnica: r.descripcion_tecnica,
        ...(r.detalles_json || {}),
        timestamp: r.created_at
      }));
    } catch {}
  }
  return fileCache.errors || [];
}

export function isDbConnected() {
  return isPostgresActive;
}

export function getDbStatus() {
  return {
    storageMode: isPostgresActive ? 'PostgreSQL' : 'Persistent Volume / Encrypted Cloud Store',
    postgresActive: isPostgresActive,
    encryptionAtRest: 'AES-256-GCM',
    passwordHashing: 'PBKDF2-SHA512'
  };
}

// ============================================================================
// GESTIÓN SEGURA DE CREDENCIALES (PBKDF2) Y MFA (TOTP) EN REPOSO
// ============================================================================
export async function getMasterPassHashFromDb() {
  if (isPostgresActive && pgPool) {
    try {
      const res = await pgPool.query(
        "SELECT key, value FROM pvks_settings WHERE key IN ('master_pass', 'master_pass_policy_v2')"
      );
      const settingsMap = {};
      for (const row of res.rows) {
        settingsMap[row.key] = row.value;
      }
      const val = settingsMap.master_pass;
      const isPolicyV2 = settingsMap.master_pass_policy_v2 === 'true';
      if (!val || !String(val).startsWith('PBKDF2$') || !isPolicyV2) {
        const upgraded = hashPassword(DEFAULT_COMPLIANT_ADMIN_PASS);
        await saveMasterPassToDb(upgraded);
        return upgraded;
      }
      return val;
    } catch (e) {
      await recordErrorInDb('DB_MASTER_PASS_READ', e.message);
    }
  }
  const localVal = fileCache.settings?.master_pass;
  if (!localVal || !String(localVal).startsWith('PBKDF2$') || !fileCache.settings?.master_pass_policy_v2) {
    const hashed = hashPassword(DEFAULT_COMPLIANT_ADMIN_PASS);
    if (!fileCache.settings) fileCache.settings = {};
    fileCache.settings.master_pass = hashed;
    fileCache.settings.master_pass_policy_v2 = true;
    saveFileStore();
    return hashed;
  }
  return localVal;
}

export async function verifyMasterPassInDb(candidatePassword) {
  const storedHash = await getMasterPassHashFromDb();
  return verifyPassword(candidatePassword, storedHash);
}

export async function saveMasterPassToDb(passwordOrHash) {
  if (!passwordOrHash) return false;
  const hashed = String(passwordOrHash).startsWith('PBKDF2$')
    ? passwordOrHash
    : hashPassword(passwordOrHash);

  if (!fileCache.settings) fileCache.settings = {};
  fileCache.settings.master_pass = hashed;
  fileCache.settings.master_pass_policy_v2 = true;
  saveFileStore();

  if (isPostgresActive && pgPool) {
    try {
      await pgPool.query(`
        INSERT INTO pvks_settings (key, value, updated_at)
        VALUES ('master_pass', $1, NOW()), ('master_pass_policy_v2', 'true', NOW())
        ON CONFLICT (key) DO UPDATE
        SET value = EXCLUDED.value, updated_at = NOW()
      `, [hashed]);
      return true;
    } catch (e) {
      await recordErrorInDb('DB_MASTER_PASS_WRITE', e.message);
    }
  }
  return true;
}

// Configuración MFA (TOTP Secret cifrado en reposo con AES-256)
export async function getMfaConfigFromDb() {
  let raw = fileCache.settings?.mfa_config || null;
  if (isPostgresActive && pgPool) {
    try {
      const res = await pgPool.query("SELECT value FROM pvks_settings WHERE key = 'mfa_config'");
      if (res.rows.length > 0) {
        raw = res.rows[0].value;
      }
    } catch (e) {
      await recordErrorInDb('DB_MFA_READ', e.message);
    }
  }
  if (!raw) return { enabled: false, secret: null };
  const decrypted = decryptAES256(raw, true);
  if (!decrypted || typeof decrypted !== 'object') return { enabled: false, secret: null };
  return {
    enabled: Boolean(decrypted.enabled),
    secret: decrypted.secret || null
  };
}

export async function saveMfaConfigToDb({ enabled, secret }) {
  const encrypted = encryptAES256({ enabled: Boolean(enabled), secret });
  if (!fileCache.settings) fileCache.settings = {};
  fileCache.settings.mfa_config = encrypted;
  saveFileStore();

  if (isPostgresActive && pgPool) {
    try {
      await pgPool.query(`
        INSERT INTO pvks_settings (key, value, updated_at)
        VALUES ('mfa_config', $1, NOW())
        ON CONFLICT (key) DO UPDATE
        SET value = EXCLUDED.value, updated_at = NOW()
      `, [encrypted]);
      return true;
    } catch (e) {
      await recordErrorInDb('DB_MFA_WRITE', e.message);
    }
  }
  return true;
}
