// src/playbook/components/shared/ViewErrorBoundary.jsx
// Requisito 3.1 y 3.3: Registra errores técnicos en el servidor con fecha, hora y módulo afectado,
// y presenta al usuario un mensaje claro pero genérico sin exponer detalles técnicos ni rutas internas.

import React from 'react';
import { reportClientErrorToServer } from '../../../logic/sync/pvksSyncClient.js';

export class ViewErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, errorInfo) {
    const modulo = `UI_VIEW_${(this.props.viewName || 'UNKNOWN').toUpperCase()}`;
    const descripcionTecnica = error?.message || 'Error de renderizado en interfaz';
    reportClientErrorToServer(modulo, descripcionTecnica, {
      componentStack: errorInfo?.componentStack ? String(errorInfo.componentStack).slice(0, 500) : undefined
    });
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.viewName !== this.props.viewName) {
      this.setState({ hasError: false });
    }
  }

  handleReset = () => {
    this.setState({ hasError: false });
    if (this.props.onReset) {
      this.props.onReset();
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div style={{ maxWidth: '800px', margin: '3rem auto', padding: '2rem', backgroundColor: '#FFFFFF', borderRadius: '16px', border: '1.5px solid #FCA5A5', boxShadow: '0 4px 20px rgba(239, 68, 68, 0.08)', textAlign: 'center' }}>
          <div style={{ fontSize: '2.5rem', marginBottom: '10px' }}>⚠️</div>
          <h2 style={{ fontSize: '1.4rem', fontWeight: 900, color: '#991B1B', margin: '0 0 8px 0' }}>
            Aviso del Sistema
          </h2>
          <p style={{ color: '#475569', fontSize: '0.95rem', lineHeight: 1.5, marginBottom: '1.5rem' }}>
            Ha ocurrido un error inesperado. Por favor, intente nuevamente más tarde.
          </p>
          <div style={{ display: 'flex', justifyContent: 'center', gap: '10px' }}>
            <button
              onClick={this.handleReset}
              style={{
                backgroundColor: '#DC2626',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '8px',
                padding: '8px 18px',
                fontSize: '0.85rem',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              🔄 Reintentar Vista
            </button>
            {this.props.onNavigate && (
              <button
                onClick={() => {
                  this.setState({ hasError: false });
                  this.props.onNavigate('overview');
                }}
                style={{
                  backgroundColor: '#F1F5F9',
                  color: '#475569',
                  border: '1px solid #CBD5E1',
                  borderRadius: '8px',
                  padding: '8px 18px',
                  fontSize: '0.85rem',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                ← Volver a Overview
              </button>
            )}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
