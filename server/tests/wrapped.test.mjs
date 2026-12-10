// Wrapped de préstamos: los premios salen de datos conocidos, por sede y período.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'techasset-wrapped-'));
process.env.DATABASE_URL = '';
process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_DB_PATH = path.join(tmpDir, 'test.db');
process.env.PRIVATE_DATA_DIR = path.join(tmpDir, 'private');
process.env.ANTHROPIC_API_KEY = '';
process.env.MODO_PRUEBA = 'true';

const { app } = await import('../app.js');
const { addLoanEvent, getDb, nowIso } = await import('../db.js');
const { config } = await import('../config.js');
const { answerDoubt, peopleDoubts } = await import('../services/wrappedPeople.service.js');
const { createSession } = await import('../services/siteContext.service.js');
const { buildPersonWrapped, buildSiteWrapped, listWrappedPeople, wrappedRange } = await import('../services/wrapped.service.js');

const NOW = Date.parse('2026-12-09T15:00:00Z');
const lend = (timestamp, etiqueta, persona, extra = {}) => addLoanEvent({ siteCode: 'NFPT', tipo: 'prestamo', etiqueta, alias: `Touch ${etiqueta.slice(-1)}`, filtro: 'Touch', persona, rol: 'Docente', operador: 'Bauti', timestamp, ...extra });
const giveBack = (timestamp, etiqueta, extra = {}) => addLoanEvent({ siteCode: 'NFPT', tipo: 'devolucion', etiqueta, operador: 'Equi', timestamp, ...extra });

const users = {};
let server;
function makeUser(email, nombre, role) {
  const db = getDb();
  const ts = nowIso();
  db.prepare("INSERT INTO users (email, nombre, rol_global, activo, created_at, updated_at) VALUES (?, ?, 'Consulta', 1, ?, ?)").run(email, nombre, ts, ts);
  const id = db.prepare('SELECT id FROM users WHERE email=?').get(email).id;
  db.prepare("INSERT INTO user_sites (user_id, site_code, site_role, is_default, activo, created_at, updated_at) VALUES (?, 'NFPT', ?, 1, 1, ?, ?)").run(id, role, ts, ts);
  return { id, key: `u:${id}`, cookie: `${config.sessionCookieName}=${createSession(id).token}` };
}
const get = async (user, url) => {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, { headers: { Cookie: user.cookie, 'X-Site-Code': 'NFPT' } });
  return { status: response.status, ...(await response.json()) };
};

after(() => { server?.close(); server?.closeAllConnections?.(); });

before(async () => {
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  users.bauti = makeUser('bauti@colegio.test', 'Bautista Igoni', 'Asistente TIC mañana');
  users.ana = makeUser('ana@colegio.test', 'Ana María Pérez', 'Docente sin analítica');
  // Año pasado: el mismo tramo (hasta el 9/12) cuenta para comparar; el 20/12 no.
  lend('2025-06-02T13:00:00Z', 'D0001', 'Ana Pérez');
  giveBack('2025-06-02T14:00:00Z', 'D0001');
  lend('2025-12-20T13:00:00Z', 'D0001', 'Ana Pérez');
  giveBack('2025-12-20T14:00:00Z', 'D0001');
  // Este año. 13:30Z = 10:30 en Argentina.
  lend('2026-05-04T13:30:00Z', 'D0001', 'Ana Pérez');
  giveBack('2026-05-04T15:00:00Z', 'D0001', { comentarios: 'Volvió con la pantalla rota', accessories: ['Mouse'], expectedAccessories: ['Mouse', 'Cargador'] });
  lend('2026-05-04T13:40:00Z', 'D0002', 'ANA PEREZ ');
  // De noche en Argentina es el mismo día, aunque en UTC ya sea el siguiente.
  giveBack('2026-05-05T01:00:00Z', 'D0002', { accessories: [], expectedAccessories: ['Cargador'] });
  lend('2026-05-05T13:45:00Z', 'D0001', 'Beto Ruiz', { filtro: 'PLANI' });
  giveBack('2026-05-08T13:45:00Z', 'D0001');
  lend('2026-12-01T18:00:00Z', 'D0003', 'Sin nombre');
  // Otra sede: no se mezcla nunca.
  for (let i = 0; i < 9; i += 1) lend(`2026-05-04T1${i}:00:00Z`, 'X0001', 'Persona de la otra', { siteCode: 'NFND' });
});

