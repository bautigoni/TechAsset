// Tareas TIC: las reglas de leer y escribir tareas, sin Express.
//
// Lo usan las rutas (`tasks.routes.js`) y el conector MCP (`mcp/tools.js`), para
// que una tarea creada desde un asistente de IA pase por lo mismo que una creada
// en la app: permisos de tareas privadas, freno a duplicados, historial y avisos.
//
// ctx = { siteCode, user: { email, nombre }, via? }. `via` es el nombre del
// asistente que hizo el cambio por la persona: queda en el historial.
import { getDb, nowIso, buildTaskContext, rowToTask, rowToTaskItem } from '../db.js';
import { notifySiteAdmins, notifyUser } from './notifications.service.js';

const STATES = new Set(['Pendiente', 'En proceso', 'Hecha']);

/** Error con código HTTP: la ruta lo devuelve tal cual y el MCP muestra el mensaje. */
export class TaskError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const notFound = () => new TaskError(404, 'Tarea no encontrada.');
const emailOf = ctx => String(ctx.user?.email || '').toLowerCase();
const operatorOf = (ctx, raw) => String(raw ?? (ctx.user?.nombre || ctx.user?.email || ''));
const historyOperator = (ctx, operator) => (ctx.via ? `${operator} (vía ${ctx.via})` : operator);

// ── Leer ────────────────────────────────────────────────────────────────

export function listTasks(ctx, { space = 'all' } = {}) {
  const { siteCode } = ctx;
  ensureTaskColumns(siteCode, operatorOf(ctx));
  const email = emailOf(ctx);
  const name = String(ctx.user?.nombre || '').toLowerCase();
  // Contexto precargado: 3 consultas para toda la lista en vez de 3 por tarea.
  const context = buildTaskContext(siteCode);
  return getDb().prepare('SELECT * FROM tasks WHERE eliminada=0 AND site_code=? ORDER BY fecha_creacion DESC').all(siteCode)
    .map(row => rowToTask(row, context))
    .filter(task => canSeeTask(task, email))
    .filter(task => space === 'team' ? task.visibility === 'team' : space === 'my' ? isMine(task, email, name) : true)
    .sort((a, b) => Number(a.done) - Number(b.done) || String(b.fechaCreacion || '').localeCompare(String(a.fechaCreacion || '')));
}

/** La tarea si existe y la persona la puede ver. Una privada ajena es "no encontrada". */
export function getTask(ctx, id) {
  return findTask(ctx, id).task;
}

export function listTaskColumns(ctx) {
  ensureTaskColumns(ctx.siteCode, operatorOf(ctx));
  return getDb().prepare('SELECT * FROM task_columns WHERE site_code=? AND active=1 ORDER BY position, id').all(ctx.siteCode).map(rowToColumn);
}

export function listTaskComments(ctx, id) {
  getTask(ctx, id);
  return getDb().prepare("SELECT * FROM task_comments WHERE task_id=? AND site_code=? AND COALESCE(deleted_at,'')='' ORDER BY id").all(id, ctx.siteCode).map(rowToComment);
}

export function listTaskItems(ctx, id) {
  getTask(ctx, id);
  return getDb().prepare('SELECT * FROM task_items WHERE task_id=? AND site_code=? ORDER BY orden, id').all(id, ctx.siteCode).map(rowToTaskItem);
}

// ── Escribir ────────────────────────────────────────────────────────────

