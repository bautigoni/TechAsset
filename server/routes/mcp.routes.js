import { Router, urlencoded } from 'express';
import crypto from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { config } from '../config.js';
import { getUserSession } from '../services/siteContext.service.js';
import { buildMcpServer } from '../services/mcp/tools.js';
import { consentPage, messagePage } from '../services/mcp/pages.js';
import {
  OAuthError, createPersonalToken, exchangeCode, getClient, isRegisteredRedirect, issueCode, listConnections, refreshTokens,
  registerClient, resolveToken, revokeConnection, revokeToken
} from '../services/mcp/auth.service.js';

// Conector MCP de Tareas TIC. Dos routers:
// - mcpRouter: /mcp (lo que usan los asistentes), /oauth/* y /.well-known/* (cómo
//   se conectan). Va antes de authMiddleware: se identifica con un token propio.
// - mcpConnectionsRouter: /api/mcp/* con sesión de la app, para que cada persona
//   vea y corte sus conexiones desde Configuración.
export const mcpRouter = Router();
export const mcpConnectionsRouter = Router();

const form = urlencoded({ extended: false, limit: '20kb' });

// La dirección pública de la app. El Host solo se usa si es uno de los propios
// (o local, en desarrollo): si no, cualquiera podría hacernos anunciar otra.
const ownOrigins = new Set([config.appBaseUrl, config.techassetPublicUrl].map(value => { try { return new URL(value).origin; } catch { return ''; } }).filter(Boolean));
function publicOrigin(req) {
  const origin = `${req.protocol}://${req.get('host')}`;
  if (ownOrigins.has(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return new URL(config.appBaseUrl).origin;
}
export const mcpUrl = req => `${publicOrigin(req)}/mcp`;

// ── Descubrimiento ──────────────────────────────────────────────────────

mcpRouter.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (req, res) => {
  res.json({ resource: mcpUrl(req), authorization_servers: [publicOrigin(req)], bearer_methods_supported: ['header'], scopes_supported: ['tareas'], resource_name: 'TechAsset · Tareas TIC' });
});

mcpRouter.get(['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp'], (req, res) => {
  const origin = publicOrigin(req);
  res.json({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    authorization_response_iss_parameter_supported: true,
    scopes_supported: ['tareas']
  });
});

// ── Alta de la app que se conecta ───────────────────────────────────────

// El registro es abierto por protocolo: un tope por IP alcanza para que no abusen.
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
const REGISTER_MAX = 30;
const registrations = new Map();
function tooManyRegistrations(ip) {
  const now = Date.now();
  for (const [key, value] of registrations) if (now - value.since > REGISTER_WINDOW_MS) registrations.delete(key);
  const entry = registrations.get(ip) || { count: 0, since: now };
  entry.count += 1;
  registrations.set(ip, entry);
  return entry.count > REGISTER_MAX;
}

mcpRouter.post('/oauth/register', oauthJson((req, res) => {
  if (tooManyRegistrations(String(req.ip || ''))) throw new OAuthError('temporarily_unavailable', 'Demasiados intentos. Probá en una hora.', 429);
  const client = registerClient(req.body);
  res.status(201).json({
    client_id: client.id,
    client_name: client.name,
    redirect_uris: client.redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: 'tareas'
  });
}));

// ── Permiso de la persona ───────────────────────────────────────────────

mcpRouter.get('/oauth/authorize', (req, res) => {
  const request = readAuthorization(req.query, res);
  if (!request) return;
  const session = getUserSession(req);
  // Sin sesión: se entra como siempre y el login vuelve acá.
  if (!session) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  sendPage(res, consentPage({ client: request.client, params: request.params, redirectHost: redirectHost(request.params.redirect_uri), user: session.user, sites: session.sites, csrf: csrfFor(session.token) }));
});

mcpRouter.post('/oauth/authorize', form, (req, res) => {
  const request = readAuthorization(req.body, res);
  if (!request) return;
  const session = getUserSession(req);
  if (!session) return sendPage(res, messagePage('Tu sesión venció', 'Volvé al asistente y conectalo de nuevo.'), 401);
  // El permiso solo vale si salió de nuestra pantalla, con la sesión de la persona.
  if (!sameOrigin(req) || !safeEqual(req.body?.csrf, csrfFor(session.token))) {
    return sendPage(res, messagePage('No pudimos confirmar el permiso', 'Volvé al asistente y conectalo de nuevo.'), 403);
  }
  const { client, params } = request;
  if (req.body?.decision !== 'allow') return redirectBack(req, res, params, { error: 'access_denied', error_description: 'La persona no dio permiso.' });
  const code = issueCode({ clientId: client.id, userId: session.user.id, redirectUri: params.redirect_uri, codeChallenge: params.code_challenge, canWrite: req.body?.escribir === '1' });
  redirectBack(req, res, params, { code });
});

// Valida el pedido. Si la app o el destino no son válidos se muestra el error acá
// (nunca se redirige a un destino sin verificar); el resto vuelve a la app.
function readAuthorization(source, res) {
  const params = {};
  for (const key of ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource']) {
    params[key] = typeof source?.[key] === 'string' ? source[key] : '';
  }
  const client = getClient(params.client_id);
  if (!client || !isRegisteredRedirect(client, params.redirect_uri)) {
    sendPage(res, messagePage('No reconocemos a este asistente', 'Volvé al asistente, quitá la conexión con TechAsset y agregala de nuevo.'), 400);
    return null;
  }
  if (params.response_type !== 'code') {
    redirectBack(res.req, res, params, { error: 'unsupported_response_type' });
    return null;
  }
  if (params.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(params.code_challenge)) {
    redirectBack(res.req, res, params, { error: 'invalid_request', error_description: 'Falta PKCE (S256).' });
    return null;
  }
  return { client, params };
}

function redirectBack(req, res, params, values) {
  const url = new URL(params.redirect_uri);
  for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
  if (params.state) url.searchParams.set('state', params.state);
  url.searchParams.set('iss', publicOrigin(req));
  res.set('Cache-Control', 'no-store');
  res.redirect(303, url.href);
}

function redirectHost(value) {
  const url = new URL(value);
  return url.host || url.protocol.replace(':', '');
}

const csrfFor = sessionToken => crypto.createHmac('sha256', sessionToken).update('mcp-consent').digest('hex');
function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
function sameOrigin(req) {
  const origin = req.get('origin');
  if (!origin) return true;
  try { return new URL(origin).host === req.get('host'); } catch { return false; }
}

function sendPage(res, html, status = 200) {
  res.status(status).set({
    'Cache-Control': 'no-store',
    // Nadie puede mostrar esta pantalla adentro de otra para robar el click.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY',
    // Con 'no-referrer' el navegador manda "Origin: null" y el permiso se rechazaría.
    'Referrer-Policy': 'same-origin'
  }).type('html').send(html);
}

// ── Tokens ──────────────────────────────────────────────────────────────

mcpRouter.post('/oauth/token', form, oauthJson((req, res) => {
  const body = req.body || {};
  if (body.grant_type === 'authorization_code') {
    return res.json(exchangeCode({ code: body.code, clientId: body.client_id, redirectUri: body.redirect_uri, codeVerifier: body.code_verifier }));
  }
  if (body.grant_type === 'refresh_token') return res.json(refreshTokens({ refreshToken: body.refresh_token, clientId: body.client_id }));
  throw new OAuthError('unsupported_grant_type', 'Tipo de pedido no soportado.');
}));

mcpRouter.post('/oauth/revoke', form, oauthJson((req, res) => {
  revokeToken(req.body?.token);
  res.json({});
}));

function oauthJson(fn) {
  return (req, res) => {
    res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
    try {
      fn(req, res);
    } catch (error) {
      if (!(error instanceof OAuthError)) throw error;
      res.status(error.status).json({ error: error.code, error_description: error.message });
    }
  };
}

// ── El conector ─────────────────────────────────────────────────────────

mcpRouter.all('/mcp', (req, res, next) => {
  // Express 4 no atrapa errores de un handler async: sin esto tirarían el proceso.
  handleMcp(req, res).catch(next);
});

async function handleMcp(req, res) {
  const token = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''))?.[1];
  const account = resolveToken(token);
  res.set('Cache-Control', 'no-store');
  if (!account) {
    // Con esto el asistente sabe adónde mandar a la persona para que se conecte.
    res.set('WWW-Authenticate', `Bearer ${token ? 'error="invalid_token", ' : ''}resource_metadata="${publicOrigin(req)}/.well-known/oauth-protected-resource/mcp"`);
    return res.status(401).json({ error: token ? 'invalid_token' : 'unauthorized', error_description: 'Conectá tu cuenta de TechAsset. Esta dirección se pega en un asistente de IA (Claude, ChatGPT...) como conector.' });
  }
  // Sin sesiones ni avisos del servidor: cada pedido se resuelve solo.
  if (req.method !== 'POST') return res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Método no permitido.' }, id: null });
  const server = buildMcpServer(account);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { void transport.close(); void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}

// ── Configuración → Conectar un asistente de IA ─────────────────────────

mcpConnectionsRouter.get('/mcp/connections', (req, res) => {
  res.json({ ok: true, url: mcpUrl(req), items: listConnections(req.user.id) });
});

mcpConnectionsRouter.post('/mcp/connections', (req, res) => {
  try {
    const token = createPersonalToken(req.user.id, { name: req.body?.name, canWrite: req.body?.canWrite !== false });
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, token, items: listConnections(req.user.id) });
  } catch (error) {
    if (error?.status !== 400) throw error;
    res.status(400).json({ ok: false, error: error.message });
  }
});

mcpConnectionsRouter.delete('/mcp/connections/:id(\\d+)', (req, res) => {
  if (!revokeConnection(req.user.id, Number(req.params.id))) return res.status(404).json({ ok: false, error: 'Esa conexión ya no existe.' });
  res.json({ ok: true, items: listConnections(req.user.id) });
});