test('el año: totales, premios y problemas', () => {
  const data = buildSiteWrapped('NFPT', 'anio', NOW);
  assert.equal(data.label, '2026');
  assert.equal(data.total, 4);
  assert.deepEqual(data.previous, { total: 1, label: '2025' });
  assert.equal(data.devices, 3);
  // La misma persona escrita distinto es una sola; "Sin nombre" no es nadie.
  assert.deepEqual(data.topPeople.map(person => [person.name, person.value]), [['Ana María Pérez', 2], ['Beto Ruiz', 1]]);
  assert.equal(data.people, 2);
  assert.deepEqual([data.topDevices[0].tag, data.topDevices[0].value, data.topDevices[0].people], ['D0001', 2, 2]);
  assert.deepEqual(data.types, [{ label: 'Touch', value: 3 }, { label: 'Plani', value: 1 }]);
  // Hora argentina, no la del servidor.
  assert.equal(data.hours.find(item => item.hour === 10).value, 3);
  assert.deepEqual(data.recordDay, { date: '2026-05-04', value: 2 });
  assert.equal(data.longest.days, 3);
  assert.equal(data.longest.person, 'Beto Ruiz');
  assert.equal(data.problems.overnight, 1);
  assert.equal(data.problems.faulty, 1);
  assert.equal(data.problems.missingParts, 1, 'sin marcar nada al devolver no se acusa a nadie');
  assert.equal(data.problems.stillOut, 0, 'solo cuenta si el equipo sigue prestado');
});

test('el mes y los 3 meses recortan; sin préstamos no explota', () => {
  const month = buildSiteWrapped('NFPT', 'mes', NOW);
  assert.equal(month.label, 'Diciembre');
  assert.equal(month.total, 1);
  assert.deepEqual(month.topPeople, []);
  assert.equal(buildSiteWrapped('NFPT', 'trimestre', NOW).total, 1);
  const empty = buildSiteWrapped('VACIA', 'anio', NOW);
  assert.equal(empty.total, 0);
  assert.equal(empty.recordDay, null);
  assert.equal(empty.longest, null);
});

test('en verano el año es el que terminó', () => {
  const range = wrappedRange('anio', Date.parse('2027-01-15T12:00:00Z'));
  assert.equal(range.label, '2026');
  assert.equal(new Date(range.from).toISOString(), '2026-01-01T03:00:00.000Z');
  assert.equal(new Date(range.to).toISOString(), '2027-01-01T03:00:00.000Z');
});

test('cada persona: lo que pidió, lo que atendió y sus tareas', () => {
  // "Bauti" en los préstamos viejos es la cuenta "Bautista Igoni".
  const db = getDb();
  const ts = '2026-06-01T12:00:00.000Z';
  for (const [id, visibility] of [['TKw1', 'team'], ['TKw2', 'private']]) {
    db.prepare("INSERT INTO tasks (id, titulo, site_code, visibility, responsables_json, estado) VALUES (?, 'x', 'NFPT', ?, '[\"Bautista Igoni\"]', 'Hecha')").run(id, visibility);
    db.prepare("INSERT INTO task_history (task_id, site_code, timestamp, accion, estado_anterior, estado_nuevo, operador) VALUES (?, 'NFPT', ?, 'x', 'Pendiente', 'Hecha', 'Otro')").run(id, ts);
  }
  const bauti = buildPersonWrapped('NFPT', users.bauti.key, 'anio', NOW);
  assert.equal(bauti.name, 'Bautista Igoni');
  assert.equal(bauti.attended.total, 4);
  assert.equal(bauti.attended.position, 1);
  assert.equal(bauti.borrowed.total, 0);
  assert.equal(bauti.attends, true);
  assert.equal(bauti.tasksDone, 1, 'las privadas no se cuentan');
  // "Ana Pérez" y "ANA PEREZ" son la cuenta "Ana María Pérez".
  assert.deepEqual(bauti.attended.customers.map(item => [item.label, item.value]), [['Ana María Pérez', 2], ['Beto Ruiz', 1]]);

  const ana = buildPersonWrapped('NFPT', users.ana.key, 'anio', NOW);
  assert.deepEqual([ana.borrowed.total, ana.borrowed.position, ana.borrowed.of], [2, 1, 2]);
  assert.equal(ana.borrowed.previous.total, 1);
  assert.equal(ana.attended.total, 0);

  // Alguien sin cuenta también tiene el suyo.
  const beto = listWrappedPeople('NFPT', 'anio', NOW).find(person => person.name === 'Beto Ruiz');
  assert.equal(beto.key, 'n:beto ruiz');
  assert.equal(buildPersonWrapped('NFPT', beto.key, 'anio', NOW).longest.days, 3);
  // La otra sede no aparece ni se puede pedir.
  assert.ok(!listWrappedPeople('NFPT', 'anio', NOW).some(person => /otra/i.test(person.name)));
  assert.equal(buildPersonWrapped('NFPT', 'n:de la otra persona', 'anio', NOW), null);
});

