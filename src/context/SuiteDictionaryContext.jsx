// src/context/SuiteDictionaryContext.jsx
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { SuiteDictionaryContext } from './useSuiteDictionary.js';
import { UI_DICTIONARY_DEFAULTS } from '../data/uiDictionaryDefaults.js';
import {
  fetchCloudDictionary,
  saveCloudDictionary,
  loginAdminWithServer,
  changeMasterPasswordOnServer,
  clearAuthTokens,
  getStoredAccessToken
} from '../logic/sync/pvksSyncClient.js';

const STORAGE_KEY = 'pvks_suite_ui_dictionary_v2';
const AUTH_SESSION_KEY = 'pvks_is_meta_admin_session';

// Validador de política de contraseñas seguras en cliente (Requisito 6.3: 14+ caracteres, mayús, minús, núm, especial)
function validateClientPasswordPolicy(password) {
  const pwd = String(password || '');
  if (pwd.length < 14) {
    return { valid: false, error: 'La contraseña debe tener como mínimo 14 caracteres.' };
  }
  if (!/[A-Z]/.test(pwd)) {
    return { valid: false, error: 'Debe contener al menos una letra mayúscula.' };
  }
  if (!/[a-z]/.test(pwd)) {
    return { valid: false, error: 'Debe contener al menos una letra minúscula.' };
  }
  if (!/[0-9]/.test(pwd)) {
    return { valid: false, error: 'Debe contener al menos un número.' };
  }
  if (!/[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?~`]/.test(pwd)) {
    return { valid: false, error: 'Debe contener al menos un carácter especial (ej. #, !, @, $).' };
  }
  return { valid: true };
}

export function SuiteDictionaryProvider({ children }) {
  // Cargar textos guardados o valores por defecto
  const [dictionary, setDictionary] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        return { ...UI_DICTIONARY_DEFAULTS, ...parsed };
      }
    } catch (e) {
      console.error('Error al cargar pvks_suite_ui_dictionary_v2:', e);
    }
    return { ...UI_DICTIONARY_DEFAULTS };
  });

  const isInitialCloudSyncRef = useRef(false);

  // Limpiar cualquier contraseña en texto plano que pudiera haber quedado de versiones anteriores
  useEffect(() => {
    try {
      localStorage.removeItem('pvks_meta_master_pass');
    } catch {}

    fetchCloudDictionary().then(cloudDict => {
      if (cloudDict && Object.keys(cloudDict).length > 0) {
        setDictionary(prev => {
          const merged = { ...UI_DICTIONARY_DEFAULTS, ...prev, ...cloudDict };
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
          } catch {}
          return merged;
        });
      }
      isInitialCloudSyncRef.current = true;
    }).catch(() => {
      isInitialCloudSyncRef.current = true;
    });
  }, []);

  // Estado de autenticación del Meta-Admin respaldado por JWT
  const [isMetaAdmin, setIsMetaAdmin] = useState(() => {
    try {
      return sessionStorage.getItem(AUTH_SESSION_KEY) === 'true' && Boolean(getStoredAccessToken());
    } catch {
      return false;
    }
  });

  // Modales de control
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isMetaCMSOpen, setIsMetaCMSOpen] = useState(false);
  const [quickEditKey, setQuickEditKey] = useState(null);

  // Sincronizar diccionario a localStorage y a la nube (cuando hay sesión JWT Admin)
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(dictionary));
    } catch (e) {
      console.error('Error al persistir diccionario de copys:', e);
    }

    if (isInitialCloudSyncRef.current && isMetaAdmin) {
      const timer = setTimeout(() => {
        saveCloudDictionary(dictionary);
      }, 1000);
      return () => clearTimeout(timer);
    }
  }, [dictionary, isMetaAdmin]);

  // Autenticación contra el servidor con CAPTCHA, bloqueo por intentos fallidos, MFA y JWT
  const loginMetaAdmin = useCallback(async ({ password, captchaToken, captchaAnswer, mfaCode }) => {
    const res = await loginAdminWithServer({
      password,
      captchaToken,
      captchaAnswer,
      mfaCode
    });

    if (res && res.success) {
      setIsMetaAdmin(true);
      try {
        sessionStorage.setItem(AUTH_SESSION_KEY, 'true');
      } catch {}
      setIsAuthModalOpen(false);
      return { success: true };
    }

    return {
      success: false,
      mfaRequired: Boolean(res?.mfaRequired),
      locked: Boolean(res?.locked),
      remainingAttempts: res?.remainingAttempts,
      error: res?.error || 'Credenciales inválidas.'
    };
  }, []);

  const logoutMetaAdmin = useCallback(() => {
    setIsMetaAdmin(false);
    clearAuthTokens();
    try {
      sessionStorage.removeItem(AUTH_SESSION_KEY);
    } catch {}
    setIsMetaCMSOpen(false);
    setQuickEditKey(null);
  }, []);

  // Actualizar contraseña maestra exigiendo 14+ caracteres, mayúsculas, minúsculas, números, especiales y CAPTCHA
  const updateMasterPass = useCallback(async (newPass, extraAuth = {}) => {
    const check = validateClientPasswordPolicy(newPass);
    if (!check.valid) {
      return { success: false, error: check.error };
    }

    const res = await changeMasterPasswordOnServer({
      currentPassword: extraAuth.currentPassword,
      newPassword: newPass,
      captchaToken: extraAuth.captchaToken,
      captchaAnswer: extraAuth.captchaAnswer
    });

    if (res && res.success) {
      return { success: true, message: res.message };
    }
    return {
      success: false,
      error: res?.error || 'No fue posible actualizar la contraseña en el servidor.'
    };
  }, []);

  // Función de traducción/búsqueda de texto (t)
  const t = useCallback((key, fallback) => {
    if (dictionary && dictionary[key] !== undefined && dictionary[key] !== '') {
      return dictionary[key];
    }
    if (UI_DICTIONARY_DEFAULTS[key] !== undefined) {
      return UI_DICTIONARY_DEFAULTS[key];
    }
    return fallback !== undefined ? fallback : key;
  }, [dictionary]);

  const updateText = useCallback((key, newText) => {
    setDictionary(prev => ({
      ...prev,
      [key]: newText
    }));
  }, []);

  const resetText = useCallback((key) => {
    const defaultValue = UI_DICTIONARY_DEFAULTS[key] || '';
    setDictionary(prev => ({
      ...prev,
      [key]: defaultValue
    }));
  }, []);

  const deleteKey = useCallback((key) => {
    setDictionary(prev => {
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
  }, []);

  const resetSection = useCallback((prefix) => {
    setDictionary(prev => {
      const updated = { ...prev };
      Object.keys(UI_DICTIONARY_DEFAULTS).forEach(key => {
        if (key.startsWith(prefix)) {
          updated[key] = UI_DICTIONARY_DEFAULTS[key];
        }
      });
      return updated;
    });
  }, []);

  const resetAll = useCallback(() => {
    if (window.confirm('¿Seguro que deseas restablecer TODOS los textos estructurales de la Suite a sus valores de fábrica?')) {
      setDictionary({ ...UI_DICTIONARY_DEFAULTS });
      localStorage.removeItem(STORAGE_KEY);
    }
  }, []);

  const exportDictionaryJSON = useCallback(() => {
    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(dictionary, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute('href', dataStr);
    downloadAnchor.setAttribute('download', `pvks_suite_ui_dictionary_${new Date().toISOString().slice(0, 10)}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  }, [dictionary]);

  const importDictionaryJSON = useCallback((jsonContent) => {
    try {
      const parsed = typeof jsonContent === 'string' ? JSON.parse(jsonContent) : jsonContent;
      if (typeof parsed !== 'object' || parsed === null) {
        throw new Error('Formato JSON inválido');
      }
      setDictionary({ ...UI_DICTIONARY_DEFAULTS, ...parsed });
      alert('✅ Diccionario de textos de la Suite importado exitosamente.');
      return true;
    } catch {
      alert('❌ Ha ocurrido un error al importar el archivo JSON.');
      return false;
    }
  }, []);

  const value = {
    dictionary,
    isMetaAdmin,
    isAuthModalOpen,
    isMetaCMSOpen,
    quickEditKey,
    loginMetaAdmin,
    logoutMetaAdmin,
    updateMasterPass,
    t,
    updateText,
    resetText,
    deleteKey,
    resetSection,
    resetAll,
    exportDictionaryJSON,
    importDictionaryJSON,
    openAuthModal: () => setIsAuthModalOpen(true),
    closeAuthModal: () => setIsAuthModalOpen(false),
    openMetaCMS: () => setIsMetaCMSOpen(true),
    closeMetaCMS: () => setIsMetaCMSOpen(false),
    setQuickEditKey
  };

  return (
    <SuiteDictionaryContext.Provider value={value}>
      {children}
    </SuiteDictionaryContext.Provider>
  );
}
