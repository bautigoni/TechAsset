// Conector MCP de Tareas TIC, contra la app real sobre una base SQLite temporal y
// con el cliente MCP oficial (el mismo protocolo que usan Claude o ChatGPT).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'techasset-mcp-'));
process.env.DATABASE_URL = '';
process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_DB_PATH = path.join(tmpDir, 'test.db');
process.env.PRIVATE_DATA_DIR = path.join(tmpDir, 'private');
process.env.ANTHROPIC_API_KEY = '';
process.env.MODO_PRUEBA = 'true';

const { app } = await import('../app.js');
const { getDb, nowIso } = await import('../db.js');
const { config } = await import('../config.js');
const { createSession } = await import('../services/siteContext.service.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');

let server;
let origin;
const users = {};
const opened = [];

function makeUser(email, nombre, role, site = 'NFPT') {
  const db = getDb();
  const ts = nowIso();
  db.prepare('INSERT INTO users (email, nombre, rol_global, activo, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)').run(email, nombre, 'Consulta', ts, ts);
  const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  db.prepare("INSERT INTO user_sites (user_id, site_code, site_role, turno, is_default, activo, created_at, updated_at) VALUES (?, ?, ?, 'Mañana', 1, 1, ?, ?)").run(user.id, site, role, ts, ts);
  return { id: user.id, email, nombre, site, cookie: `${config.sessionCookieName}=${createSession(user.id).token}` };
}

const api = (user, method, url, body) => fetch(`${origin}/api${url}`, {
  method,
  headers: { Cookie: user.cookie, 'X-Site-Code': user.site, 'Content-Type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined
});

async function personalToken(user, canWrite = true) {
  const response = await api(user, 'POST', '/mcp/connections', { name: 'Prueba', canWrite });
  assert.equal(response.status, 200);
  return (await response.json()).token;
}

async function connect(token) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  opened.push(client);
  return client;
}

async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content[0].text;
  return result.isError ? { error: text } : JSON.parse(text);
}

before(async () => {
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  users.ana = makeUser('ana@colegio.test', 'Ana Gómez', 'Asistente TIC mañana');
  users.beto = makeUser('beto@colegio.test', 'Beto Ruiz', 'Asistente TIC tarde');
  users.caro = makeUser('caro@colegio.test', 'Caro Paz', 'Consulta');
  users.otra = makeUser('otra@colegio.test', 'Otra Sede', 'Asistente TIC mañana', 'NFND');
});

after(async () => {
  for (const client of opened) await client.close().catch(() => undefined);
  server?.close();
  server?.closeAllConnections?.();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows puede tener la base abierta */ }
});