test('dos cuentas que se parecen: lo dudoso no es de nadie', () => {
  const twin = makeUser('bautidos@colegio.test', 'Bautista Gómez', 'Asistente TIC tarde');
  assert.equal(buildPersonWrapped('NFPT', twin.key, 'anio', NOW).attended.total, 0);
  assert.equal(buildPersonWrapped('NFPT', users.bauti.key, 'anio', NOW).attended.total, 0);
  getDb().prepare('DELETE FROM user_sites WHERE user_id=?').run(twin.id);
});

const MICA = 'NFND';
function lendTo(persona, times = 1) {
  for (let i = 0; i < times; i += 1) addLoanEvent({ siteCode: MICA, tipo: 'prestamo', etiqueta: 'D9100', alias: 'Touch 1', persona, operador: 'x', timestamp: new Date(Date.parse('2026-04-01T13:00:00Z') + i * 60000).toISOString() });
}
const named = () => Object.fromEntries(listWrappedPeople(MICA, 'anio', NOW).filter(person => /mica/i.test(person.name)).map(person => [person.name, person.value]));
const askedAbout = () => peopleDoubts(MICA).map(doubt => [doubt.a.name, doubt.b.name].sort().join(' / ')).filter(pair => /mica/i.test(pair)).sort();

test('una sola Micaela: "Micaela" y "Micaela física" son la misma', () => {
  lendTo('Micaela', 5);
  lendTo('micaela física', 2);
  lendTo('Profe Micaela', 1);
  assert.deepEqual(named(), { 'Micaela Física': 8 });
  assert.deepEqual(askedAbout(), []);
});

test('varias Micaelas: no se juntan solas, se pregunta, y lo dudoso no es de nadie', () => {
  lendTo('Micaela inglés', 3);
  lendTo('Micaela Gómez', 4);
  lendTo('Gomez, Micaela', 1);
  // "Micaela" a secas (6) puede ser de las tres: no aparece.
  assert.deepEqual(named(), { 'Micaela Física': 2, 'Micaela inglés': 3, 'Micaela Gómez': 5 });
  assert.equal(buildSiteWrapped(MICA, 'anio', NOW).topPeople.some(person => person.name === 'Micaela'), false);
  assert.equal(buildPersonWrapped(MICA, 'n:micaela', 'anio', NOW), null);
  assert.deepEqual(askedAbout(), ['Micaela / Micaela Física', 'Micaela / Micaela Gómez', 'Micaela / Micaela inglés', 'Micaela Física / Micaela Gómez', 'Micaela Gómez / Micaela inglés']);

  // "Micaela es la de física": se juntan esas dos y las otras quedan aparte.
  assert.ok(answerDoubt(MICA, 'micaela', 'micaela fisica', 'misma', 'x'));
  assert.deepEqual(named(), { 'Micaela Física': 8, 'Micaela inglés': 3, 'Micaela Gómez': 5 });
  assert.deepEqual(askedAbout(), ['Micaela Física / Micaela Gómez', 'Micaela Gómez / Micaela inglés']);
  answerDoubt(MICA, 'micaela fisica', 'gomez micaela', 'distintas', 'x');
  answerDoubt(MICA, 'ingles micaela', 'x', 'misma', 'x');
  answerDoubt(MICA, 'micaela ingles', 'gomez micaela', 'no_se', 'x');
  assert.deepEqual(askedAbout(), []);
  assert.deepEqual(named(), { 'Micaela Física': 8, 'Micaela inglés': 3, 'Micaela Gómez': 5 });

  // Deshacer vuelve a preguntar; si no se sabe, sigue sin ser de nadie.
  answerDoubt(MICA, 'micaela', 'micaela fisica', '', 'x');
  assert.ok(askedAbout().includes('Micaela / Micaela Física'));
  for (const other of ['micaela fisica', 'micaela ingles', 'gomez micaela']) answerDoubt(MICA, 'micaela', other, 'no_se', 'x');
  assert.equal(named().Micaela, undefined);
  // Y si es una cuarta, tiene lo suyo.
  for (const other of ['micaela fisica', 'micaela ingles', 'gomez micaela']) answerDoubt(MICA, 'micaela', other, 'distintas', 'x');
  assert.equal(named().Micaela, 6);
});

