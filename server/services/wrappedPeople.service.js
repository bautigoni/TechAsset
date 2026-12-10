// De quién es cada cosa en el Wrapped.
//
// En los préstamos las personas son texto libre ("Pérez, Ana", "ana perez",
// "Micaela física"): acá se decide qué nombres son la misma persona. La regla es
// prudente, porque en un colegio puede haber tres Micaelas:
//  - se junta solo lo claro: el mismo nombre en otro orden, "Ana Pérez" con "Ana
//    María Pérez", "Micaela" con "Micaela física"; y solo si no hay nadie más con
//    quien se pueda confundir;
//  - lo parecido se pregunta (peopleDoubts) y la respuesta queda guardada por sede;
//  - un nombre que puede ser de varias personas no es de ninguna: no entra en los
//    rankings hasta que alguien lo aclare.
import { getDb, nowIso } from '../db.js';
import { listRoster, normalizePersonName } from './peopleRoster.service.js';

export const DOUBT_ANSWERS = ['misma', 'distintas', 'no_se'];

// Lo que se agrega al nombre para distinguir a alguien, pero no es el nombre.
const DETAILS = new Set('fisica quimica biologia matematica matematicas mate lengua literatura ingles english frances portugues historia geografia arte plastica musica teatro danza gimnasia educacion ed economia filosofia etica tecnologia informatica computacion robotica naturales sociales ciencias science biblioteca secretaria secretario direccion directora director preceptor preceptora preceptoria inicial primaria secundaria jardin sala kinder grado ano tic eoe docente alumno alumna suplente'.split(' '));
const TITLES = new Set('profe prof profesor profesora seno maestra maestro miss mr mrs ms sr sra srta don dona teacher de del la las los el'.split(' '));

const tokens = value => normalizePersonName(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);

/** El nombre por un lado ("micaela") y lo que aclara quién es por el otro ("fisica", "3a"). */
function parseName(label) {
  const words = [...new Set(tokens(label))].sort();
  const isDetail = word => DETAILS.has(word) || /^\d/.test(word);
  let name = words.filter(word => !TITLES.has(word) && !isDetail(word));
  let detail = words.filter(isDetail);
  if (!name.length) { name = words; detail = []; }
  return { id: [...name, ...detail].join(' '), name, detail, several: /\s[ye]\s|[/+&]/i.test(String(label || '').trim()) };
}

/** Los nombres escritos todo en minúscula salen con mayúscula: van en letra gigante. */
export function properName(name) {
  return name === name.toLowerCase() && !name.includes('@') ? name.replace(/(^|[\s-])\p{L}/gu, start => start.toUpperCase()) : name;
}

export function cleanPerson(value) {
  const name = String(value || '').trim();
  return /^(sin nombre|-|\?+)$/i.test(name) ? '' : properName(name);
}

const contains = (long, short) => short.every(word => long.includes(word));