export function createTask(ctx, raw) {
  const db = getDb();
  const { siteCode } = ctx;
  ensureTaskColumns(siteCode, operatorOf(ctx));
  const payload = normalizeTaskPayload({ ...raw, operator: operatorOf(ctx, raw.operator) }, siteCode);
  payload.ownerEmail = payload.visibility === 'private' ? emailOf(ctx) : '';
  if (payload.visibility === 'private' && !payload.ownerEmail) throw new TaskError(400, 'No se pudo identificar al propietario de la tarea privada.');
  // Red de seguridad contra el doble toque en "Guardar" (o un reintento del
  // navegador): la misma tarea, de la misma persona, en los últimos 15 s, es la
  // misma alta. Se devuelve la que ya existe en vez de crear un duplicado.
  if (!payload.id) {
    const since = new Date(Date.now() - 15000).toISOString();
    const twin = db.prepare(`
      SELECT * FROM tasks
      WHERE site_code=? AND eliminada=0 AND titulo=? AND COALESCE(creado_por,'')=? AND COALESCE(descripcion,'')=? AND fecha_creacion>=?
      ORDER BY fecha_creacion DESC LIMIT 1
    `).get(siteCode, payload.titulo, payload.operator || '', payload.descripcion || '', since);
    if (twin && canSeeTask(rowToTask(twin), emailOf(ctx))) return { item: rowToTask(twin), duplicate: true };
  }
  const id = payload.id || newTaskId();
  const ts = nowIso();
  db.prepare(`
    INSERT INTO tasks (id, site_code, titulo, descripcion, responsable, responsables_json, assignee_emails_json, estado, column_id, visibility, owner_email, prioridad, tipo, turno, fecha_creacion, fecha_vencimiento, comentario, attachments_json, creado_por, operador_ultimo_cambio, agenda_id, ultima_modificacion)
    VALUES (@id, @siteCode, @titulo, @descripcion, @responsable, @responsablesJson, @assigneeEmailsJson, @estado, @columnId, @visibility, @ownerEmail, @prioridad, @tipo, @turno, @ts, @fechaVencimiento, @comentario, @attachmentsJson, @operator, @operator, @agendaId, @ts)
  `).run({ ...payload, id, ts, siteCode });
  addHistory(ctx, { id, ts, titulo: payload.titulo, accion: 'tarea creada', responsable: payload.responsable, to: payload.estado, comentario: payload.comentario, operator: payload.operator, agendaId: payload.agendaId });
  try {
    notifyTaskAssignees({ ctx, taskId: id, payload, kind: 'task.assigned', title: `Te asignaron: ${payload.titulo}`, body: `Asignada por ${payload.operator || 'el equipo'}` });
    if (payload.visibility === 'team') {
      notifySiteAdmins({
        siteCode, kind: 'task.created',
        title: `Nueva tarea: ${payload.titulo}`,
        body: `Cargada por ${payload.operator || 'alguien del equipo'}`,
        link: `/sede/${siteCode}/tasks`,
        exceptEmail: ctx.user?.email
      });
    }
  } catch { /* las notificaciones no deben bloquear la creación */ }
  return { item: getTask(ctx, id), duplicate: false };
}

export function updateTask(ctx, id, changes) {
  const { siteCode } = ctx;
  const { task: oldItem } = findTask(ctx, id);
  assertOwner(ctx, oldItem, 'modificar');
  const payload = normalizeTaskPayload({ ...oldItem, ...changes, operator: operatorOf(ctx, changes.operator), id }, siteCode);
  payload.visibility = oldItem.visibility;
  payload.ownerEmail = oldItem.ownerEmail;
  const ts = nowIso();
  getDb().prepare(`
    UPDATE tasks SET titulo=@titulo, descripcion=@descripcion, responsable=@responsable, responsables_json=@responsablesJson, assignee_emails_json=@assigneeEmailsJson, estado=@estado, column_id=@columnId, prioridad=@prioridad,
      tipo=@tipo, turno=@turno, fecha_vencimiento=@fechaVencimiento, comentario=@comentario, attachments_json=@attachmentsJson, operador_ultimo_cambio=@operator,
      agenda_id=@agendaId, ultima_modificacion=@ts WHERE id=@id AND site_code=@siteCode
  `).run({ ...payload, ts, siteCode });
  addHistory(ctx, { id, ts, titulo: payload.titulo, accion: payload.estado === oldItem.estado ? 'tarea modificada' : 'tarea movida', responsable: payload.responsable, from: oldItem.estado, to: payload.estado, comentario: payload.comentario, operator: payload.operator, agendaId: payload.agendaId });
  try {
    const oldEmails = new Set(oldItem.assigneeEmails || []);
    const added = payload.assigneeEmails.filter(email => !oldEmails.has(email));
    notifyTaskAssignees({ ctx, taskId: id, payload: { ...payload, assigneeEmails: added }, kind: 'task.assigned', title: `Te asignaron: ${payload.titulo}`, body: `Asignada por ${payload.operator || 'el equipo'}` });
    if (payload.estado !== oldItem.estado && payload.visibility === 'team') notifyTaskFollowers({ ctx, task: { ...oldItem, ...payload }, kind: 'task.moved', title: `Tarea movida a ${payload.estado}`, body: payload.titulo });
  } catch { /* las notificaciones no deben bloquear el cambio */ }
  return getTask(ctx, id);
}

