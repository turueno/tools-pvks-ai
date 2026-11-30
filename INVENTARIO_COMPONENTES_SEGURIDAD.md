# Documentación e Inventario de Componentes de Software e Infraestructura

**Proyecto:** Tools PVKS AI & Decision Engine Suite  
**Normativa de Referencia:** *Requisitos de seguridad para sitios y aplicaciones Web v1.0 (Sección 7 - Documentación e inventario de componentes)*  
**Última actualización:** 30 de Noviembre de 2026

De conformidad con el numeral **7. Documentación e inventario de componentes**, a continuación se mantiene el inventario actualizado de todos los componentes de software e infraestructura/hardware virtualizado utilizados en el desarrollo y operación de la aplicación web, incluyendo los 6 atributos obligatorios:
- Nombre de componente
- Tipo de componente
- Versión
- Fabricante
- Fecha de incorporación
- Función

---

## 1. Inventario de Componentes de Software (Producción & Backend)

| Nombre de componente | Tipo de componente | Versión | Fabricante | Fecha de incorporación | Función |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Node.js Runtime (Alpine Linux)** | Entorno de Ejecución / Contenedor Base | `20.x LTS` (`node:20-alpine`) | OpenJS Foundation / Docker Official | 2026-01-16 | Ejecución del servidor backend Express, módulo criptográfico nativo (`node:crypto` para AES-256-GCM, PBKDF2-SHA512, HMAC-SHA256, TOTP) y compilación de assets. |
| **Express** | Framework Backend HTTP / API REST | `5.2.1` | OpenJS Foundation / ExpressJS | 2026-09-21 | Enrutamiento HTTP (`/api/*`), entrega de recursos estáticos con cabeceras OWASP (`CSP`, `HSTS`, `X-Content-Type-Options`) y middlewares de seguridad. |
| **pg (node-postgres)** | Cliente de Base de Datos Relacional | `8.23.0` | Brian Carlson (`brianc`) | 2026-09-28 | Conexión mediante pool TLS 1.3 y consultas SQL parametrizadas contra PostgreSQL para prevenir inyección SQL. |
| **cors** | Middleware de Seguridad HTTP | `2.8.6` | ExpressJS | 2026-09-21 | Control de acceso de recursos de origen cruzado (Cross-Origin Resource Sharing) con soporte de credenciales seguras. |
| **multer** | Middleware de Carga de Archivos | `2.4.0` | ExpressJS | 2026-09-28 | Recepción multipart/form-data con límite estricto de tamaño (15 MB) previa a la validación binaria de magic bytes y extensión. |
| **pdf-parse** | Librería de Procesamiento Documental | `2.4.5` | Mehmet Kozan / Mozilla PDF.js | 2026-09-28 | Extracción de texto en memoria a partir de documentos PDF validados por firma binaria (`%PDF-`). |
| **officeparser** | Librería de Procesamiento Documental | `8.0.0` | Harshankur (`harshankur`) | 2026-09-28 | Extracción de texto de archivos Office OpenXML (`.docx`, `.pptx`, `.xlsx`) validados previamente por firma ZIP (`PK\x03\x04`). |

---

## 2. Inventario de Componentes de Software (Frontend SPA)

| Nombre de componente | Tipo de componente | Versión | Fabricante | Fecha de incorporación | Función |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **React** | Librería de Interfaz de Usuario (UI) | `19.2.0` | Meta Platforms, Inc. | 2026-01-16 | Renderizado declarativo de componentes con escape automático anti-XSS en vistas analíticas y modales de administración. |
| **React DOM** | Renderizador Web DOM | `19.2.0` | Meta Platforms, Inc. | 2026-01-16 | Montaje del árbol de componentes React en el navegador y gestión de eventos. |
| **Vite** | Empaquetador y Servidor de Build | `7.2.4` | Evan You / VoidZero Inc. | 2026-01-16 | Compilación y empaquetado local de módulos ES, generación de hashes de integridad en nombres de assets (`/assets/*`) sin dependencias de CDNs externos. |
| **@vitejs/plugin-react** | Complemento de Compilación | `5.1.1` | ViteJS Team | 2026-01-16 | Transformación de sintaxis JSX y Fast Refresh durante el desarrollo. |
| **ESLint** | Herramienta de Análisis Estático (SAST / Linter) | `9.39.1` | OpenJS Foundation / ESLint | 2026-01-16 | Verificación estática de calidad de código y detección temprana de patrones inseguros en JavaScript/React. |

---

## 3. Inventario de Componentes del Submódulo Analítico (Decision Engine Suite)

| Nombre de componente | Tipo de componente | Versión | Fabricante | Fecha de incorporación | Función |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Python Runtime** | Lenguaje / Entorno de Ejecución | `3.11+` | Python Software Foundation | 2025-10-29 | Ejecución de motores matemáticos multicriterio (AHP, TOPSIS, Fuzzy AHP, PROMETHEE, ANP). |
| **Streamlit** | Framework de Aplicaciones de Datos | `Latest Stable` | Snowflake Inc. | 2025-10-29 | Interfaz interactiva para simulaciones multicriterio del submódulo Decision Engine Suite. |
| **NumPy** | Librería de Cálculo Numérico | `Latest Stable` | NumPy Developers | 2025-10-29 | Álgebra matricial, cálculo de eigenvalores y normalización de matrices de decisión. |
| **Pandas** | Librería de Estructura de Datos | `Latest Stable` | NumFOCUS / Pandas Team | 2025-10-29 | Procesamiento tabular de alternativas, criterios y pesos de evaluación. |
| **OpenPyXL** | Librería de Importación/Exportación Excel | `Latest Stable` | Eric Gazoni & Charlie Clark | 2025-10-29 | Lectura y exportación de matrices multicriterio en formato `.xlsx`. |
| **Pytest** | Framework de Pruebas Automatizadas | `Latest Stable` | Holger Krekel / Pytest Team | 2025-10-29 | Ejecución de pruebas unitarias y de consistencia matemática del motor de decisiones. |

---

## 4. Inventario de Infraestructura y Hardware Virtualizado (Hosting Cloud - Sección 9)

| Nombre de componente | Tipo de componente | Versión | Fabricante | Fecha de incorporación | Función |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Railway Cloud Container (VPS / PaaS Dedicado)** | Infraestructura Cloud / Contenedor Aislado | `Docker Engine v26+` | Railway Corp. | 2026-09-21 | Alojamiento dedicado no compartido en la nube con terminación TLS 1.3, aislamiento de recursos de cómputo y red privada interna. |
| **Railway Managed PostgreSQL** | Motor de Base de Datos Relacional Cloud | `PostgreSQL 16` | PostgreSQL Global Development Group / Railway Corp. | 2026-09-29 | Almacenamiento relacional persistente con soporte JSONB para tablas `pvks_settings`, `pvks_dictionary`, `pvks_playbooks`, `pvks_tokens`, `pvks_audit` y `pvks_error_logs`. |
| **Railway Persistent Volume (`/app/data`)** | Almacenamiento de Bloque Cloud (SSD) | `Cloud Block Storage v1` | Railway Corp. | 2026-09-29 | Almacenamiento persistente de respaldo para artefactos cifrados con AES-256-GCM (`cloud_store.json` y sesiones de ingesta). |
