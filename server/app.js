import express from 'express';
import './asyncErrors.js';
import compression from 'compression';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import { config } from './config.js';
import { devicesRouter } from './routes/devices.routes.js';
import { loansRouter } from './routes/loans.routes.js';
import { peopleRosterRouter } from './routes/peopleRoster.routes.js';
import { importArchiveRouter } from './routes/importArchive.routes.js';
import { agendaRouter } from './routes/agenda.routes.js';
import { tasksRouter } from './routes/tasks.routes.js';
import { analyticsRouter } from './routes/analytics.routes.js';
import { assistantRouter } from './routes/assistant.routes.js';
import { prestamosRouter } from './routes/prestamos.routes.js';
import { procedimientosRouter } from './routes/procedimientos.routes.js';
import { healthRouter } from './routes/health.routes.js';
import { classroomsRouter } from './routes/classrooms.routes.js';
import { toolsRouter } from './routes/tools.routes.js';
import { operationsRouter } from './routes/operations.routes.js';
import { authRouter } from './routes/auth.routes.js';
import { sitesRouter } from './routes/sites.routes.js';
import { inventoryRouter } from './routes/inventory.routes.js';
import { photoPassesRouter } from './routes/photoPasses.routes.js';
import { ticketsRouter } from './routes/tickets.routes.js';
import { invitesRouter } from './routes/invites.routes.js';
import { adminUsersRouter } from './routes/adminUsers.routes.js';
import { googleAuthRouter } from './routes/googleAuth.routes.js';
import { notificationsRouter } from './routes/notifications.routes.js';
import { userPrefsRouter } from './routes/userPrefs.routes.js';
import { calendarRouter, publicCalendarRouter } from './routes/calendar.routes.js';
import { schedulesRouter } from './routes/schedules.routes.js';
import { pettyCashRouter } from './routes/pettyCash.routes.js';
import { suggestionsRouter } from './routes/suggestions.routes.js';
import { remindersRouter } from './routes/reminders.routes.js';
import { knowledgeRouter } from './routes/knowledge.routes.js';
import { canvasRouter } from './routes/canvas.routes.js';
import { historyRouter } from './routes/history.routes.js';
import { changeRequestsAdminRouter, changeRequestsRouter } from './routes/changeRequests.routes.js';
import { mcpConnectionsRouter, mcpRouter } from './routes/mcp.routes.js';
import { invalidateDeviceInventoryCache } from './services/deviceInventory.service.js';
import { authMiddleware, getUserSession, invalidateSessionCache, isSuperadmin, normalizeSiteCode, requireEditor, requireModuleEditor } from './services/siteContext.service.js';

// La app Express sin levantar el puerto ni los workers: index.js la arranca y
// los tests de integración la montan sobre una base SQLite temporal.
export const app = express();
// Caddy corre en el mismo host (127.0.0.1): confiar en su X-Forwarded-For para
// que req.ip sea el cliente real y no el proxy (lo usa el límite de intentos de login).
app.set('trust proxy', 'loopback, uniquelocal');
// gzip para HTML/CSS/JS/JSON. El CSS del bundle pasa de ~250 kB a ~46 kB y las
// respuestas de /api/devices bajan muchísimo. No asumimos que el reverse proxy
// comprima: en Caddy el `encode` es opt-in.
app.use(compression());
// El frontend se sirve desde el mismo origen (en dev, Vite proxea), así que CORS
// solo hace falta para los orígenes propios. Antes respondía a cualquiera.
const allowedOrigins = new Set([
  config.appBaseUrl,
  config.techassetPublicUrl,
  'http://localhost:5173', 'http://127.0.0.1:5173',
  'http://localhost:8000', 'http://127.0.0.1:8000'
].filter(Boolean).map(value => { try { return new URL(value).origin; } catch { return ''; } }).filter(Boolean));
app.use(cors({ origin: (origin, done) => done(null, !origin || allowedOrigins.has(origin)) }));
app.use(cookieParser());
app.use(express.json({ limit: `${Math.max(2, config.maxUploadMb)}mb` }));
// Adjuntos: viven en /uploads/<categoría>/<SEDE>/<archivo> y solo los ve quien
// tiene sesión con acceso a esa sede (comprobantes de caja chica, fotos de
// inventario, PDFs de tickets...). Los logos de sede quedan públicos porque
// van en mails y antes del login.
// fallthrough: false = un adjunto que no existe da 404, no el index.html de la SPA.
const serveUploads = express.static(path.join(config.rootDir, 'data', 'uploads'), { maxAge: '7d', immutable: true, fallthrough: false });
app.use('/uploads', (req, res, next) => {
  const [category, siteSegment, ...rest] = req.path.split('/').filter(Boolean);
  if (category === 'site-logos') return serveUploads(req, res, next);
  const session = getUserSession(req);
  if (!session) return res.status(401).type('text').send('Necesitás iniciar sesión.');
  // Adjuntos viejos sin carpeta de sede (/uploads/<categoría>/<archivo>): basta con la sesión.
  if (!rest.length) return serveUploads(req, res, next);
  const site = normalizeSiteCode(siteSegment);
  const allowed = isSuperadmin(session.user) || session.sites.some(item => normalizeSiteCode(item.siteCode) === site);
  if (!allowed) return res.status(403).type('text').send('No tenés permiso para esta sede.');
  return serveUploads(req, res, next);
});

