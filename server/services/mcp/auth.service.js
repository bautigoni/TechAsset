// Conector MCP: quién se conecta y con qué permiso.
//
// Hay dos maneras de conectar un asistente de IA, y las dos actúan con la cuenta
// de una persona de TechAsset:
// - OAuth (Claude, ChatGPT...): se pega la dirección del conector, la app manda a
//   la persona a TechAsset, entra con su cuenta y acepta. Token corto + renovación.
// - Código personal: para programas que piden un token (Claude Code, Cursor...).
//   Se genera en Configuración y se ve una sola vez.
//
// En la base quedan solo los hashes. Los permisos NO viven en el token: en cada
// llamada se lee la cuenta, así que desactivar a alguien o cambiarle el rol corta
// o cambia lo que su asistente puede hacer en el momento.
import crypto from 'node:crypto';
import { getDb, nowIso } from '../../db.js';
import { getUserSites } from '../siteContext.service.js';

export const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 60 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;
const LAST_USED_WRITE_MS = 60 * 1000;
const MAX_PERSONAL_PER_USER = 10;
const MAX_CLIENTS = 500;

const sha256 = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const newSecret = prefix => `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;
const inFuture = ms => new Date(Date.now() + ms).toISOString();
const expired = iso => Boolean(iso) && new Date(iso).getTime() < Date.now();

/** Error con el código que pide OAuth ("invalid_grant"...). */
export class OAuthError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// ── Apps (registro dinámico) ────────────────────────────────────────────

// Esquemas propios de apps de escritorio conocidas. Cualquier otro se rechaza:
// "javascript:" o "data:" como destino serían un agujero.
const APP_SCHEMES = new Set(['cursor:', 'vscode:', 'vscode-insiders:', 'windsurf:', 'claude:']);
const isLoopback = url => url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

function isSafeRedirect(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.hash || url.username || url.password) return false;
  return url.protocol === 'https:' || isLoopback(url) || APP_SCHEMES.has(url.protocol);
}

export function registerClient({ client_name: name, redirect_uris: uris } = {}) {
  const list = Array.isArray(uris) ? uris.map(String).slice(0, 10) : [];
  if (!list.length || !list.every(isSafeRedirect)) throw new OAuthError('invalid_redirect_uri', 'redirect_uris tiene que traer direcciones https (o locales) válidas.');
  const db = getDb();
  pruneClients(db);
  if (Number(db.prepare('SELECT COUNT(*) AS total FROM mcp_clients').get().total) >= MAX_CLIENTS) {
    throw new OAuthError('temporarily_unavailable', 'Hay demasiadas apps registradas. Probá más tarde.', 503);
  }
  const client = { id: crypto.randomUUID(), name: cleanName(name) || 'Asistente de IA', redirectUris: list };
  db.prepare('INSERT INTO mcp_clients (client_id, client_name, redirect_uris_json, created_at) VALUES (?, ?, ?, ?)').run(client.id, client.name, JSON.stringify(list), nowIso());
  return client;
}

export function getClient(clientId) {
  const row = clientId ? getDb().prepare('SELECT * FROM mcp_clients WHERE client_id=?').get(String(clientId)) : null;
  if (!row) return null;
  let redirectUris = [];
  try { redirectUris = JSON.parse(row.redirect_uris_json || '[]'); } catch { /* fila rota: sin destinos, no se puede usar */ }
  return { id: row.client_id, name: row.client_name || 'Asistente de IA', redirectUris };
}

/** Destino registrado por la app. Los locales pueden cambiar de puerto (RFC 8252). */
export function isRegisteredRedirect(client, value) {
  if (client.redirectUris.includes(value)) return true;
  let asked;
  try { asked = new URL(value); } catch { return false; }
  if (!isLoopback(asked)) return false;
  return client.redirectUris.some(item => {
    const known = new URL(item);
    return isLoopback(known) && known.hostname === asked.hostname && known.pathname === asked.pathname && known.search === asked.search;
  });
}

// El registro es abierto (lo exige el protocolo): lo que nadie usó en un día se borra.
function pruneClients(db) {
  db.prepare('DELETE FROM mcp_clients WHERE created_at<? AND client_id NOT IN (SELECT client_id FROM mcp_connections)').run(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
}

// ── Autorización (código → tokens) ──────────────────────────────────────

// En memoria: viven 5 minutos y son de un solo uso.
const codes = new Map();

export function issueCode({ clientId, userId, redirectUri, codeChallenge, canWrite }) {
  for (const [key, value] of codes) if (value.expiresAt < Date.now()) codes.delete(key);
  const code = newSecret('tac');
  codes.set(sha256(code), { clientId, userId, redirectUri, codeChallenge, canWrite, expiresAt: Date.now() + CODE_TTL_MS });
  return code;
}

export function exchangeCode({ code, clientId, redirectUri, codeVerifier }) {
  const key = sha256(code || '');
  const grant = codes.get(key);
  codes.delete(key);
  if (!grant || grant.expiresAt < Date.now()) throw new OAuthError('invalid_grant', 'El código venció o ya se usó.');
  if (grant.clientId !== clientId || grant.redirectUri !== redirectUri) throw new OAuthError('invalid_grant', 'El código es de otra app.');
  const challenge = crypto.createHash('sha256').update(String(codeVerifier || '')).digest('base64url');
  if (challenge !== grant.codeChallenge) throw new OAuthError('invalid_grant', 'La verificación PKCE no coincide.');
  const client = getClient(clientId);
  if (!client) throw new OAuthError('invalid_client', 'App desconocida.', 401);
  const ts = nowIso();
  // Reconectar la misma app reemplaza la conexión anterior en vez de acumularlas.
  getDb().prepare("UPDATE mcp_connections SET revoked_at=? WHERE user_id=? AND client_id=? AND kind='oauth' AND revoked_at=''").run(ts, grant.userId, clientId);
  const info = getDb().prepare("INSERT INTO mcp_connections (user_id, kind, name, client_id, can_write, created_at) VALUES (?, 'oauth', ?, ?, ?, ?)")
    .run(grant.userId, client.name, clientId, grant.canWrite ? 1 : 0, ts);
  return issueTokens(info.lastInsertRowid);
}

export function refreshTokens({ refreshToken, clientId }) {
  const row = getDb().prepare("SELECT * FROM mcp_connections WHERE refresh_hash=? AND kind='oauth' AND revoked_at=''").get(sha256(refreshToken || ''));
  if (!refreshToken || !row || row.client_id !== clientId || expired(row.refresh_expires_at)) throw new OAuthError('invalid_grant', 'La conexión venció. Volvé a conectar el asistente.');
  return issueTokens(row.id);
}

function issueTokens(connectionId) {
  const accessToken = newSecret('tat');
  const refreshToken = newSecret('tar');
  getDb().prepare('UPDATE mcp_connections SET access_hash=?, access_expires_at=?, refresh_hash=?, refresh_expires_at=? WHERE id=?')
    .run(sha256(accessToken), inFuture(ACCESS_TTL_MS), sha256(refreshToken), inFuture(REFRESH_TTL_MS), connectionId);
  return { access_token: accessToken, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refreshToken, scope: 'tareas' };
}

export function revokeToken(token) {
  const hash = sha256(token || '');
  if (token) getDb().prepare("UPDATE mcp_connections SET revoked_at=? WHERE (access_hash=? OR refresh_hash=?) AND revoked_at=''").run(nowIso(), hash, hash);
}

// ── Conexiones de la persona (Configuración) ────────────────────────────

export function createPersonalToken(userId, { name, canWrite }) {
  const total = Number(getDb().prepare("SELECT COUNT(*) AS total FROM mcp_connections WHERE user_id=? AND kind='personal' AND revoked_at=''").get(userId).total);
  if (total >= MAX_PERSONAL_PER_USER) throw Object.assign(new Error(`Ya tenés ${MAX_PERSONAL_PER_USER} códigos. Desconectá alguno que no uses.`), { status: 400 });
  const token = newSecret('tap');
  getDb().prepare("INSERT INTO mcp_connections (user_id, kind, name, can_write, access_hash, created_at) VALUES (?, 'personal', ?, ?, ?, ?)")
    .run(userId, cleanName(name) || 'Código personal', canWrite ? 1 : 0, sha256(token), nowIso());
  return token;
}

export function listConnections(userId) {
  return getDb().prepare("SELECT * FROM mcp_connections WHERE user_id=? AND revoked_at='' ORDER BY id DESC").all(userId)
    .filter(row => row.kind === 'personal' || (row.refresh_hash && !expired(row.refresh_expires_at)))
    .map(row => ({ id: row.id, kind: row.kind, name: row.name, canWrite: Boolean(row.can_write), createdAt: row.created_at || '', lastUsedAt: row.last_used_at || '' }));
}

export function revokeConnection(userId, id) {
  return getDb().prepare("UPDATE mcp_connections SET revoked_at=? WHERE id=? AND user_id=? AND revoked_at=''").run(nowIso(), id, userId).changes > 0;
}

// ── Cada llamada del asistente ──────────────────────────────────────────

/**
 * La cuenta detrás de un token, o null si no vale (inexistente, vencido,
 * desconectado o de una cuenta desactivada). `user` y `sites` tienen el mismo
 * formato que la sesión de la app.
 */
export function resolveToken(token) {
  if (!token) return null;
  const row = getDb().prepare("SELECT * FROM mcp_connections WHERE access_hash=? AND revoked_at=''").get(sha256(token));
  if (!row || expired(row.access_expires_at)) return null;
  const user = getDb().prepare('SELECT id, email, nombre, rol_global FROM users WHERE id=? AND activo=1').get(row.user_id);
  if (!user) return null;
  if (Date.now() - (new Date(row.last_used_at || 0).getTime() || 0) > LAST_USED_WRITE_MS) {
    getDb().prepare('UPDATE mcp_connections SET last_used_at=? WHERE id=?').run(nowIso(), row.id);
  }
  return {
    user: { id: user.id, email: user.email, nombre: user.nombre, rolGlobal: user.rol_global },
    sites: getUserSites(user.id),
    canWrite: Boolean(row.can_write),
    name: row.name || 'asistente de IA'
  };
}

// El nombre lo manda la app que se conecta: sin caracteres de control y corto.
function cleanName(value) {
  return String(value || '').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60);
}
