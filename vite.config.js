import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import { fileURLToPath } from 'node:url';
import express from 'express';
import apiRouter from './server/api.js';
import { initDatabase, recordErrorInDb } from './server/db.js';
import {
  securityHeadersMiddleware,
  geofenceMiddleware,
  sanitizeBodyMiddleware,
  validateUploadedImage,
  GENERIC_ERROR_MESSAGE
} from './server/security.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Escapa caracteres especiales para evitar inyección de RegExp (Requisito 4)
function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Plugin de desarrollo para recibir imágenes vía drag & drop con validación de extensión, tamaño y magic bytes (Requisito 5)
function imageUploadPlugin() {
  return {
    name: 'pvks-image-upload-endpoint',
    configureServer(server) {
      server.middlewares.use('/api/upload-image', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }

        let rawBody = '';
        let totalBytes = 0;
        const MAX_RAW_BODY = 8 * 1024 * 1024; // 8 MB límite de payload Base64

        req.on('data', chunk => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_RAW_BODY) {
            res.statusCode = 413;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: 'La imagen excede el límite máximo de tamaño permitido.' }));
            req.destroy();
            return;
          }
          rawBody += chunk;
        });

        req.on('end', async () => {
          try {
            const { filename, folder = 'lullaby', base64Data, homeId } = JSON.parse(rawBody);

            if (!filename || !base64Data) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: 'Faltan parámetros filename o base64Data' }));
              return;
            }

            // Extraer buffer binario a partir de Base64
            const base64Clean = String(base64Data).replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
            const buffer = Buffer.from(base64Clean, 'base64');

            // Requisito 5: Validar extensión, tamaño y contenido binario (magic bytes)
            const imgValidation = validateUploadedImage(filename, buffer);
            if (!imgValidation.valid) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: imgValidation.error }));
              return;
            }

            // Sanitizar nombre de archivo y carpeta para evitar path traversal
            const cleanFolder = String(folder).replace(/[^a-zA-Z0-9_-]/g, '') || 'lullaby';
            const originalExt = path.extname(imgValidation.sanitizedName).toLowerCase() || '.jpg';
            const baseName = path.basename(imgValidation.sanitizedName, originalExt)
              .toLowerCase()
              .replace(/[^a-zA-Z0-9_-]/g, '-');

            const cleanFilename = `${baseName}${originalExt}`;

            // Carpeta destino en public/images/{folder}
            const publicDir = path.resolve(__dirname, 'public/images', cleanFolder);
            if (!fs.existsSync(publicDir)) {
              fs.mkdirSync(publicDir, { recursive: true });
            }

            const filePath = path.join(publicDir, cleanFilename);
            fs.writeFileSync(filePath, buffer);

            // Si existe la carpeta dist/images/{folder}, sincronizar también
            const distDir = path.resolve(__dirname, 'dist/images', cleanFolder);
            if (fs.existsSync(distDir)) {
              fs.writeFileSync(path.join(distDir, cleanFilename), buffer);
            }

            const relativeUrl = `/images/${cleanFolder}/${cleanFilename}`;

            // Si se especificó un homeId, sanitizarlo estrictamente antes de construir RegExp
            if (homeId && /^[a-zA-Z0-9_-]+$/.test(String(homeId))) {
              try {
                const schemaPath = path.resolve(__dirname, 'src/playbook/data/schema.js');
                if (fs.existsSync(schemaPath)) {
                  let schemaContent = fs.readFileSync(schemaPath, 'utf8');
                  const safeHomeId = escapeRegExp(homeId);
                  const regex = new RegExp(`(id:\\s*['"]${safeHomeId}['"][\\s\\S]*?imagenUrl:\\s*['"])([^'"]+)(['"])`);
                  if (regex.test(schemaContent)) {
                    schemaContent = schemaContent.replace(regex, `$1${relativeUrl}$3`);
                    fs.writeFileSync(schemaPath, schemaContent, 'utf8');
                  }
                }
              } catch (schemaErr) {
                await recordErrorInDb('UPLOAD_PLUGIN_SCHEMA', schemaErr.message);
              }
            }

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({
              success: true,
              filename: cleanFilename,
              folder: cleanFolder,
              url: relativeUrl,
              sizeBytes: buffer.length,
              savedAt: new Date().toISOString()
            }));
          } catch (err) {
            await recordErrorInDb('UPLOAD_IMAGE_PLUGIN', err.message);
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: GENERIC_ERROR_MESSAGE }));
          }
        });
      });
    }
  };
}

function apiDevPlugin() {
  return {
    name: 'pvks-api-dev-server',
    async configureServer(server) {
      try {
        await initDatabase();
      } catch (e) {
        console.warn('DB init warning in dev:', e.message);
      }
      // Aplicar cabeceras de seguridad también en el servidor de desarrollo
      server.middlewares.use(securityHeadersMiddleware);
      server.middlewares.use(geofenceMiddleware);

      const apiApp = express();
      apiApp.disable('x-powered-by');
      apiApp.use(express.json({ limit: '10mb' }));
      apiApp.use(express.urlencoded({ extended: true, limit: '10mb' }));
      apiApp.use(sanitizeBodyMiddleware);
      apiApp.use(apiRouter);
      server.middlewares.use('/api', apiApp);
    }
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), imageUploadPlugin(), apiDevPlugin()],
});