test('sin token responde 401 y dice dónde conectarse', async () => {
  const response = await fetch(`${origin}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 401);
  const url = /resource_metadata="([^"]+)"/.exec(response.headers.get('www-authenticate'))[1];
  const resource = await (await fetch(url)).json();
  assert.equal(resource.resource, `${origin}/mcp`);
  const meta = await (await fetch(`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json();
  assert.equal(meta.issuer, origin);
  assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
  // Un token inventado o la cookie de la app no alcanzan.
  for (const headers of [{ Authorization: 'Bearer tap_inventado' }, { Cookie: users.ana.cookie }]) {
    assert.equal((await fetch(`${origin}/mcp`, { method: 'POST', headers })).status, 401);
  }
  // El token del asistente tampoco abre el resto de la API.
  const token = await personalToken(users.ana);
  assert.equal((await fetch(`${origin}/api/devices`, { headers: { Authorization: `Bearer ${token}` } })).status, 401);
});

test('crear, editar, mover, comentar y subtareas: queda igual que en la app', async () => {
  const client = await connect(await personalToken(users.ana));
  const names = (await client.listTools()).tools.map(tool => tool.name).sort();
  assert.deepEqual(names, ['agregar_subtarea', 'comentar_tarea', 'contexto_tareas', 'crear_tarea', 'editar_subtarea', 'editar_tarea', 'listar_tareas', 'ver_tarea']);

  const context = await call(client, 'contexto_tareas');
  assert.deepEqual(context.columnas.map(column => column.nombre), ['Pendiente', 'En proceso', 'Hecha']);
  assert.ok(context.personas.includes('Beto Ruiz'));

  const created = await call(client, 'crear_tarea', { titulo: 'Revisar proyector', responsables: ['beto'], prioridad: 'Urgente', vencimiento: '2026-12-20', subtareas: ['Probar HDMI', 'Cambiar cable'] });
  assert.equal(created.columna, 'Pendiente');
  assert.deepEqual(created.responsables, ['Beto Ruiz']);
  assert.equal(created.subtareas.length, 2);
  // El reintento de la misma alta no la duplica ni repite las subtareas.
  const again = await call(client, 'crear_tarea', { titulo: 'Revisar proyector', responsables: ['beto'], prioridad: 'Urgente', vencimiento: '2026-12-20', subtareas: ['Probar HDMI', 'Cambiar cable'] });
  assert.equal(again.id, created.id);
  assert.equal(again.subtareas.length, 2);

  // Editar una cosa no toca las demás.
  const edited = await call(client, 'editar_tarea', { id: created.id, descripcion: 'Aula 12' });
  assert.equal(edited.descripcion, 'Aula 12');
  assert.equal(edited.titulo, 'Revisar proyector');
  assert.equal(edited.prioridad, 'Urgente');
  assert.equal(edited.vencimiento, '2026-12-20');
  assert.deepEqual(edited.responsables, ['Beto Ruiz']);

  await call(client, 'comentar_tarea', { id: created.id, comentario: 'Lo veo mañana' });
  await call(client, 'editar_subtarea', { id: created.id, subtarea: created.subtareas[0].id, hecha: true });
  await call(client, 'agregar_subtarea', { id: created.id, texto: 'Avisar' });
  const moved = await call(client, 'editar_tarea', { id: created.id, columna: 'hecha' });
  assert.equal(moved.terminada, true);
  assert.deepEqual(moved.subtareas.map(item => item.hecha), [true, false, false]);
  assert.equal(moved.comentarios[0].autor, 'Ana Gómez (vía Prueba)');
  assert.deepEqual({ de: moved.historial[0].de, a: moved.historial[0].a, quien: moved.historial[0].quien }, { de: 'Pendiente', a: 'Hecha', quien: 'Ana Gómez (vía Prueba)' });

  // Se ve en la app, con la persona como autora y el responsable avisado.
  const inApp = (await (await api(users.beto, 'GET', '/tasks')).json()).items.find(task => task.id === created.id);
  assert.equal(inApp.estado, 'Hecha');
  assert.equal(inApp.creadoPor, 'Ana Gómez');
  assert.deepEqual(inApp.assigneeEmails, ['beto@colegio.test']);
  assert.ok(getDb().prepare("SELECT 1 FROM notifications WHERE user_email='beto@colegio.test' AND kind='task.assigned'").get());

  // Lista: las terminadas no salen salvo que se pidan.
  assert.equal((await call(client, 'listar_tareas', { texto: 'proyector' })).total, 0);
  assert.equal((await call(client, 'listar_tareas', { texto: 'PROYECTÓR', incluir_terminadas: true })).total, 1);
  assert.equal((await call(client, 'listar_tareas', { columna: 'Hecha' })).total, 1);
});

test('lo que no se entiende se rechaza con una explicación, sin guardar nada', async () => {
  const client = await connect(await personalToken(users.ana));
  const before = getDb().prepare('SELECT COUNT(*) AS total FROM tasks').get().total;
  assert.match((await call(client, 'crear_tarea', { titulo: 'X', columna: 'Inventada' })).error, /Las columnas son: Pendiente/);
  assert.match((await call(client, 'crear_tarea', { titulo: 'X', responsables: ['Nadie'] })).error, /No hay nadie que se llame "Nadie"/);
  assert.ok((await call(client, 'crear_tarea', { titulo: 'X', vencimiento: '2026-02-31' })).error);
  assert.match((await call(client, 'ver_tarea', { id: 'TK1' })).error, /no encontrada/i);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS total FROM tasks').get().total, before);
  // Varias seguidas no chocan entre sí.
  const ids = await Promise.all([1, 2, 3, 4].map(async n => (await call(client, 'crear_tarea', { titulo: `Tanda ${n}` })).id));
  assert.equal(new Set(ids).size, 4);
});

test('cada uno ve lo suyo: privadas, sedes, roles y solo lectura', async () => {
  const ana = await connect(await personalToken(users.ana));
  const beto = await connect(await personalToken(users.beto));
  const secret = await call(ana, 'crear_tarea', { titulo: 'Privada de Ana', privada: true });
  const team = await call(ana, 'crear_tarea', { titulo: 'De todos' });
  assert.equal((await call(ana, 'listar_tareas', { texto: 'privada de ana' })).total, 1);
  assert.equal((await call(beto, 'listar_tareas', { texto: 'privada de ana' })).total, 0);
  for (const [name, args] of [['ver_tarea', {}], ['editar_tarea', { titulo: 'x' }], ['comentar_tarea', { comentario: 'x' }], ['agregar_subtarea', { texto: 'x' }]]) {
    assert.match((await call(beto, name, { id: secret.id, ...args })).error, /no encontrada/i, name);
  }

  const otra = await connect(await personalToken(users.otra));
  assert.match((await call(otra, 'listar_tareas', { sede: 'NFPT' })).error, /Sedes disponibles: NFND/);
  assert.match((await call(otra, 'ver_tarea', { id: team.id })).error, /no encontrada/i);

  const read = ['contexto_tareas', 'listar_tareas', 'ver_tarea'];
  const caro = await connect(await personalToken(users.caro));
  assert.deepEqual((await caro.listTools()).tools.map(tool => tool.name).sort(), read);
  assert.equal((await call(caro, 'ver_tarea', { id: team.id })).titulo, 'De todos');
  assert.ok((await call(caro, 'editar_tarea', { id: team.id, titulo: 'x' })).error);
  const readOnly = await connect(await personalToken(users.ana, false));
  assert.deepEqual((await readOnly.listTools()).tools.map(tool => tool.name).sort(), read);
});

test('desconectar o desactivar la cuenta corta el acceso en el momento', async () => {
  const status = token => fetch(`${origin}/mcp`, { method: 'GET', headers: { Authorization: `Bearer ${token}` } }).then(response => response.status);
  const token = await personalToken(users.caro);
  assert.equal(await status(token), 405);
  const { items } = await (await api(users.caro, 'GET', '/mcp/connections')).json();
  assert.ok(!JSON.stringify(items).includes(token));
  assert.ok(!getDb().prepare('SELECT * FROM mcp_connections').all().some(row => JSON.stringify(row).includes(token)), 'el token no se guarda');
  assert.equal((await api(users.ana, 'DELETE', `/mcp/connections/${items[0].id}`)).status, 404, 'nadie corta la conexión de otro');
  assert.equal(await status(token), 405);
  assert.equal((await api(users.caro, 'DELETE', `/mcp/connections/${items[0].id}`)).status, 200);
  assert.equal(await status(token), 401);

  const second = await personalToken(users.caro);
  getDb().prepare('UPDATE users SET activo=0 WHERE id=?').run(users.caro.id);
  assert.equal(await status(second), 401);
  getDb().prepare('UPDATE users SET activo=1 WHERE id=?').run(users.caro.id);
});

test('OAuth: alta de la app, permiso, token, renovación y corte', async () => {
  const redirect = 'https://claude.ai/api/mcp/auth_callback';
  const post = (url, body, headers = {}) => fetch(origin + url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body) });
  const register = body => fetch(`${origin}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  for (const bad of ['javascript:alert(1)', 'http://malo.test/x', 'data:text/html,x']) assert.equal((await register({ redirect_uris: [bad] })).status, 400, bad);
  const client = await (await register({ client_name: 'Claude <b>', redirect_uris: [redirect] })).json();

  const verifier = crypto.randomBytes(32).toString('base64url');
  const params = { response_type: 'code', client_id: client.client_id, redirect_uri: redirect, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 'abc' };
  const authorize = (extra = {}, headers = {}) => fetch(`${origin}/oauth/authorize?${new URLSearchParams({ ...params, ...extra })}`, { redirect: 'manual', headers });

  // Un destino sin registrar nunca recibe nada.
  const stolen = await authorize({ redirect_uri: 'https://malo.test/cb' });
  assert.equal(stolen.status, 400);
  assert.equal(stolen.headers.get('location'), null);
  // Sin sesión: al login, y de vuelta.
  const anonymous = await authorize();
  assert.equal(anonymous.status, 302);
  assert.match(decodeURIComponent(anonymous.headers.get('location')), /^\/login\?next=\/oauth\/authorize\?/);

  const page = await authorize({}, { Cookie: users.ana.cookie });
  const html = await page.text();
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('referrer-policy'), 'same-origin', 'si no, el formulario llega con Origin: null');
  assert.ok(html.includes('Claude &lt;b&gt;') && !html.includes('Claude <b>'));
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)[1];

  // Sin la marca de nuestra pantalla (o desde otro sitio) no vale.
  assert.equal((await post('/oauth/authorize', { ...params, decision: 'allow', csrf: 'x' }, { Cookie: users.ana.cookie })).status, 403);
  assert.equal((await post('/oauth/authorize', { ...params, decision: 'allow', csrf }, { Cookie: users.ana.cookie, Origin: 'https://malo.test' })).status, 403);
  const denied = await post('/oauth/authorize', { ...params, decision: 'deny', csrf }, { Cookie: users.ana.cookie });
  assert.equal(new URL(denied.headers.get('location')).searchParams.get('error'), 'access_denied');

  const approve = async () => {
    const response = await post('/oauth/authorize', { ...params, decision: 'allow', escribir: '1', csrf }, { Cookie: users.ana.cookie, Origin: origin });
    const url = new URL(response.headers.get('location'));
    assert.equal(url.origin + url.pathname, redirect);
    assert.equal(url.searchParams.get('state'), 'abc');
    assert.equal(url.searchParams.get('iss'), origin);
    return url.searchParams.get('code');
  };
  const exchange = (code, extra = {}) => post('/oauth/token', { grant_type: 'authorization_code', code, client_id: client.client_id, redirect_uri: redirect, code_verifier: verifier, ...extra });

  assert.equal((await exchange(await approve(), { code_verifier: 'otro' })).status, 400, 'PKCE');
  const code = await approve();
  const tokens = await (await exchange(code)).json();
  assert.equal((await exchange(code)).status, 400, 'el código es de un solo uso');

  const assistant = await connect(tokens.access_token);
  assert.equal((await call(assistant, 'contexto_tareas')).cuenta, 'Ana Gómez');
  const connections = (await (await api(users.ana, 'GET', '/mcp/connections')).json()).items.filter(item => item.kind === 'oauth');
  assert.equal(connections.length, 1);

  const refresh = token => post('/oauth/token', { grant_type: 'refresh_token', refresh_token: token, client_id: client.client_id });
  const renewed = await (await refresh(tokens.refresh_token)).json();
  assert.notEqual(renewed.access_token, tokens.access_token);
  assert.equal((await refresh(tokens.refresh_token)).status, 400, 'la renovación vieja no sirve más');
  const alive = token => fetch(`${origin}/mcp`, { headers: { Authorization: `Bearer ${token}` } }).then(response => response.status === 405);
  assert.equal(await alive(tokens.access_token), false);
  assert.equal(await alive(renewed.access_token), true);
  // Vencido.
  getDb().prepare("UPDATE mcp_connections SET access_expires_at='2020-01-01T00:00:00.000Z' WHERE id=?").run(connections[0].id);
  assert.equal(await alive(renewed.access_token), false);
  const last = await (await refresh(renewed.refresh_token)).json();
  assert.equal(await alive(last.access_token), true);
  // Desconectar desde Configuración corta también la renovación.
  await api(users.ana, 'DELETE', `/mcp/connections/${connections[0].id}`);
  assert.equal(await alive(last.access_token), false);
  assert.equal((await refresh(last.refresh_token)).status, 400);
});
