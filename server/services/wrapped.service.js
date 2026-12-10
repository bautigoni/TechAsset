// Resumen y Wrapped: los números de un período, de un colegio entero
// (buildSiteWrapped) o de una persona (buildPersonWrapped).
//
// Una sola lectura de loan_events por pedido: se arman los préstamos (salida +
// vuelta) y de ahí sale todo. El texto divertido lo pone el front; acá van datos.
import { getDb, isDoneTaskStateName } from '../db.js';
import { cleanPerson, peopleResolver } from './wrappedPeople.service.js';

const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
// Argentina no cambia la hora: restar 3 h y leer en UTC da la hora local, sin
// depender de la zona del servidor (en Coolify corre en UTC).
const AR_OFFSET_MS = 3 * HOUR_MS;

export const WRAPPED_PERIODS = ['anio', 'trimestre', 'mes'];

const toAr = ms => new Date(ms - AR_OFFSET_MS);
const fromAr = (year, month, day) => Date.UTC(year, month, day) + AR_OFFSET_MS;
const dayKey = ms => toAr(ms).toISOString().slice(0, 10);
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** Desde/hasta del período y con qué compararlo (mismo tramo, el período anterior). */
export function wrappedRange(period, now = Date.now()) {
  const local = toAr(now);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  if (period === 'mes') {
    const from = fromAr(year, month, 1);
    const previousFrom = fromAr(year, month - 1, 1);
    return { from, to: now, previousFrom, previousTo: Math.min(previousFrom + (now - from), from), label: capitalize(MONTHS[month]), previousLabel: MONTHS[(month + 11) % 12] };
  }
  if (period === 'trimestre') {
    const from = now - 90 * DAY_MS;
    return { from, to: now, previousFrom: from - 90 * DAY_MS, previousTo: from, label: 'Últimos 3 meses', previousLabel: 'los 3 meses anteriores' };
  }
  // En enero y febrero no hay clases: el año que se recuerda es el que terminó.
  const schoolYear = month < 2 ? year - 1 : year;
  const from = fromAr(schoolYear, 0, 1);
  const to = schoolYear === year ? now : fromAr(year, 0, 1);
  const previousFrom = fromAr(schoolYear - 1, 0, 1);
  // Se compara contra el mismo tramo del año anterior, no contra el año entero.
  return { from, to, previousFrom, previousTo: previousFrom + (to - from), label: String(schoolYear), previousLabel: String(schoolYear - 1) };
}

/** Lo que comparten los dos Wrapped: la sede, el período y lo que pasó. */
function readPeriod(siteCode, period, now) {
  const range = wrappedRange(period, now);
  const people = peopleResolver(siteCode);
  const loans = pairLoans(readEvents(siteCode), people);
  const inRange = ms => ms >= range.from && ms < range.to;
  return {
    range,
    people,
    allEvents: loans.events.filter(event => inRange(event.at)),
    current: loans.items.filter(loan => inRange(loan.start)),
    before: loans.items.filter(loan => loan.start >= range.previousFrom && loan.start < range.previousTo),
    head: { period, label: range.label, site: siteName(siteCode), from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString() }
  };
}

// ── El colegio ──────────────────────────────────────────────────────────