export function removeTask(ctx, id, operator = '') {
  const { row, task } = findTask(ctx, id);
  assertOwner(ctx, task, 'borrar');
  const ts = nowIso();
  getDb().prepare('UPDATE tasks SET eliminada=1, operador_ultimo_cambio=?, ultima_modificacion=? WHERE id=? AND site_code=?').run(operator, ts, id, ctx.siteCode);
  addHistory(ctx, { id, ts, titulo: row.titulo, accion: 'tarea borrada', responsable: row.responsable, from: row.estado, to: row.estado, comentario: row.comentario, operator, agendaId: row.agenda_id });
}

export function addTaskComment(ctx, id, text) {
  const task = getTask(ctx, id);
  const body = String(text || '').trim();
  if (!body) throw new TaskError(400, 'El comentario no puede estar vacío.');
  const ts = nowIso();
  const author = ctx.user?.nombre || ctx.user?.email || '';
  const info = getDb().prepare('INSERT INTO task_comments (task_id, site_code, body, author_email, author_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(task.id, ctx.siteCode, body, ctx.user?.email || '', historyOperator(ctx, author), ts, ts);
  try { notifyTaskFollowers({ ctx, task, kind: 'task.comment', title: `Nuevo comentario en ${task.titulo}`, body: `${author}: ${body.slice(0, 120)}` }); } catch { /* noop */ }
  return rowToComment(getDb().prepare('SELECT * FROM task_comments WHERE id=?').get(info.lastInsertRowid));
}

export function addTaskItem(ctx, id, text, rawOperator) {
  const db = getDb();
  const { row } = findTask(ctx, id);
  const texto = String(text || '').trim();
  if (!texto) throw new TaskError(400, 'La subtarea no puede estar vacía.');
  const operator = operatorOf(ctx, rawOperator);
  const ts = nowIso();
  const max = db.prepare('SELECT COALESCE(MAX(orden), 0) AS orden FROM task_items WHERE task_id=? AND site_code=?').get(id, ctx.siteCode).orden || 0;
  const info = db.prepare('INSERT INTO task_items (task_id, site_code, texto, orden, creado_por, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, ctx.siteCode, texto, max + 1, operator, ts);
  addHistory(ctx, { id, ts, titulo: row.titulo, accion: 'subtarea agregada', responsable: row.responsable, from: row.estado, to: row.estado, comentario: texto, operator, agendaId: row.agenda_id });
  return rowToTaskItem(db.prepare('SELECT * FROM task_items WHERE id=?').get(info.lastInsertRowid));
}

export function updateTaskItem(ctx, id, itemId, { completada, texto, operator } = {}) {
  const db = getDb();
  getTask(ctx, id);
  const item = db.prepare('SELECT * FROM task_items WHERE id=? AND task_id=? AND site_code=?').get(itemId, id, ctx.siteCode);
  if (!item) throw new TaskError(404, 'Subtarea no encontrada.');
  const nextDone = completada == null ? Boolean(item.completada) : Boolean(completada);
  const nextText = String(texto ?? item.texto).trim();
  db.prepare('UPDATE task_items SET texto=?, completada=?, completado_por=?, completed_at=? WHERE id=? AND task_id=?')
    .run(nextText, nextDone ? 1 : 0, nextDone ? (operator || item.completado_por || '') : '', nextDone ? (item.completed_at || nowIso()) : '', itemId, id);
  return rowToTaskItem(db.prepare('SELECT * FROM task_items WHERE id=?').get(itemId));
}

export function removeTaskItem(ctx, id, itemId) {
  getTask(ctx, id);
  return getDb().prepare('DELETE FROM task_items WHERE id=? AND task_id=? AND site_code=?').run(itemId, id, ctx.siteCode).changes > 0;
}

// ── Piezas ──────────────────────────────────────────────────────────────

function findTask(ctx, id) {
  const row = getDb().prepare('SELECT * FROM tasks WHERE id=? AND eliminada=0 AND site_code=?').get(id, ctx.siteCode);
  if (!row) throw notFound();
  const task = rowToTask(row);
  if (!canSeeTask(task, emailOf(ctx))) throw notFound();
  return { row, task };
}

function assertOwner(ctx, task, verb) {
  if (task.visibility === 'private' && task.ownerEmail !== emailOf(ctx)) throw new TaskError(403, `Solo el propietario puede ${verb} esta tarea privada.`);
}

// El id sale de la hora; dos altas en el mismo milisegundo (un asistente creando
// varias de corrido) no tienen que chocar.
function newTaskId() {
  const exists = getDb().prepare('SELECT 1 FROM tasks WHERE id=?');
  let stamp = Date.now();
  while (exists.get(`TK${stamp}`)) stamp += 1;
  return `TK${stamp}`;
}

function addHistory(ctx, { id, ts, titulo, accion, responsable, from = '', to = '', comentario = '', operator = '', agendaId = '' }) {
  getDb().prepare('INSERT INTO task_history (task_id, site_code, timestamp, titulo, accion, responsable, estado_anterior, estado_nuevo, comentario, operador, agenda_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, ctx.siteCode, ts, titulo, accion, responsable || '', from || '', to || '', comentario || '', historyOperator(ctx, operator), agendaId || '');
}

export function canSeeTask(task, email) {
  return task.visibility !== 'private' || Boolean(email && task.ownerEmail === email);
}

export function isMine(task, email, name) {
  if (task.visibility === 'private') return task.ownerEmail === email;
  if (task.assigneeEmails?.includes(email)) return true;
  const names = (task.responsables || []).map(value => String(value).toLowerCase());
  return Boolean(name && names.includes(name)) || names.includes(email);
}

export function rowToColumn(row) { return { id: row.id, name: row.name, color: row.color || '#64748b', position: Number(row.position || 0), isDone: Boolean(row.is_done), createdBy: row.created_by || '' }; }
function rowToComment(row) { return { id: row.id, taskId: row.task_id, body: row.body, authorEmail: row.author_email || '', authorName: row.author_name || '', createdAt: row.created_at || '', updatedAt: row.updated_at || '' }; }

function normalizeTaskPayload(raw, siteCode) {
  const responsables = normalizeResponsables(raw.responsables || raw.responsable || raw.operator || raw.operador);
  const assigneeEmails = Array.isArray(raw.assigneeEmails) ? raw.assigneeEmails.map(value => String(value || '').trim().toLowerCase()).filter(value => value.includes('@')) : [];
  const requestedColumn = Number(raw.columnId || raw.column_id || 0);
  const column = requestedColumn
    ? getDb().prepare('SELECT * FROM task_columns WHERE id=? AND site_code=? AND active=1').get(requestedColumn, siteCode)
    : getDb().prepare('SELECT * FROM task_columns WHERE site_code=? AND active=1 AND lower(name)=lower(?) ORDER BY position LIMIT 1').get(siteCode, String(raw.estado || 'Pendiente'))
      || getDb().prepare('SELECT * FROM task_columns WHERE site_code=? AND active=1 ORDER BY position, id LIMIT 1').get(siteCode);
  const attachments = Array.isArray(raw.attachments) ? raw.attachments.filter(item => item && typeof item === 'object').slice(0, 20) : [];
  return {
    id: raw.id || '',
    titulo: raw.titulo || 'Tarea sin título',
    descripcion: raw.descripcion || '',
    responsable: responsables.join(','),
    responsables,
    responsablesJson: JSON.stringify(responsables),
    estado: column?.name || (STATES.has(raw.estado) ? raw.estado : 'Pendiente'),
    columnId: column?.id || null,
    visibility: raw.visibility === 'private' ? 'private' : 'team',
    ownerEmail: String(raw.ownerEmail || raw.owner_email || '').toLowerCase(),
    assigneeEmails,
    assigneeEmailsJson: JSON.stringify(assigneeEmails),
    attachments,
    attachmentsJson: JSON.stringify(attachments),
    prioridad: raw.prioridad || 'Media',
    tipo: raw.tipo || 'Soporte',
    turno: normalizeTurno(raw.turno),
    fechaVencimiento: raw.fechaVencimiento || raw.fecha_vencimiento || '',
    comentario: raw.comentario || '',
    agendaId: raw.agendaId || raw.agenda_id || '',
    operator: raw.operator || raw.operador || ''
  };
}

// Las columnas por defecto se crean una vez por sede; no hace falta contarlas en
// cada GET /tasks (era una query más por poll). Se re-chequea cada 10 minutos.
const taskColumnsCheckedAt = new Map();

export function ensureTaskColumns(siteCode, operator = '') {
  if (Date.now() - (taskColumnsCheckedAt.get(siteCode) || 0) < 10 * 60 * 1000) return;
  taskColumnsCheckedAt.set(siteCode, Date.now());
  const count = Number(getDb().prepare('SELECT COUNT(*) AS total FROM task_columns WHERE site_code=? AND active=1').get(siteCode).total || 0);
  if (count) return;
  const ts = nowIso();
  const insert = getDb().prepare('INSERT INTO task_columns (site_code, name, color, position, is_done, active, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?) ON CONFLICT(site_code, name) DO UPDATE SET active=1');
  [['Pendiente', '#3b82f6', 0, 0], ['En proceso', '#f59e0b', 1, 0], ['Hecha', '#22c55e', 2, 1]].forEach(column => insert.run(siteCode, column[0], column[1], column[2], column[3], operator, ts, ts));
}

function notifyTaskAssignees({ ctx, taskId, payload, kind, title, body }) {
  for (const email of payload.assigneeEmails || []) {
    if (!email || email === emailOf(ctx)) continue;
    notifyUser({ siteCode: ctx.siteCode, email, kind, title, body, link: `/sede/${ctx.siteCode}/tasks`, payload: { taskId } });
  }
}

function notifyTaskFollowers({ ctx, task, kind, title, body }) {
  const recipients = new Set([...(task.assigneeEmails || []), task.ownerEmail].map(value => String(value || '').toLowerCase()).filter(Boolean));
  recipients.delete(emailOf(ctx));
  for (const email of recipients) notifyUser({ siteCode: ctx.siteCode, email, kind, title, body, link: `/sede/${ctx.siteCode}/tasks`, payload: { taskId: task.id } });
}

function normalizeResponsables(value) {
  const raw = Array.isArray(value) ? value : String(value || '').split(/,| y |\/|\+/i);
  const flat = raw.map(item => String(item).trim()).flatMap(item => item === 'Ambos' ? ['Compartida'] : item).filter(Boolean);
  return [...new Set(flat.length ? flat : ['Sin asignar'])];
}

function normalizeTurno(value) {
  const raw = String(value || 'Sin turno').trim();
  return ['Mañana', 'Tarde', 'Todo el día', 'Sin turno'].includes(raw) ? raw : 'Sin turno';
}
