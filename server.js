// server.js
// Servidor de Producción Node.js + Express para Railway
// Cumple con los Requisitos de Seguridad para Sitios y Aplicaciones Web v1.0 (Bepensa Spirits)

import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import apiRouter from './server/api.js';
import { initDatabase, recordErrorInDb } from './server/db.js';
import {
  securityHeadersMiddleware,
  geofenceMiddleware,
  sanitizeBodyMiddleware,
  GENERIC_ERROR_MESSAGE
} from './server/security.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// 1. Cabeceras HTTP de Seguridad OWASP (CSP, HSTS >= 6 meses + includeSubDomains, X-Content-Type-Options: nosniff, Secure Cookies)
app.use(securityHeadersMiddleware);

// 11. Control de acceso mediante Geocercas
app.use(geofenceMiddleware);

// Configuración CORS segura
const allowedOrigins = process.env.CORS_ALLOWED_ORIGINS
  ? process.env.CORS_ALLOWED_ORIGINS.split(',').map(o => o.trim())
  : null;

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || !allowedOrigins || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Origen no autorizado por política CORS'));
  },
  credentials: true
}));

// Limitación de payload y sanitización de entradas (Requisito 4)
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(sanitizeBodyMiddleware);

// Rutas API
app.use('/api', apiRouter);

// Servir archivos estáticos del frontend compilado por Vite aplicando X-Content-Type-Options: nosniff en todos los recursos
const DIST_DIR = path.resolve(__dirname, 'dist');
app.use(express.static(DIST_DIR, {
  maxAge: '1d',
  setHeaders: (res, filePath) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    if (filePath.includes('/assets/')) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  }
}));

// Redirigir cualquier otra ruta no encontrada a index.html (SPA client-side routing)
app.use((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(path.join(DIST_DIR, 'index.html'));
});

// Manejador global de errores con mensaje genérico (Requisito 3.1 y 3.3)
app.use(async (err, req, res, _next) => {
  await recordErrorInDb('EXPRESS_GLOBAL_HANDLER', err?.message || 'Error interno', {
    path: req.originalUrl,
    method: req.method
  });
  res.status(500).json({
    success: false,
    error: GENERIC_ERROR_MESSAGE
  });
});

const defaultPort = 80;
const envPort = process.env.PORT ? parseInt(process.env.PORT, 10) : null;

// Escuchar en el puerto 80 por defecto (o envPort si no se requiere dual binding)
const activePort = envPort || defaultPort;
app.listen(activePort, '0.0.0.0', () => {
  console.log('----------------------------------------------------');
  console.log(`🚀 Servidor Tools PVKS AI escuchando en http://0.0.0.0:${activePort}`);
  console.log(`✓ Cabeceras OWASP (CSP, HSTS, X-Content-Type-Options) activas`);
  console.log(`✓ Frontend SPA listo en ${DIST_DIR}`);
  console.log('----------------------------------------------------');
});

if (envPort && envPort !== defaultPort && process.env.NODE_ENV === 'production') {
  try {
    app.listen(defaultPort, '0.0.0.0', () => {
      console.log(`🚀 Servidor escuchando también en http://0.0.0.0:${defaultPort}`);
    });
  } catch {}
}

// Inicializar almacenamiento y base de datos en segundo plano
initDatabase().catch(err => {
  console.error('[DB] Fallo inicializando almacenamiento:', err.message);
});