export function buildSiteWrapped(siteCode, period = 'anio', now = Date.now()) {
  const { range, people, allEvents, current, before, head } = readPeriod(siteCode, period, now);
  const returned = current.filter(loan => loan.end !== null);
  const byDay = tally(current, loan => dayKey(loan.start));

  return {
    kind: 'colegio',
    ...head,
    total: current.length,
    previous: before.length ? { total: before.length, label: range.previousLabel } : null,
    people: new Set(current.map(loan => loan.personKey).filter(Boolean)).size,
    devices: new Set(current.map(loan => loan.tag)).size,
    activeDays: byDay.length,
    topPeople: topPeople(current, people),
    topDevices: topDevices(current, now),
    types: tally(current, loan => loan.type).slice(0, 4),
    roles: tally(current, loan => loan.role).slice(0, 5),
    places: tally(current, loan => loan.place).slice(0, 5),
    courses: tally(current, loan => loan.course).slice(0, 5),
    hours: hourBuckets(current),
    weekdays: weekdayBuckets(current),
    recordDay: byDay[0] ? { date: byDay[0].label, value: byDay[0].value } : null,
    longest: longestLoan(returned),
    // Una cuenta que firmó de varias maneras ("Bauti", "Bautista Igoni") es una sola.
    operators: tally(allEvents, event => people.name(event.operatorKey) || event.operator).slice(0, 5),
    problems: findProblems({ siteCode, current, returned, events: allEvents, range, now }),
    tasksDone: finishedTasks(siteCode, range).length,
    photoPasses: photoPasses(siteCode, range).length
  };
}

// ── Una persona ─────────────────────────────────────────────────────────

/** La gente con algo para contar en el período, de más a menos movimiento. */
export function listWrappedPeople(siteCode, period = 'anio', now = Date.now()) {
  const { people, allEvents, current } = readPeriod(siteCode, period, now);
  const found = new Map();
  const add = (key, name) => {
    if (!key || people.unsure(key)) return;
    const person = found.get(key) || { key, name: '', value: 0 };
    person.name = people.name(key) || name;
    person.value += 1;
    found.set(key, person);
  };
  for (const loan of current) add(loan.personKey, loan.person);
  for (const event of allEvents) add(event.operatorKey, '');
  return [...found.values()].sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
}

/** key: "u:<id>" o "n:<nombre>" (ver peopleResolver). Null si no hay nadie así. */
export function buildPersonWrapped(siteCode, who, period = 'anio', now = Date.now()) {
  const { range, people, allEvents, current, before, head } = readPeriod(siteCode, period, now);
  const key = people.canonical(who);
  const mine = current.filter(loan => loan.personKey === key);
  const name = people.name(key) || mine.at(-1)?.person || '';
  if (!name || people.unsure(key)) return null;
  const attended = allEvents.filter(event => event.operatorKey === key);
  const returned = mine.filter(loan => loan.end !== null);
  const previous = before.filter(loan => loan.personKey === key).length;
  // La hora pico y el día récord salen de lo que más hizo: pedir o atender.
  const attends = attended.length > mine.length;
  const moments = attends ? attended.map(event => ({ start: event.at })) : mine;
  const byDay = tally(moments, item => dayKey(item.start));
  const lent = lentTags(siteCode);
  const tasksDone = finishedTasks(siteCode, range).filter(task => task.people.some(label => people.staff(label) === key)).length;
  const ticketsSolved = solvedTickets(siteCode, range).filter(ticket => ticket.people.some(label => people.staff(label) === key)).length;
  const passes = photoPasses(siteCode, range).filter(row => people.staff(row.operador) === key).length;

  return {
    kind: 'persona',
    ...head,
    name,
    total: mine.length + attended.length + tasksDone + ticketsSolved + passes,
    borrowed: {
      total: mine.length,
      previous: previous ? { total: previous, label: range.previousLabel } : null,
      devices: new Set(mine.map(loan => loan.tag)).size,
      ...position(tally(current, loan => (people.unsure(loan.personKey) ? '' : loan.personKey)), key)
    },
    topDevices: topDevices(mine, now),
    types: tally(mine, loan => loan.type).slice(0, 4),
    attended: {
      total: attended.length,
      share: allEvents.length ? attended.length / allEvents.length : 0,
      ...position(tally(allEvents, event => event.operatorKey), key),
      customers: tallyPeople(attended.filter(event => event.tipo === 'prestamo'), people).filter(item => item.key !== key).slice(0, 5)
    },
    attends,
    hours: hourBuckets(moments),
    weekdays: weekdayBuckets(moments),
    recordDay: byDay[0] ? { date: byDay[0].label, value: byDay[0].value } : null,
    longest: longestLoan(returned),
    overnight: returned.filter(loan => dayKey(loan.start) !== dayKey(loan.end)).length,
    stillOut: mine.filter(loan => loan.open && lent.has(loan.tag) && now - loan.start > DAY_MS).length,
    tasksDone,
    ticketsSolved,
    photoPasses: passes
  };
}