// Una letra de más, de menos o cambiada.
function oneLetterApart(a, b) {
  if (a === b || Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start += 1;
  return a.slice(start + 1) === b.slice(start + 1) || a.slice(start + 1) === b.slice(start) || a.slice(start) === b.slice(start + 1);
}

/** Cuánto se parecen dos nombres: 'clara', 'dudosa' o '' (nada que ver). */
function likeness(a, b) {
  if (a.several || b.several) return '';
  // "Micaela física" y "Micaela inglés" son dos.
  if (a.detail.length && b.detail.length && !contains(a.detail, b.detail) && !contains(b.detail, a.detail)) return '';
  const [short, long] = a.name.length <= b.name.length ? [a.name, b.name] : [b.name, a.name];
  if (contains(long, short)) return short.length === long.length || short.length >= 2 ? 'clara' : 'dudosa';
  // "Lola Flores" y "Lola Florez".
  if (short.length >= 2 && short.length === long.length) {
    const left = short.filter(word => !long.includes(word));
    const right = long.filter(word => !short.includes(word));
    if (left.length === 1 && oneLetterApart(left[0], right[0])) return 'dudosa';
  }
  return '';
}

/** a dice menos que b ("Micaela" menos que "Micaela física", y esa menos que "Micaela Gómez"). */
const isVaguer = (a, b) => a.name.length < b.name.length || (a.name.length === b.name.length && a.detail.length < b.detail.length);
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// Quién es quién en una sede: cada forma de escribir un nombre es un nodo, y los
// que son la misma persona quedan en el mismo grupo.
function buildPeople(siteCode) {
  const db = getDb();
  const nodes = new Map();
  const nodeOf = label => {
    const parsed = parseName(label);
    if (!parsed.id) return null;
    if (!nodes.has(parsed.id)) nodes.set(parsed.id, { ...parsed, accounts: [], loans: 0, last: '', label: '', most: 0 });
    return nodes.get(parsed.id);
  };
  for (const row of db.prepare("SELECT persona, COUNT(*) AS total, MAX(timestamp) AS last FROM loan_events WHERE site_code=? AND tipo='prestamo' GROUP BY persona").all(siteCode)) {
    const label = cleanPerson(row.persona);
    const node = nodeOf(label);
    if (!node) continue;
    const total = Number(row.total);
    node.loans += total;
    if (String(row.last) > node.last) node.last = String(row.last);
    if (total > node.most) { node.most = total; node.label = label; }
  }
  const accounts = db.prepare(`
    SELECT u.id, u.nombre, u.email FROM users u
    WHERE u.rol_global='Superadmin' OR EXISTS (SELECT 1 FROM user_sites us WHERE us.user_id=u.id AND us.site_code=?)
  `).all(siteCode).map(row => ({ id: Number(row.id), key: `u:${row.id}`, name: properName(String(row.nombre || row.email || '').trim()), email: String(row.email || '').toLowerCase(), words: tokens(row.nombre) }));
  for (const account of accounts) nodeOf(account.name)?.accounts.push(account);

  // Solo se compara lo que comparte alguna palabra.
  const byWord = new Map();
  for (const node of nodes.values()) for (const word of node.name) byWord.set(word, [...(byWord.get(word) || []), node]);
  const similar = new Map([...nodes.values()].map(node => [node, new Map()]));
  for (const group of byWord.values()) {
    group.forEach((a, index) => {
      for (const b of group.slice(index + 1)) {
        const kind = similar.get(a).has(b) ? '' : likeness(a, b);
        if (kind) { similar.get(a).set(b, kind); similar.get(b).set(a, kind); }
      }
    });
  }

  const answers = new Map();
  for (const row of db.prepare('SELECT name_a, name_b, answer FROM person_matches WHERE site_code=?').all(siteCode)) {
    if (nodes.has(row.name_a) && nodes.has(row.name_b)) answers.set(pairKey(row.name_a, row.name_b), row);
  }

  const groupOf = new Map([...nodes.values()].map(node => [node, new Set([node])]));
  const answerBetween = (a, b) => {
    for (const x of groupOf.get(a)) for (const y of groupOf.get(b)) {
      const row = answers.get(pairKey(x.id, y.id));
      if (row) return row.answer;
    }
    return '';
  };
  const join = (a, b, sure = false) => {
    const left = groupOf.get(a);
    const right = groupOf.get(b);
    if (left === right) return;
    // Dos cuentas no son la misma persona, salvo que alguien lo haya dicho.
    if (!sure && [...left, ...right].flatMap(node => node.accounts).length > 1) return;
    if (['distintas', 'no_se'].includes(answerBetween(a, b))) return;
    for (const node of right) { left.add(node); groupOf.set(node, left); }
  };

  // Los nombres cortos que ya se dijo de quién son.
  const confirmed = new Set();
  for (const row of answers.values()) {
    if (row.answer !== 'misma') continue;
    const a = nodes.get(row.name_a);
    const b = nodes.get(row.name_b);
    join(a, b, true);
    if (isVaguer(a, b)) confirmed.add(a);
    if (isVaguer(b, a)) confirmed.add(b);
  }

  // Con quién se puede confundir un nombre: los que dicen lo mismo y algo más.
  const fuller = node => [...similar.get(node).keys()].filter(other => isVaguer(node, other));
  const groupsIn = list => new Set(list.map(node => groupOf.get(node)));
  const teachers = listRoster(siteCode).filter(person => person.tipo === 'docente').map(person => parseName(person.nombre).name);
  const manyTeachers = node => teachers.filter(name => contains(name, node.name)).length > 1;
  for (const node of [...nodes.values()].sort((a, b) => (isVaguer(a, b) ? 1 : isVaguer(b, a) ? -1 : 0))) {
    const others = fuller(node);
    const clear = others.find(other => similar.get(node).get(other) === 'clara');
    if (clear && groupsIn(others).size === 1 && !manyTeachers(node)) join(clear, node);
  }

  // Los que siguen pudiendo ser de varias personas.
  const unsure = new Set();
  for (const node of nodes.values()) {
    if (node.accounts.length > 1) unsure.add(groupOf.get(node));
    if (confirmed.has(node)) continue;
    const rivals = [...groupsIn(fuller(node))].filter(group => group !== groupOf.get(node));
    if (rivals.length > 1 && rivals.some(group => answerBetween(node, [...group][0]) !== 'distintas')) unsure.add(groupOf.get(node));
  }

  const people = new Map();
  for (const group of new Set(groupOf.values())) {
    const members = [...group];
    const own = members.flatMap(node => node.accounts).sort((a, b) => a.id - b.id);
    // Con dos cuentas, manda la primera y el nombre es el más completo.
    const account = own[0];
    const named = own.reduce((best, item) => (item.words.length > best.words.length ? item : best), account);
    // Lo representa la forma más completa de escribirlo.
    const face = members.reduce((best, node) => (isVaguer(best, node) || (!isVaguer(node, best) && node.loans > best.loans) ? node : best));
    people.set(group, { key: account?.key || `n:${face.id}`, name: named?.name || face.label, unsure: unsure.has(group), accounts: own.map(item => item.key) });
  }
  return { accounts, nodes, similar, groupOf, confirmed, answerBetween, people };
}

/** Quién es quién en una sede. Las claves: "u:<id>" una cuenta, "n:<nombre>" alguien sin cuenta. */
export function peopleResolver(siteCode) {
  const { accounts, nodes, groupOf, people } = buildPeople(siteCode);
  const byKey = new Map(accounts.map(account => [account.key, { name: account.name, unsure: false }]));
  const mainKey = new Map();
  for (const person of people.values()) {
    if (person.name) byKey.set(person.key, person);
    for (const key of person.accounts) mainKey.set(key, person.key);
  }
  const canonical = key => mainKey.get(key) || key;
  // Los apodos que no se parecen al nombre ("Equi" es "Ezequiel"), ya aclarados.
  const same = getDb().prepare("SELECT name_a, name_b FROM person_matches WHERE site_code=? AND answer='misma'").all(siteCode);
  const otherNames = label => {
    const { id, name } = parseName(label);
    const isIt = other => other === id || (name.length >= 2 && contains(other.split(' '), name));
    return same.flatMap(row => [...(isIt(row.name_a) ? [row.name_b] : []), ...(isIt(row.name_b) ? [row.name_a] : [])]);
  };
  const staffCache = new Map();

  // Entre el equipo valen los apodos de siempre ("Bauti" es "Bautista Igoni").
  const findStaff = label => {
    const words = tokens(label);
    const key = [...words].sort().join(' ');
    const exact = accounts.filter(account => account.email === label.toLowerCase() || (key && [...account.words].sort().join(' ') === key));
    const matches = exact.length ? exact : accounts.filter(account => {
      const [short, long] = words.length <= account.words.length ? [words, account.words] : [account.words, words];
      if (short.length >= 2) return contains(long, short);
      return short.length === 1 && short[0].length >= 3 && Boolean(long[0]?.startsWith(short[0]));
    });
    return matches.length === 1 ? matches[0].key : '';
  };

  return {
    /** Quien pide un equipo. */
    borrower(label) {
      const email = String(label || '').trim().toLowerCase();
      const account = email && accounts.find(item => item.email === email);
      if (account) return canonical(account.key);
      const node = nodes.get(parseName(label).id);
      return node ? people.get(groupOf.get(node)).key : '';
    },
    /** Quien atiende, resuelve tareas o tickets: siempre una cuenta ('' si no se sabe). */
    staff(label) {
      // Lo hecho por el conector o el asistente figura "Ana (vía Claude)".
      const name = String(label || '').replace(/\s*\(vía .*\)$/, '').trim();
      if (!staffCache.has(name)) {
        const found = name ? findStaff(name) || otherNames(name).map(findStaff).find(Boolean) || '' : '';
        staffCache.set(name, canonical(found));
      }
      return staffCache.get(name);
    },
    /** Quien tiene dos cuentas es una sola persona. */
    canonical,
    name: key => byKey.get(key)?.name || '',
    /** Puede ser más de una persona: no se le atribuye nada. */
    unsure: key => Boolean(byKey.get(key)?.unsure)
  };
}

/** Los nombres que se parecen y nadie aclaró todavía, primero los que más pesan. */
export function peopleDoubts(siteCode) {
  const { nodes, similar, groupOf, confirmed, answerBetween, people } = buildPeople(siteCode);
  const keyOf = node => people.get(groupOf.get(node)).key;
  const pairs = new Map();
  for (const a of nodes.values()) {
    for (const b of similar.get(a).keys()) {
      const [vague, full] = isVaguer(b, a) ? [b, a] : [a, b];
      if (groupOf.get(a) === groupOf.get(b) || answerBetween(a, b)) continue;
      // Solo se pregunta por alguien que pidió algo, y nunca si dos cuentas son una.
      if (!vague.loans || (!full.loans && !full.accounts.length) || (a.accounts.length && b.accounts.length)) continue;
      // Ya se dijo de quién es: no hace falta preguntarlo contra los demás.
      if (isVaguer(vague, full) && confirmed.has(vague)) continue;
      const key = pairKey(keyOf(a), keyOf(b));
      const weight = vague.loans + full.loans;
      if (!pairs.has(key) || pairs.get(key).weight < weight) pairs.set(key, { vague, full, weight });
    }
  }
  if (!pairs.size) return [];

  // Dónde y para qué curso pidió: es lo que ayuda a acordarse de quién era.
  const habits = new Map();
  for (const row of getDb().prepare("SELECT persona, rol, ubicacion, curso FROM loan_events WHERE site_code=? AND tipo='prestamo'").all(siteCode)) {
    const { id } = parseName(cleanPerson(row.persona));
    const seen = habits.get(id) || { rol: new Map(), ubicacion: new Map(), curso: new Map() };
    for (const field of ['rol', 'ubicacion', 'curso']) {
      const value = String(row[field] || '').trim();
      if (value && value !== '-') seen[field].set(value, (seen[field].get(value) || 0) + 1);
    }
    habits.set(id, seen);
  }
  const usual = (node, field) => [...(habits.get(node.id)?.[field] || [])].sort((x, y) => y[1] - x[1])[0]?.[0] || '';
  const card = node => ({
    id: node.id,
    name: node.label || node.accounts[0]?.name || '',
    account: node.accounts.length > 0,
    loans: node.loans,
    last: node.last,
    role: usual(node, 'rol'),
    place: usual(node, 'ubicacion'),
    course: usual(node, 'curso')
  });
  return [...pairs.values()]
    .sort((x, y) => y.weight - x.weight || x.vague.id.localeCompare(y.vague.id))
    .map(({ vague, full }) => ({ a: card(vague), b: card(full) }));
}

/** answer '' borra la respuesta (Deshacer). Devuelve false si esos nombres no son de la sede. */
export function answerDoubt(siteCode, a, b, answer, operator) {
  const { nodes } = buildPeople(siteCode);
  if (a === b || !nodes.has(a) || !nodes.has(b)) return false;
  const [first, second] = a < b ? [a, b] : [b, a];
  const db = getDb();
  db.prepare('DELETE FROM person_matches WHERE site_code=? AND name_a=? AND name_b=?').run(siteCode, first, second);
  if (answer) {
    db.prepare('INSERT INTO person_matches (site_code, name_a, name_b, answer, decided_by, decided_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(siteCode, first, second, answer, operator, nowIso());
  }
  return true;
}