test('un error de tipeo se pregunta; dos personas en un renglón no son nadie', () => {
  for (const name of ['Lola Flores', 'Lola Florez', 'Lola y Pedro', 'Pedro Paz']) lendTo(name);
  const pairs = peopleDoubts(MICA).map(doubt => [doubt.a.name, doubt.b.name].sort().join(' / ')).filter(pair => /lola|pedro/i.test(pair));
  assert.deepEqual(pairs, ['Lola Flores / Lola Florez']);
});

test('Equi es Ezequiel Fernández Cruz: una sola persona aunque tenga dos cuentas, y Eze Mastro es otra', () => {
  const at = day => `2024-05-0${day}T13:00:00Z`;
  const now = Date.parse('2024-06-01T13:00:00Z');
  const full = makeUser('efc@colegio.test', 'Ezequiel Fernandez Cruz', 'Asistente TIC tarde');
  makeUser('mastro@colegio.test', 'Eze Mastro', 'Asistente TIC tarde');
  const check = () => {
    const data = buildSiteWrapped('NFPT', 'anio', now);
    assert.deepEqual(data.topPeople.map(person => [person.name, person.value]), [['Ezequiel Fernandez Cruz', 2]]);
    assert.deepEqual(data.operators.map(item => [item.label, item.value]), [['Ezequiel Fernandez Cruz', 4], ['Eze Mastro', 1]]);
    const person = buildPersonWrapped('NFPT', full.key, 'anio', now);
    assert.deepEqual([person.borrowed.total, person.attended.total, person.attended.position], [2, 4, 1]);
  };
  lend(at(6), 'D0007', 'Equi', { operador: 'equi' });
  giveBack(at(7), 'D0007', { operador: 'Equi' });
  lend(at(8), 'D0008', 'Fernández Cruz, Ezequiel', { operador: 'Ezequiel Fernández Cruz' });
  giveBack(at(9), 'D0008', { operador: 'Ezequiel Fernandez' });
  addLoanEvent({ siteCode: 'NFPT', tipo: 'devolucion', etiqueta: 'D0099', operador: 'Eze Mastro', timestamp: at(9) });
  check();
  // Con las dos cuentas, cualquiera de las dos es la misma persona.
  const nick = makeUser('equi@colegio.test', 'equi', 'Asistente TIC tarde');
  check();
  assert.deepEqual(buildPersonWrapped('NFPT', nick.key, 'anio', now), buildPersonWrapped('NFPT', full.key, 'anio', now));
  assert.equal(listWrappedPeople('NFPT', 'anio', now).filter(item => /equi|ezequiel/i.test(item.name)).length, 1);
});

test('el propio lo ve cualquiera; el del colegio y el de otros, quien ve Analítica', async () => {
  const roles = [{ name: 'Docente sin analítica', admin: false, view: ['loans'], edit: [] }];
  const ts = nowIso();
  getDb().prepare("DELETE FROM site_settings WHERE site_code='NFPT' AND key='roles.config'").run();
  getDb().prepare("INSERT INTO site_settings (site_code, key, value_json, updated_at) VALUES ('NFPT', 'roles.config', ?, ?)").run(JSON.stringify(roles), ts);
  assert.equal((await get(users.ana, '/wrapped')).wrapped.name, 'Ana María Pérez');
  assert.equal((await get(users.ana, '/wrapped')).wrapped.isYou, true);
  for (const url of ['/wrapped?quien=colegio', `/wrapped?quien=${users.bauti.key}`, '/wrapped/personas']) assert.equal((await get(users.ana, url)).status, 403, url);
  assert.equal((await get(users.bauti, '/wrapped?quien=colegio')).wrapped.kind, 'colegio');
  assert.equal((await get(users.bauti, `/wrapped?quien=${users.ana.key}`)).wrapped.isYou, false);
  assert.equal((await get(users.bauti, '/wrapped?quien=n:nadie')).status, 404);
  // Aclarar nombres: solo quien puede editar Analítica.
  assert.equal((await get(users.ana, '/wrapped/dudas')).status, 403);
  assert.equal((await get(users.bauti, '/wrapped/dudas')).status, 200);
  const post = await fetch(`http://127.0.0.1:${server.address().port}/api/wrapped/dudas`, { method: 'POST', headers: { Cookie: users.ana.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ a: 'ana perez', b: 'beto ruiz', respuesta: 'misma' }) });
  assert.equal(post.status, 403);
});