// Puesto en un ranking. Los empates comparten puesto.
function position(ranking, key) {
  const own = ranking.find(item => item.label === key);
  return { position: own ? ranking.filter(item => item.value > own.value).length + 1 : 0, of: ranking.length };
}

function tallyPeople(events, people) {
  const names = new Map(events.map(event => [event.personKey, people.name(event.personKey) || cleanPerson(event.persona)]));
  return tally(events, event => (people.unsure(event.personKey) ? '' : event.personKey)).map(item => ({ key: item.label, label: names.get(item.label), value: item.value }));
}

// ── Leer y emparejar ────────────────────────────────────────────────────

function readEvents(siteCode) {
  return getDb().prepare(`
    SELECT tipo, etiqueta, alias, filtro, persona, rol, ubicacion, curso, comentarios, operador, accessories_json, expected_accessories_json, timestamp
    FROM loan_events WHERE site_code=? ORDER BY timestamp, id
  `).all(siteCode)
    .map(row => ({ ...row, at: new Date(row.timestamp).getTime(), tag: String(row.etiqueta || '').trim().toUpperCase(), operator: String(row.operador || '').trim() }))
    .filter(row => row.tag && Number.isFinite(row.at));
}

/** Cada préstamo con su devolución (end null = todavía afuera) y de quién es cada cosa. */
function pairLoans(rows, people) {
  const events = rows.map(row => ({ ...row, personKey: people.borrower(cleanPerson(row.persona)), operatorKey: people.staff(row.operator) }));
  const open = new Map();
  const loans = [];
  for (const event of events) {
    if (event.tipo === 'prestamo') {
      const person = cleanPerson(event.persona);
      const loan = {
        tag: event.tag,
        name: String(event.alias || '').trim() || event.tag,
        type: deviceType(event.filtro),
        person,
        personKey: event.personKey,
        role: String(event.rol || '').trim(),
        place: String(event.ubicacion || '').trim(),
        course: String(event.curso || '').trim(),
        start: event.at,
        end: null
      };
      loans.push(loan);
      open.set(event.tag, loan);
    } else if (event.tipo === 'devolucion' && open.has(event.tag)) {
      open.get(event.tag).end = event.at;
      open.delete(event.tag);
    }
  }
  // Si se prestó de nuevo sin registrar la vuelta, ese préstamo viejo no está
  // "afuera": solo el último de cada equipo lo puede estar.
  const last = new Set(open.values());
  for (const loan of loans) loan.open = loan.end === null && last.has(loan);
  return { items: loans, events };
}

// ── Premios ─────────────────────────────────────────────────────────────

function topPeople(loans, people) {
  const groups = new Map();
  for (const loan of loans) {
    if (!loan.personKey || people.unsure(loan.personKey)) continue;
    const group = groups.get(loan.personKey) || { name: '', loans: [] };
    group.name = people.name(loan.personKey) || loan.person;
    group.loans.push(loan);
    groups.set(loan.personKey, group);
  }
  return [...groups.values()]
    .sort((a, b) => b.loans.length - a.loans.length || b.loans.at(-1).start - a.loans.at(-1).start)
    .slice(0, 5)
    .map(group => ({
      name: group.name,
      value: group.loans.length,
      role: tally(group.loans, loan => loan.role)[0]?.label || '',
      favorite: favoriteOf(group.loans)
    }));
}

// El equipo preferido de alguien, solo si de verdad lo repitió.
function favoriteOf(loans) {
  const top = tally(loans, loan => loan.name)[0];
  return top && top.value > 1 ? top : null;
}