// Los GET del API se revalidan siempre, pero con ETag: si el cuerpo no cambió
// desde el último poll, el navegador recibe un 304 vacío en vez del JSON entero.
// Es lo que hace que el auto-refresh cueste casi nada estando quieto.
app.use('/api', (req, res, next) => {
  if (req.method === 'GET') res.set('Cache-Control', 'no-cache, private');
  next();
});

// Escrituras que cambian quién accede a qué (usuarios, roles, sedes, login):
// al terminar se limpia la caché de sesiones para que rijan al instante.
const ACCESS_WRITE_PATHS = /^\/(auth|allowed-users|sites|admin|invites|user|site-settings)\b/;
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && ACCESS_WRITE_PATHS.test(req.path)) res.on('finish', invalidateSessionCache);
  next();
});
app.use('/api', healthRouter);
app.use('/api', authRouter);
app.use('/api', googleAuthRouter);
// Pedidos de cambios (admin): sesión propia por contraseña, sin sesión de usuario.
app.use('/api', changeRequestsAdminRouter);
// Mudanza de servidor (solo con IMPORT_TOKEN): recibe los adjuntos en un .tar.gz.
app.use('/api', importArchiveRouter);
app.use('/', publicCalendarRouter);
// Conector MCP de Tareas (asistentes de IA): /mcp, /oauth y /.well-known, con su propio token.
app.use('/', mcpRouter);
app.use('/api', authMiddleware);
// El operador de cada movimiento es quien tiene la sesión, no lo que diga el
// body: antes el historial registraba cualquier nombre que mandara el cliente.
app.use('/api', (req, _res, next) => {
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    const nombre = req.user?.nombre || req.user?.email || '';
    if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
      req.body.operator = nombre;
      req.body.operador = nombre;
    }
    if (req.query?.operator) req.query.operator = nombre;
  }
  next();
});
app.use('/api', sitesRouter);
app.use('/api', invitesRouter);
app.use('/api', adminUsersRouter);
app.use('/api', notificationsRouter);
app.use('/api', userPrefsRouter);
app.use('/api', calendarRouter);
app.use('/api', analyticsRouter);
// Sugerencias permite crear, votar y comentar a cualquier usuario con acceso de
// lectura al módulo; el router aplica propiedad y permisos de gestión por acción.
app.use('/api', suggestionsRouter);
app.use('/api', remindersRouter);
// Pedidos de cambios: abierto a toda cuenta con sesión, sin importar el rol en la
// sede, así que va antes de requireEditor.
app.use('/api', changeRequestsRouter);
// Conexiones MCP de cada persona: son suyas, así que tampoco dependen del rol.
app.use('/api', mcpConnectionsRouter);
// Base de conocimiento y canvas: estaban programados pero sin montar. Chequean
// canViewModule/canEditModule adentro; en el front son módulos que cada sede prende.
app.use('/api', knowledgeRouter);
app.use('/api', canvasRouter);
// A partir de acá, bloquear escrituras a usuarios de solo consulta.
// (sitesRouter ya valida manager/superadmin por endpoint.)
app.use('/api', requireEditor);
// Cualquier escritura de equipos/préstamos invalida el inventario cacheado de
// la sede, aunque la ruta no lo haga explícitamente (metadata, vida útil...).
const INVENTORY_WRITE_PATHS = /^\/(devices|device-groups|lifecycle|loans|prestamos|devoluciones)\b/;
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && INVENTORY_WRITE_PATHS.test(req.path)) {
    res.on('finish', () => invalidateDeviceInventoryCache('write', req.siteCode));
  }
  next();
});
app.use('/api', requireModuleEditor);
app.use('/api', devicesRouter);
app.use('/api', loansRouter);
app.use('/api', peopleRosterRouter);
app.use('/api', inventoryRouter);
app.use('/api', photoPassesRouter);
app.use('/api', ticketsRouter);
app.use('/api', agendaRouter);
app.use('/api', schedulesRouter);
app.use('/api', pettyCashRouter);
app.use('/api', tasksRouter);
app.use('/api', assistantRouter);
app.use('/api', prestamosRouter);
app.use('/api', procedimientosRouter);
app.use('/api', classroomsRouter);
app.use('/api', toolsRouter);
app.use('/api', operationsRouter);
app.use('/api', historyRouter);
// Una ruta de API que no existe responde 404 en JSON. Antes caía en el
// fallback de la SPA y devolvía el index.html con 200: el front recibía HTML
// donde esperaba JSON y el error quedaba escondido.
app.use('/api', (req, res) => res.status(404).json({ ok: false, error: `No existe ${req.method} /api${req.path}.` }));

const distDir = path.join(config.rootDir, 'dist');
// Los assets de Vite llevan hash en el nombre: se pueden cachear para siempre y
// el browser deja de revalidarlos en cada carga. index.html y sw.js, en cambio,
// siempre se revalidan para que un deploy nuevo se tome enseguida.
app.use('/assets', express.static(path.join(distDir, 'assets'), {
  immutable: true,
  maxAge: '1y'
}));
app.use(express.static(distDir, {
  maxAge: '1h',
  setHeaders(res, filePath) {
    const name = path.basename(filePath);
    if (name === 'index.html' || name === 'sw.js' || name === 'manifest.webmanifest') {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));
app.get('*', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(distDir, 'index.html'), error => {
    if (error) res.status(200).send('TechAsset - NFS backend activo. En desarrollo abrí http://127.0.0.1:5173; para producción ejecutá npm run build.');
  });
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ ok: false, error: error.message || 'Error interno' });
});
