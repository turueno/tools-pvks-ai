// src/components/admin/MetaAdminCMSModal.jsx
import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { useSuiteDictionary } from '../../context/useSuiteDictionary.js';
import { UI_DICTIONARY_DEFAULTS, DICTIONARY_SECTIONS } from '../../data/uiDictionaryDefaults.js';
import {
  fetchCaptchaChallenge,
  setupMfaOnServer,
  verifyAndToggleMfaOnServer,
  fetchAuthSecurityStatus
} from '../../logic/sync/pvksSyncClient.js';

export default function MetaAdminCMSModal() {
  const {
    dictionary,
    isMetaCMSOpen,
    closeMetaCMS,
    updateText,
    resetText,
    deleteKey,
    resetAll,
    exportDictionaryJSON,
    importDictionaryJSON,
    logoutMetaAdmin,
    updateMasterPass
  } = useSuiteDictionary();

  const [selectedSection, setSelectedSection] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState('dictionary'); // 'dictionary' | 'security'

  // Formulario de cambio de contraseña (con CAPTCHA y política de 14+ caracteres)
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [passCaptcha, setPassCaptcha] = useState(null);
  const [passCaptchaAnswer, setPassCaptchaAnswer] = useState('');
  const [passMsg, setPassMsg] = useState({ type: '', text: '' });

  // Configuración MFA TOTP (Requisito 6.6)
  const [mfaEnabled, setMfaEnabled] = useState(false);
  const [mfaSetupData, setMfaSetupData] = useState(null);
  const [mfaVerifyCode, setMfaVerifyCode] = useState('');
  const [mfaMsg, setMfaMsg] = useState({ type: '', text: '' });

  const loadSecurityTabState = useCallback(async () => {
    const ch = await fetchCaptchaChallenge();
    if (ch && ch.success) {
      setPassCaptcha(ch);
      setPassCaptchaAnswer('');
    }
    const st = await fetchAuthSecurityStatus();
    if (st && st.success) {
      setMfaEnabled(Boolean(st.mfaEnabled));
    }
  }, []);

  useEffect(() => {
    if (!isMetaCMSOpen || activeTab !== 'security') return;
    let active = true;
    Promise.all([fetchCaptchaChallenge(), fetchAuthSecurityStatus()]).then(([ch, st]) => {
      if (!active) return;
      if (ch && ch.success) {
        setPassCaptcha(ch);
        setPassCaptchaAnswer('');
      }
      if (st && st.success) {
        setMfaEnabled(Boolean(st.mfaEnabled));
      }
    });
    return () => {
      active = false;
    };
  }, [isMetaCMSOpen, activeTab]);

  // Formulario de nueva clave personalizada
  const [showAddKey, setShowAddKey] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyValue, setNewKeyValue] = useState('');
  const [newKeyError, setNewKeyError] = useState('');

  // Input de edición en fila
  const [editingRows, setEditingRows] = useState({});

  // Lista normalizada de todas las claves (defaults + añadidas en runtime)
  const allKeys = useMemo(() => {
    const keySet = new Set([...Object.keys(UI_DICTIONARY_DEFAULTS), ...Object.keys(dictionary || {})]);
    return Array.from(keySet).sort();
  }, [dictionary]);

  // Claves modificadas o añadidas
  const modifiedKeysCount = useMemo(() => {
    return allKeys.filter(k => {
      const isCustom = !(k in UI_DICTIONARY_DEFAULTS);
      return isCustom || (dictionary[k] && dictionary[k] !== UI_DICTIONARY_DEFAULTS[k]);
    }).length;
  }, [allKeys, dictionary]);

  // Filtrado reactivo
  const filteredKeys = useMemo(() => {
    return allKeys.filter(key => {
      // Filtro de sección
      if (selectedSection !== 'all' && !key.startsWith(selectedSection)) {
        return false;
      }
      // Filtro de búsqueda
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const defaultVal = (UI_DICTIONARY_DEFAULTS[key] || '').toLowerCase();
        const currentVal = (dictionary[key] || '').toLowerCase();
        const keyMatches = key.toLowerCase().includes(q);
        const defaultMatches = defaultVal.includes(q);
        const currentMatches = currentVal.includes(q);
        return keyMatches || defaultMatches || currentMatches;
      }
      return true;
    });
  }, [allKeys, selectedSection, searchQuery, dictionary]);

  if (!isMetaCMSOpen) return null;

  const handleRowChange = (key, val) => {
    setEditingRows(prev => ({ ...prev, [key]: val }));
  };

  const handleSaveRow = (key) => {
    const newVal = editingRows[key] !== undefined ? editingRows[key] : dictionary[key];
    updateText(key, newVal);
    setEditingRows(prev => {
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
  };

  const handleResetRow = (key) => {
    resetText(key);
    setEditingRows(prev => {
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
  };

  const handleDeleteRow = (key) => {
    if (window.confirm(`¿Estás seguro de eliminar la clave "${key}"?`)) {
      deleteKey(key);
      setEditingRows(prev => {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
    }
  };

  const handleAddKey = (e) => {
    e.preventDefault();
    setNewKeyError('');
    const cleanKey = newKeyName.trim();
    if (!cleanKey) {
      setNewKeyError('Debes ingresar un identificador de clave.');
      return;
    }
    if (!/^[a-zA-Z0-9_.-]+$/.test(cleanKey)) {
      setNewKeyError('La clave solo debe contener letras, números, puntos, guiones o guiones bajos.');
      return;
    }
    updateText(cleanKey, newKeyValue);
    setNewKeyName('');
    setNewKeyValue('');
    setShowAddKey(false);
    setSearchQuery(cleanKey);
  };

  const handleImportFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      const content = evt.target?.result;
      if (content) {
        importDictionaryJSON(content);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handlePassSubmit = async (e) => {
    e.preventDefault();
    setPassMsg({ type: '', text: '' });
    if (newPass !== confirmPass) {
      setPassMsg({ type: 'error', text: 'Las contraseñas no coinciden.' });
      return;
    }
    if (!passCaptcha?.captchaToken || !passCaptchaAnswer.trim()) {
      setPassMsg({ type: 'error', text: 'Por favor resuelva la verificación CAPTCHA.' });
      return;
    }
    const res = await updateMasterPass(newPass, {
      captchaToken: passCaptcha.captchaToken,
      captchaAnswer: passCaptchaAnswer.trim()
    });
    if (res.success) {
      setPassMsg({ type: 'success', text: '✅ Contraseña maestra actualizada con hash PBKDF2-SHA512.' });
      setNewPass('');
      setConfirmPass('');
      loadSecurityTabState();
    } else {
      setPassMsg({ type: 'error', text: res.error || 'Error al actualizar.' });
      loadSecurityTabState();
    }
  };

  const handleInitMfaSetup = async () => {
    setMfaMsg({ type: '', text: '' });
    const res = await setupMfaOnServer();
    if (res && res.success) {
      setMfaSetupData(res);
    } else {
      setMfaMsg({ type: 'error', text: res?.error || 'Error al generar secreto MFA.' });
    }
  };

  const handleVerifyMfa = async (enableFlag) => {
    setMfaMsg({ type: '', text: '' });
    const res = await verifyAndToggleMfaOnServer({
      code: mfaVerifyCode.trim(),
      enable: enableFlag
    });
    if (res && res.success) {
      setMfaEnabled(Boolean(res.mfaEnabled));
      setMfaSetupData(null);
      setMfaVerifyCode('');
      setMfaMsg({ type: 'success', text: res.message || 'Estado MFA actualizado.' });
    } else {
      setMfaMsg({ type: 'error', text: res?.error || 'Código TOTP inválido.' });
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(15, 23, 42, 0.7)',
        backdropFilter: 'blur(5px)',
        zIndex: 9998,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.5rem'
      }}
      onClick={closeMetaCMS}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          backgroundColor: '#FFFFFF',
          borderRadius: '16px',
          boxShadow: '0 25px 60px -15px rgba(0, 0, 0, 0.3)',
          width: '95vw',
          maxWidth: '1280px',
          height: '90vh',
          display: 'flex',
          flexDirection: 'column',
          border: '1px solid #E2E8F0',
          overflow: 'hidden'
        }}
        className="ritual-enter"
      >
        {/* Header Modal */}
        <div
          style={{
            padding: '1.25rem 1.75rem',
            borderBottom: '1px solid #E2E8F0',
            backgroundColor: '#F8FAFC',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '12px'
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ fontSize: '0.74rem', fontWeight: 800, color: '#C25E00', backgroundColor: '#FFF7ED', padding: '2px 8px', borderRadius: '6px', border: '1px solid #FFEDD5' }}>
                META-ADMINISTRADOR
              </span>
              <span style={{ fontSize: '0.8rem', color: '#64748B' }}>
                Total de copys: <strong>{allKeys.length}</strong> | Personalizados: <strong style={{ color: '#F6911E' }}>{modifiedKeysCount}</strong>
              </span>
            </div>
            <h2 style={{ fontSize: '1.45rem', fontWeight: 900, color: '#191919', margin: '4px 0 0 0', letterSpacing: '-0.02em' }}>
              Catálogo Maestro de Copys y Estructura de la Suite
            </h2>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <button
              onClick={exportDictionaryJSON}
              title="Descargar archivo JSON con todos los textos activos"
              style={{
                backgroundColor: '#FFFFFF',
                color: '#1E293B',
                border: '1px solid #CBD5E1',
                padding: '6px 12px',
                borderRadius: '8px',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '5px'
              }}
            >
              📥 Exportar JSON
            </button>

            <label
              title="Subir archivo JSON para restaurar o aplicar textos"
              style={{
                backgroundColor: '#FFFFFF',
                color: '#1E293B',
                border: '1px solid #CBD5E1',
                padding: '6px 12px',
                borderRadius: '8px',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '5px'
              }}
            >
              📤 Importar JSON
              <input type="file" accept=".json" onChange={handleImportFile} style={{ display: 'none' }} />
            </label>

            <button
              onClick={resetAll}
              title="Restablecer todos los textos de la suite a fábrica"
              style={{
                backgroundColor: '#FEF2F2',
                color: '#DC2626',
                border: '1px solid #FCA5A5',
                padding: '6px 12px',
                borderRadius: '8px',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              ⚠️ Restablecer Todo
            </button>

            <button
              onClick={logoutMetaAdmin}
              title="Bloquear y salir del modo Meta-Admin"
              style={{
                backgroundColor: '#0F172A',
                color: '#FFFFFF',
                border: 'none',
                padding: '6px 12px',
                borderRadius: '8px',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              🔒 Cerrar Sesión
            </button>

            <button
              onClick={closeMetaCMS}
              style={{
                background: 'none',
                border: 'none',
                fontSize: '1.4rem',
                color: '#64748B',
                cursor: 'pointer',
                marginLeft: '8px'
              }}
            >
              ✕
            </button>
          </div>
        </div>

        {/* Tab Selector: Diccionario vs Seguridad */}
        <div style={{ display: 'flex', padding: '0.5rem 1.75rem', backgroundColor: '#FFFFFF', borderBottom: '1px solid #E2E8F0', gap: '8px' }}>
          <button
            onClick={() => setActiveTab('dictionary')}
            style={{
              padding: '6px 14px',
              borderRadius: '6px',
              border: 'none',
              backgroundColor: activeTab === 'dictionary' ? '#FFF7ED' : 'transparent',
              color: activeTab === 'dictionary' ? '#C25E00' : '#64748B',
              fontWeight: 700,
              fontSize: '0.84rem',
              cursor: 'pointer'
            }}
          >
            📖 Diccionario de Textos ({filteredKeys.length})
          </button>
          <button
            onClick={() => setActiveTab('security')}
            style={{
              padding: '6px 14px',
              borderRadius: '6px',
              border: 'none',
              backgroundColor: activeTab === 'security' ? '#FFF7ED' : 'transparent',
              color: activeTab === 'security' ? '#C25E00' : '#64748B',
              fontWeight: 700,
              fontSize: '0.84rem',
              cursor: 'pointer'
            }}
          >
            🔐 Seguridad & Clave Maestra
          </button>
        </div>

        {activeTab === 'dictionary' ? (
          <>
            {/* Controles de búsqueda y filtros de sección */}
            <div style={{ padding: '1rem 1.75rem', backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  type="text"
                  placeholder="🔍 Buscar por clave, texto original o texto editado..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{
                    flex: 1,
                    minWidth: '280px',
                    padding: '8px 14px',
                    borderRadius: '8px',
                    border: '1px solid #CBD5E1',
                    fontSize: '0.88rem',
                    outline: 'none',
                    backgroundColor: '#FFFFFF'
                  }}
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer', fontSize: '0.8rem' }}
                  >
                    Limpiar búsqueda
                  </button>
                )}
                <button
                  onClick={() => setShowAddKey(prev => !prev)}
                  style={{
                    backgroundColor: showAddKey ? '#0F172A' : '#FFF7ED',
                    color: showAddKey ? '#FFFFFF' : '#C25E00',
                    border: '1px solid #F6911E',
                    padding: '7px 14px',
                    borderRadius: '8px',
                    fontSize: '0.82rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  {showAddKey ? '✕ Cancelar' : '+ Clave Personalizada'}
                </button>
              </div>

              {/* Formulario desplegable para añadir clave */}
              {showAddKey && (
                <form
                  onSubmit={handleAddKey}
                  style={{
                    backgroundColor: '#FFFFFF',
                    border: '1px solid #FED7AA',
                    borderRadius: '10px',
                    padding: '14px 16px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                    boxShadow: '0 4px 12px rgba(246, 145, 30, 0.08)'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.84rem', fontWeight: 800, color: '#9A3412' }}>
                      ✨ Registrar Nueva Clave Dinámica en el Diccionario
                    </span>
                    <span style={{ fontSize: '0.72rem', color: '#64748B' }}>
                      Disponible para vincular en componentes con <code>&lt;EditableText dictKey="..." /&gt;</code> o <code>t(...)</code>
                    </span>
                  </div>

                  {newKeyError && (
                    <div style={{ color: '#DC2626', fontSize: '0.78rem', fontWeight: 600 }}>
                      ⚠️ {newKeyError}
                    </div>
                  )}

                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 1fr) minmax(320px, 2fr) auto', gap: '10px', alignItems: 'center' }}>
                    <input
                      type="text"
                      placeholder="Ej: playbook.custom.kpi_banner"
                      value={newKeyName}
                      onChange={(e) => setNewKeyName(e.target.value)}
                      style={{
                        padding: '7px 10px',
                        borderRadius: '6px',
                        border: '1px solid #CBD5E1',
                        fontSize: '0.82rem',
                        fontFamily: 'monospace'
                      }}
                    />
                    <input
                      type="text"
                      placeholder="Texto o copy que se mostrará por defecto..."
                      value={newKeyValue}
                      onChange={(e) => setNewKeyValue(e.target.value)}
                      style={{
                        padding: '7px 10px',
                        borderRadius: '6px',
                        border: '1px solid #CBD5E1',
                        fontSize: '0.82rem'
                      }}
                    />
                    <button
                      type="submit"
                      style={{
                        backgroundColor: '#F6911E',
                        color: '#FFFFFF',
                        border: 'none',
                        padding: '7px 16px',
                        borderRadius: '6px',
                        fontSize: '0.82rem',
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      Guardar Clave
                    </button>
                  </div>
                </form>
              )}

              {/* Pills de Secciones */}
              <div style={{ display: 'flex', gap: '6px', overflowX: 'auto', paddingBottom: '4px' }}>
                <button
                  onClick={() => setSelectedSection('all')}
                  style={{
                    padding: '4px 10px',
                    borderRadius: '16px',
                    border: selectedSection === 'all' ? '1px solid #F6911E' : '1px solid #E2E8F0',
                    backgroundColor: selectedSection === 'all' ? '#FFF7ED' : '#FFFFFF',
                    color: selectedSection === 'all' ? '#C25E00' : '#475569',
                    fontSize: '0.76rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                >
                  Todas las Secciones ({allKeys.length})
                </button>
                {DICTIONARY_SECTIONS.map(sec => {
                  const isSelected = selectedSection === sec.prefix;
                  const count = allKeys.filter(k => k.startsWith(sec.prefix)).length;
                  return (
                    <button
                      key={sec.id}
                      onClick={() => setSelectedSection(sec.prefix)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: '16px',
                        border: isSelected ? '1px solid #F6911E' : '1px solid #E2E8F0',
                        backgroundColor: isSelected ? '#FFF7ED' : '#FFFFFF',
                        color: isSelected ? '#C25E00' : '#475569',
                        fontSize: '0.76rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {sec.label} ({count})
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Tabla de Textos */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '1rem 1.75rem' }}>
              {filteredKeys.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '3rem', color: '#94A3B8' }}>
                  No se encontraron textos que coincidan con los filtros.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {filteredKeys.map(key => {
                    const isCustomKey = !(key in UI_DICTIONARY_DEFAULTS);
                    const defaultVal = !isCustomKey ? UI_DICTIONARY_DEFAULTS[key] : '— (Clave dinámica / personalizada)';
                    const currentVal = dictionary[key] !== undefined ? dictionary[key] : (isCustomKey ? '' : defaultVal);
                    const isRowEditing = editingRows[key] !== undefined;
                    const rowValue = isRowEditing ? editingRows[key] : currentVal;
                    const isModified = isCustomKey || currentVal !== defaultVal;

                    return (
                      <div
                        key={key}
                        style={{
                          backgroundColor: isCustomKey ? '#F0FDF4' : (isModified ? '#FFFDF8' : '#FFFFFF'),
                          border: isCustomKey ? '1px solid #86EFAC' : (isModified ? '1px solid #F6911E' : '1px solid #E2E8F0'),
                          borderRadius: '10px',
                          padding: '12px 16px',
                          display: 'grid',
                          gridTemplateColumns: 'minmax(220px, 1.2fr) minmax(240px, 1.5fr) minmax(280px, 2fr) auto',
                          gap: '14px',
                          alignItems: 'center'
                        }}
                      >
                        {/* Clave semántica */}
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                            <code style={{ fontSize: '0.76rem', color: '#0F172A', fontWeight: 700, wordBreak: 'break-all' }}>
                              {key}
                            </code>
                            {isCustomKey ? (
                              <span style={{ fontSize: '0.65rem', backgroundColor: '#DCFCE7', color: '#15803D', border: '1px solid #BBF7D0', padding: '1px 5px', borderRadius: '4px', fontWeight: 700 }}>
                                PERSONALIZADA
                              </span>
                            ) : (
                              isModified && (
                                <span style={{ fontSize: '0.65rem', backgroundColor: '#FFF7ED', color: '#C25E00', border: '1px solid #FFEDD5', padding: '1px 5px', borderRadius: '4px', fontWeight: 700 }}>
                                  EDITADO
                                </span>
                              )
                            )}
                          </div>
                        </div>

                        {/* Valor original de fábrica */}
                        <div style={{ fontSize: '0.8rem', color: isCustomKey ? '#059669' : '#64748B', backgroundColor: isCustomKey ? '#F0FDF4' : '#F8FAFC', padding: '6px 10px', borderRadius: '6px', border: '1px solid #F1F5F9', maxHeight: '70px', overflowY: 'auto' }}>
                          <span style={{ fontSize: '0.66rem', color: '#94A3B8', display: 'block', fontWeight: 700 }}>ORIGINAL FÁBRICA:</span>
                          {defaultVal}
                        </div>

                        {/* Editor de valor activo */}
                        <div>
                          <span style={{ fontSize: '0.66rem', color: isCustomKey ? '#15803D' : '#C25E00', display: 'block', fontWeight: 700, marginBottom: '2px' }}>
                            VALOR ACTIVO EN PANTALLA:
                          </span>
                          {(typeof defaultVal === 'string' && defaultVal.length > 80) || (typeof rowValue === 'string' && rowValue.length > 80) ? (
                            <textarea
                              rows={2}
                              value={rowValue}
                              onChange={(e) => handleRowChange(key, e.target.value)}
                              style={{
                                width: '100%',
                                fontSize: '0.84rem',
                                padding: '6px 8px',
                                border: '1px solid #CBD5E1',
                                borderRadius: '6px',
                                outline: 'none',
                                boxSizing: 'border-box'
                              }}
                            />
                          ) : (
                            <input
                              type="text"
                              value={rowValue}
                              onChange={(e) => handleRowChange(key, e.target.value)}
                              style={{
                                width: '100%',
                                fontSize: '0.84rem',
                                padding: '6px 8px',
                                border: '1px solid #CBD5E1',
                                borderRadius: '6px',
                                outline: 'none',
                                boxSizing: 'border-box'
                              }}
                            />
                          )}
                        </div>

                        {/* Botones de acción */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                          {isRowEditing && (
                            <button
                              onClick={() => handleSaveRow(key)}
                              style={{
                                backgroundColor: '#F6911E',
                                color: '#FFFFFF',
                                border: 'none',
                                padding: '5px 12px',
                                borderRadius: '6px',
                                fontSize: '0.74rem',
                                fontWeight: 700,
                                cursor: 'pointer'
                              }}
                            >
                              Guardar
                            </button>
                          )}
                          {isCustomKey ? (
                            <button
                              onClick={() => handleDeleteRow(key)}
                              title="Eliminar esta clave personalizada del diccionario"
                              style={{
                                backgroundColor: '#FEF2F2',
                                color: '#DC2626',
                                border: '1px solid #FECACA',
                                padding: '4px 8px',
                                borderRadius: '6px',
                                fontSize: '0.72rem',
                                cursor: 'pointer'
                              }}
                            >
                              🗑️ Eliminar
                            </button>
                          ) : (
                            isModified && (
                              <button
                                onClick={() => handleResetRow(key)}
                                title="Volver al texto de fábrica"
                                style={{
                                  backgroundColor: '#F1F5F9',
                                  color: '#64748B',
                                  border: '1px solid #E2E8F0',
                                  padding: '4px 8px',
                                  borderRadius: '6px',
                                  fontSize: '0.72rem',
                                  cursor: 'pointer'
                                }}
                              >
                                ↺ Fábrica
                              </button>
                            )
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        ) : (
          /* Tab de Seguridad, Contraseña PBKDF2 (14+ chars), CAPTCHA y MFA TOTP */
          <div style={{ flex: 1, padding: '2rem', maxWidth: '860px', margin: '0 auto', width: '100%', overflowY: 'auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '1.5rem', alignItems: 'start' }}>
            <div style={{ backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: '12px', padding: '1.5rem' }}>
              <h3 style={{ fontSize: '1.1rem', fontWeight: 800, color: '#191919', marginTop: 0 }}>
                Cambiar Contraseña Maestra (PBKDF2)
              </h3>
              <p style={{ fontSize: '0.8rem', color: '#64748B', lineHeight: 1.45 }}>
                Requisitos de seguridad: <strong>mínimo 14 caracteres</strong>, incluir mayúsculas, minúsculas, números y caracteres especiales.
              </p>

              <form onSubmit={handlePassSubmit} style={{ marginTop: '1rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Nueva Contraseña Segura (14+ caracteres):
                  </label>
                  <input
                    type="password"
                    value={newPass}
                    onChange={(e) => setNewPass(e.target.value)}
                    placeholder="Ej. Pvks#Spirit2026!Sec"
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      borderRadius: '6px',
                      border: '1px solid #CBD5E1',
                      fontSize: '0.88rem',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Confirmar Nueva Contraseña:
                  </label>
                  <input
                    type="password"
                    value={confirmPass}
                    onChange={(e) => setConfirmPass(e.target.value)}
                    placeholder="Repite la contraseña..."
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      borderRadius: '6px',
                      border: '1px solid #CBD5E1',
                      fontSize: '0.88rem',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>

                <div style={{ backgroundColor: '#FFFFFF', padding: '10px', borderRadius: '8px', border: '1px solid #CBD5E1' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                    <span style={{ fontSize: '0.74rem', fontWeight: 800, color: '#334155' }}>CAPTCHA de Verificación:</span>
                    <button type="button" onClick={loadSecurityTabState} style={{ background: 'none', border: 'none', color: '#0284C7', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer' }}>
                      🔄 Nuevo
                    </button>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    {passCaptcha?.imageDataUrl && (
                      <img src={passCaptcha.imageDataUrl} alt="CAPTCHA" style={{ height: '38px', borderRadius: '6px' }} />
                    )}
                    <input
                      type="text"
                      value={passCaptchaAnswer}
                      onChange={(e) => setPassCaptchaAnswer(e.target.value)}
                      placeholder="Resultado"
                      style={{ flex: 1, padding: '7px 10px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '0.85rem', fontWeight: 700 }}
                    />
                  </div>
                </div>

                {passMsg.text && (
                  <div style={{ fontSize: '0.8rem', fontWeight: 600, color: passMsg.type === 'error' ? '#EF4444' : '#10B981' }}>
                    {passMsg.text}
                  </div>
                )}

                <button
                  type="submit"
                  style={{
                    backgroundColor: '#F6911E',
                    color: '#FFFFFF',
                    border: 'none',
                    padding: '10px',
                    borderRadius: '8px',
                    fontWeight: 700,
                    fontSize: '0.86rem',
                    cursor: 'pointer'
                  }}
                >
                  Actualizar Contraseña Maestra
                </button>
              </form>
            </div>

            {/* Tarjeta de Autenticación Multifactor (MFA TOTP - Requisito 6.6) */}
            <div style={{ backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: '12px', padding: '1.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <h3 style={{ fontSize: '1.1rem', fontWeight: 800, color: '#191919', margin: 0 }}>
                  Autenticación Multifactor (MFA)
                </h3>
                <span style={{ fontSize: '0.72rem', fontWeight: 800, padding: '3px 8px', borderRadius: '10px', backgroundColor: mfaEnabled ? '#DCFCE7' : '#F1F5F9', color: mfaEnabled ? '#166534' : '#475569' }}>
                  {mfaEnabled ? 'ACTIVO (TOTP)' : 'INACTIVO'}
                </span>
              </div>
              <p style={{ fontSize: '0.8rem', color: '#64748B', lineHeight: 1.45 }}>
                Añade un segundo factor de autenticación (TOTP RFC 6238 compatible con Google Authenticator y Microsoft Authenticator) para proteger el acceso administrativo.
              </p>

              {!mfaSetupData && !mfaEnabled && (
                <button
                  type="button"
                  onClick={handleInitMfaSetup}
                  style={{
                    backgroundColor: '#0F172A',
                    color: '#FFFFFF',
                    border: 'none',
                    padding: '10px 16px',
                    borderRadius: '8px',
                    fontWeight: 700,
                    fontSize: '0.84rem',
                    cursor: 'pointer',
                    width: '100%',
                    marginTop: '0.75rem'
                  }}
                >
                  🔐 Configurar MFA (Generar Secreto TOTP)
                </button>
              )}

              {mfaSetupData && (
                <div style={{ marginTop: '0.85rem', backgroundColor: '#FFFFFF', padding: '12px', borderRadius: '8px', border: '1px solid #CBD5E1' }}>
                  <div style={{ fontSize: '0.76rem', color: '#334155', fontWeight: 700, marginBottom: '4px' }}>
                    Secreto Base32 para tu App Autenticadora:
                  </div>
                  <code style={{ display: 'block', backgroundColor: '#F1F5F9', padding: '8px', borderRadius: '6px', fontSize: '0.82rem', fontWeight: 800, color: '#0F172A', wordBreak: 'break-all', marginBottom: '10px' }}>
                    {mfaSetupData.secret}
                  </code>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Ingresa el código de 6 dígitos generado para confirmar:
                  </label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      type="text"
                      maxLength={6}
                      value={mfaVerifyCode}
                      onChange={(e) => setMfaVerifyCode(e.target.value)}
                      placeholder="000000"
                      style={{ flex: 1, padding: '8px 10px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '0.9rem', fontWeight: 800, letterSpacing: '0.15em', textAlign: 'center' }}
                    />
                    <button
                      type="button"
                      onClick={() => handleVerifyMfa(true)}
                      style={{ backgroundColor: '#16A34A', color: '#FFFFFF', border: 'none', padding: '8px 14px', borderRadius: '6px', fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer' }}
                    >
                      Activar MFA
                    </button>
                  </div>
                </div>
              )}

              {mfaEnabled && (
                <button
                  type="button"
                  onClick={() => handleVerifyMfa(false)}
                  style={{
                    backgroundColor: '#FEF2F2',
                    color: '#DC2626',
                    border: '1px solid #FECACA',
                    padding: '9px 14px',
                    borderRadius: '8px',
                    fontWeight: 700,
                    fontSize: '0.82rem',
                    cursor: 'pointer',
                    width: '100%',
                    marginTop: '0.75rem'
                  }}
                >
                  Desactivar MFA
                </button>
              )}

              {mfaMsg.text && (
                <div style={{ marginTop: '10px', fontSize: '0.8rem', fontWeight: 600, color: mfaMsg.type === 'error' ? '#EF4444' : '#10B981' }}>
                  {mfaMsg.text}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