function topDevices(loans, now) {
  const groups = new Map();
  for (const loan of loans) {
    const group = groups.get(loan.tag) || { tag: loan.tag, name: loan.name, value: 0, people: new Set(), ms: 0 };
    group.name = loan.name;
    group.value += 1;
    if (loan.personKey) group.people.add(loan.personKey);
    if (loan.end !== null || loan.open) group.ms += Math.max(0, (loan.end ?? now) - loan.start);
    groups.set(loan.tag, group);
  }
  return [...groups.values()]
    .sort((a, b) => b.value - a.value || b.ms - a.ms)
    .slice(0, 5)
    .map(group => ({ tag: group.tag, name: group.name, value: group.value, people: group.people.size, hours: Math.round(group.ms / HOUR_MS) }));
}

function longestLoan(returned) {
  const loan = returned.reduce((best, item) => (!best || item.end - item.start > best.end - best.start ? item : best), null);
  // Menos de un día no es ninguna hazaña.
  if (!loan || loan.end - loan.start < DAY_MS) return null;
  return { name: loan.name, tag: loan.tag, person: loan.person, days: Math.floor((loan.end - loan.start) / DAY_MS) };
}

// Préstamos por hora (7 a 18, donde hay colegio; lo de afuera no se dibuja).
function hourBuckets(loans) {
  const buckets = Array.from({ length: 12 }, (_, index) => ({ hour: index + 7, value: 0 }));
  for (const loan of loans) {
    const bucket = buckets[toAr(loan.start).getUTCHours() - 7];
    if (bucket) bucket.value += 1;
  }
  return buckets;
}

function weekdayBuckets(loans) {
  const names = ['domingos', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados'];
  return tally(loans, loan => names[toAr(loan.start).getUTCDay()]);
}

// ── Problemas ───────────────────────────────────────────────────────────

const FAULT = /\b(falla|fallas|fallaba|rot[oa]s?|golpead[oa]s?|no (prende|anda|carga|funciona|enciende)|sin (bateria|cargador|tecla|teclas)|pantalla (rota|partida))\b/;

function findProblems({ siteCode, current, returned, events, range, now }) {
  const lent = lentTags(siteCode);
  const returns = events.filter(event => event.tipo === 'devolucion');
  const tickets = getDb().prepare('SELECT titulo, descripcion, nota, estado, resolved_at FROM tickets WHERE site_code=? AND activo=1 AND created_at>=? AND created_at<?')
    .all(siteCode, new Date(range.from).toISOString(), new Date(range.to).toISOString());
  const mentions = tickets.flatMap(ticket => [...new Set((`${ticket.titulo} ${ticket.descripcion} ${ticket.nota}`.match(/\bD\s?0*\d{1,5}\b/gi) || []).map(tag => `D${tag.match(/\d+/)[0].replace(/^0+(?=\d)/, '').padStart(4, '0')}`))]);
  const worst = tally(mentions, tag => tag)[0];
  return {
    overnight: returned.filter(loan => dayKey(loan.start) !== dayKey(loan.end)).length,
    stillOut: current.filter(loan => loan.open && lent.has(loan.tag) && now - loan.start > DAY_MS).length,
    faulty: returns.filter(event => FAULT.test(plain(event.comentarios))).length,
    missingParts: returns.filter(event => lostParts(event)).length,
    tickets: tickets.length,
    ticketsSolved: tickets.filter(ticket => ticket.estado === 'Hecho' || ticket.resolved_at).length,
    worstDevice: worst && worst.value > 1 ? { name: deviceName(siteCode, worst.label), value: worst.value } : null
  };
}

// Solo cuenta si al devolver se marcó algo y faltó el resto: una devolución
// rápida no pregunta por los accesorios y no significa que falten.
function lostParts(event) {
  const expected = list(event.expected_accessories_json);
  const back = new Set(list(event.accessories_json));
  return back.size > 0 && expected.some(item => !back.has(item));
}

// "Afuera" según el estado actual del equipo: un préstamo viejo que se arregló
// a mano en el inventario no cuenta.
function lentTags(siteCode) {
  return new Set(getDb().prepare("SELECT etiqueta FROM local_states WHERE site_code=? AND (lower(estado) LIKE '%prest%' OR lower(estado) LIKE '%retir%')").all(siteCode).map(row => String(row.etiqueta || '').trim().toUpperCase()));
}

function deviceName(siteCode, tag) {
  const row = getDb().prepare("SELECT alias FROM loan_events WHERE site_code=? AND upper(etiqueta)=? AND COALESCE(alias,'')<>'' ORDER BY id DESC LIMIT 1").get(siteCode, tag);
  return row?.alias ? `${row.alias} (${tag})` : tag;
}

// ── Lo que no son préstamos ─────────────────────────────────────────────

const isoRange = range => [new Date(range.from).toISOString(), new Date(range.to).toISOString()];

function photoPasses(siteCode, range) {
  return getDb().prepare("SELECT operador FROM photo_pass_events WHERE site_code=? AND tipo='prestamo' AND timestamp>=? AND timestamp<?").all(siteCode, ...isoRange(range));
}

// Tareas del equipo que pasaron a terminadas. Las privadas no se cuentan nunca:
// este resumen lo puede ver otra persona.
function finishedTasks(siteCode, range) {
  const db = getDb();
  const doneColumns = new Set(db.prepare('SELECT name FROM task_columns WHERE site_code=? AND is_done=1').all(siteCode).map(row => row.name));
  const isDone = state => doneColumns.has(state) || isDoneTaskStateName(state);
  const rows = db.prepare(`
    SELECT h.task_id, h.estado_anterior, h.estado_nuevo, h.operador, t.responsables_json
    FROM task_history h JOIN tasks t ON t.id=h.task_id
    WHERE h.site_code=? AND h.timestamp>=? AND h.timestamp<? AND COALESCE(t.visibility,'team')<>'private'
    ORDER BY h.id
  `).all(siteCode, ...isoRange(range)).filter(row => isDone(row.estado_nuevo) && !isDone(row.estado_anterior));
  // Una tarea que se reabrió y se volvió a terminar es una sola.
  return [...new Map(rows.map(row => [row.task_id, { people: responsible(row.responsables_json, row.operador) }])).values()];
}

function solvedTickets(siteCode, range) {
  return getDb().prepare("SELECT responsables_json, operador_ultimo_cambio FROM tickets WHERE site_code=? AND activo=1 AND estado='Hecho' AND resolved_at>=? AND resolved_at<?")
    .all(siteCode, ...isoRange(range)).map(row => ({ people: responsible(row.responsables_json, row.operador_ultimo_cambio) }));
}

// Los responsables; sin nadie asignado, quien lo terminó.
function responsible(json, operator) {
  const names = list(json).filter(name => plain(name) !== 'sin asignar');
  return names.length ? names : [String(operator || '')];
}

function siteName(siteCode) {
  return getDb().prepare('SELECT nombre FROM sites WHERE site_code=?').get(siteCode)?.nombre || siteCode;
}

// ── Utilidades ──────────────────────────────────────────────────────────

function tally(items, getLabel) {
  const map = new Map();
  for (const item of items) {
    const label = String(getLabel(item) || '').trim();
    if (!label || label === '-') continue;
    map.set(label, (map.get(label) || 0) + 1);
  }
  return [...map.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
}

function deviceType(value) {
  const raw = String(value || '').trim();
  const name = plain(raw);
  if (!name) return '';
  if (name.startsWith('plani')) return 'Plani';
  if (name === 'tic') return 'TIC';
  return capitalize(raw.toLowerCase());
}

function list(value) {
  try { const parsed = JSON.parse(value || '[]'); return Array.isArray(parsed) ? parsed.map(String) : []; } catch { return []; }
}

const plain = value => String(value || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const capitalize = value => value.charAt(0).toUpperCase() + value.slice(1);
