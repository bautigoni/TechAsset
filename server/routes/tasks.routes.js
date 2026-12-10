import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { getDb, nowIso, buildTaskContext, rowToTask } from '../db.js';
import { canEditModule, requireSite } from '../services/siteContext.service.js';
import { sendWithEtag } from '../services/etag.service.js';
import {
  TaskError, addTaskComment, addTaskItem, canSeeTask, createTask, getTask, listTaskColumns, listTaskComments, listTaskItems,
  listTasks, removeTask, removeTaskItem, rowToColumn, updateTask, updateTaskItem
} from '../services/tasks.service.js';

export const tasksRouter = Router();
const TASK_UPLOAD_EXTENSIONS = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif'],
  ['application/pdf', 'pdf'], ['text/plain', 'txt'],
  ['application/msword', 'doc'], ['application/vnd.ms-excel', 'xls'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx']
]);

// Quién pide y para qué sede, en el formato que usa tasks.service.
const taskCtx = req => ({ siteCode: requireSite(req), user: req.user });

// Los errores de negocio (no encontrada, privada ajena, vacía...) traen su código.
const handle = fn => (req, res) => {
  try {
    fn(req, res);
  } catch (error) {
    if (!(error instanceof TaskError)) throw error;
    res.status(error.status).json({ ok: false, error: error.message });
  }
};

tasksRouter.get('/tasks', (req, res) => {
  const space = String(req.query.space || 'all');
  const rows = listTasks(taskCtx(req), { space });
  sendWithEtag(req, res, { ok: true, items: rows, loadedAt: nowIso(), space }, { items: rows, space });
});

tasksRouter.get('/tareas', (req, res) => {
  req.url = '/tasks';
  tasksRouter.handle(req, res);
});

tasksRouter.get('/tareas/:id', handle((req, res) => {
  res.json({ ok: true, item: getTask(taskCtx(req), req.params.id) });
}));

tasksRouter.post('/tasks/upload', (req, res) => {
  const siteCode = requireSite(req);
  if (!canEditModule(req, 'tasks', siteCode)) return res.status(403).json({ ok: false, error: 'No tenés permiso para adjuntar archivos.' });
  const mimeType = String(req.body?.mimeType || '').toLowerCase();
  const extension = TASK_UPLOAD_EXTENSIONS.get(mimeType);
  const raw = String(req.body?.base64 || '').replace(/^data:[^;]+;base64,/, '');
  if (!extension || !raw) return res.status(400).json({ ok: false, error: 'Tipo de archivo no permitido.' });
  const buffer = Buffer.from(raw, 'base64');
  if (!buffer.length || buffer.length > config.maxUploadMb * 1024 * 1024) return res.status(400).json({ ok: false, error: `El archivo supera ${config.maxUploadMb} MB.` });
  const directory = path.join(config.rootDir, 'data', 'uploads', 'tasks', siteCode);
  fs.mkdirSync(directory, { recursive: true });
  const storedName = `${Date.now()}-${crypto.randomBytes(5).toString('hex')}.${extension}`;
  fs.writeFileSync(path.join(directory, storedName), buffer);
  res.json({ ok: true, attachment: { name: String(req.body?.name || storedName).slice(0, 180), url: `/uploads/tasks/${siteCode}/${storedName}`, mimeType } });
});

tasksRouter.post('/tasks', handle((req, res) => {
  const { item, duplicate } = createTask(taskCtx(req), req.body || {});
  res.json(duplicate ? { ok: true, item, duplicate } : { ok: true, item });
}));

tasksRouter.post('/tareas', (req, res) => {
  req.url = '/tasks';
  tasksRouter.handle(req, res);
});

tasksRouter.put('/tareas/:id', (req, res) => {
  req.url = `/tasks/${req.params.id}`;
  req.method = 'PATCH';
  tasksRouter.handle(req, res);
});

tasksRouter.delete('/tareas/:id', (req, res) => {
  req.url = `/tasks/${req.params.id}`;
  req.method = 'DELETE';
  tasksRouter.handle(req, res);
});

tasksRouter.patch('/tasks/:id', handle((req, res) => {
  res.json({ ok: true, item: updateTask(taskCtx(req), req.params.id, req.body || {}) });
}));

tasksRouter.delete('/tasks/:id', handle((req, res) => {
  removeTask(taskCtx(req), req.params.id, req.body?.operator || '');
  res.json({ ok: true, id: req.params.id });
}));

tasksRouter.get('/tasks/history', (req, res) => {
  const siteCode = requireSite(req);
  const email = String(req.user?.email || '').toLowerCase();
  const items = getDb().prepare(`
    SELECT h.* FROM task_history h
    JOIN tasks t ON t.id=h.task_id AND t.site_code=h.site_code
    WHERE h.site_code=? AND (COALESCE(t.visibility,'team')<>'private' OR lower(t.owner_email)=?)
    ORDER BY h.id DESC LIMIT 200
  `).all(siteCode, email);
  res.json({ ok: true, items });
});

tasksRouter.get('/tasks/analytics', (_req, res) => {
  const siteCode = requireSite(_req);
  const ctx = buildTaskContext(siteCode);
  const rows = getDb().prepare("SELECT * FROM tasks WHERE eliminada=0 AND site_code=? AND COALESCE(visibility,'team')<>'private'").all(siteCode).map(row => rowToTask(row, ctx));
  const names = getSiteAssistantNames(siteCode);
  const fallback = Array.from(new Set(rows.flatMap(task => task.responsables?.length ? task.responsables : String(task.responsable || '').split(',').map(item => item.trim())).filter(Boolean)));
  const assistants = (names.length ? names : fallback).map(name => {
    const assigned = rows.filter(task => task.responsables?.includes(name) || task.responsable === name);
    const done = assigned.filter(task => task.estado === 'Hecha').length;
    return { name, assigned: assigned.length, pending: assigned.filter(task => task.estado === 'Pendiente').length, progress: assigned.filter(task => task.estado === 'En proceso').length, done, resolution: assigned.length ? Math.round(done / assigned.length * 100) : 0 };
  });
  res.json({ ok: true, assistants });
});

tasksRouter.get('/task-columns', (req, res) => {
  res.json({ ok: true, items: listTaskColumns(taskCtx(req)) });
});

tasksRouter.post('/task-columns', (req, res) => {
  const siteCode = requireSite(req);
  if (!canEditModule(req, 'tasks', siteCode)) return res.status(403).json({ ok: false, error: 'No tenés permiso para configurar columnas.' });
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ ok: false, error: 'La columna necesita un nombre.' });
  const existing = getDb().prepare('SELECT id FROM task_columns WHERE site_code=? AND lower(name)=lower(?)').get(siteCode, name);
  if (existing) return res.status(409).json({ ok: false, error: 'Ya existe una columna con ese nombre.' });
  const position = Number(getDb().prepare('SELECT COALESCE(MAX(position),-1) AS value FROM task_columns WHERE site_code=? AND active=1').get(siteCode).value) + 1;
  const ts = nowIso();
  const info = getDb().prepare('INSERT INTO task_columns (site_code, name, color, position, is_done, active, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)')
    .run(siteCode, name, String(req.body?.color || '#64748b'), position, req.body?.isDone ? 1 : 0, req.user?.nombre || req.user?.email || '', ts, ts);
  res.json({ ok: true, item: rowToColumn(getDb().prepare('SELECT * FROM task_columns WHERE id=?').get(info.lastInsertRowid)) });
});

tasksRouter.patch('/task-columns/reorder', (req, res) => {
  const siteCode = requireSite(req);
  if (!canEditModule(req, 'tasks', siteCode)) return res.status(403).json({ ok: false, error: 'No tenés permiso para configurar columnas.' });
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isFinite) : [];
  const update = getDb().prepare('UPDATE task_columns SET position=?, updated_at=? WHERE id=? AND site_code=? AND active=1');
  const ts = nowIso();
  getDb().transaction(() => ids.forEach((id, index) => update.run(index, ts, id, siteCode)))();
  res.json({ ok: true, items: getDb().prepare('SELECT * FROM task_columns WHERE site_code=? AND active=1 ORDER BY position, id').all(siteCode).map(rowToColumn) });
});

tasksRouter.patch('/task-columns/:id', (req, res) => {
  const siteCode = requireSite(req);
  if (!canEditModule(req, 'tasks', siteCode)) return res.status(403).json({ ok: false, error: 'No tenés permiso para configurar columnas.' });
  const old = getDb().prepare('SELECT * FROM task_columns WHERE id=? AND site_code=? AND active=1').get(req.params.id, siteCode);
  if (!old) return res.status(404).json({ ok: false, error: 'Columna no encontrada.' });
  const name = String(req.body?.name ?? old.name).trim();
  if (!name) return res.status(400).json({ ok: false, error: 'La columna necesita un nombre.' });
  const duplicate = getDb().prepare('SELECT id FROM task_columns WHERE site_code=? AND lower(name)=lower(?) AND id<>?').get(siteCode, name, old.id);
  if (duplicate) return res.status(409).json({ ok: false, error: 'Ya existe una columna con ese nombre.' });
  getDb().transaction(() => {
    getDb().prepare('UPDATE task_columns SET name=?, color=?, is_done=?, updated_at=? WHERE id=? AND site_code=?').run(name, String(req.body?.color ?? old.color), req.body?.isDone == null ? old.is_done : (req.body.isDone ? 1 : 0), nowIso(), old.id, siteCode);
    if (name !== old.name) getDb().prepare('UPDATE tasks SET estado=?, ultima_modificacion=? WHERE column_id=? AND site_code=?').run(name, nowIso(), old.id, siteCode);
  })();
  res.json({ ok: true, item: rowToColumn(getDb().prepare('SELECT * FROM task_columns WHERE id=?').get(old.id)) });
});

tasksRouter.delete('/task-columns/:id', (req, res) => {
  const siteCode = requireSite(req);
  if (!canEditModule(req, 'tasks', siteCode)) return res.status(403).json({ ok: false, error: 'No tenés permiso para configurar columnas.' });
  const columns = getDb().prepare('SELECT * FROM task_columns WHERE site_code=? AND active=1 ORDER BY position, id').all(siteCode);
  const old = columns.find(column => Number(column.id) === Number(req.params.id));
  if (!old) return res.status(404).json({ ok: false, error: 'Columna no encontrada.' });
  if (columns.length === 1) return res.status(400).json({ ok: false, error: 'El tablero debe conservar al menos una columna.' });
  const fallback = columns.find(column => column.id !== old.id);
  getDb().transaction(() => {
    getDb().prepare('UPDATE tasks SET column_id=?, estado=?, ultima_modificacion=? WHERE column_id=? AND site_code=?').run(fallback.id, fallback.name, nowIso(), old.id, siteCode);
    getDb().prepare('UPDATE task_columns SET active=0, updated_at=? WHERE id=? AND site_code=?').run(nowIso(), old.id, siteCode);
  })();
  res.json({ ok: true, deleted: true, fallback: rowToColumn(fallback) });
});

tasksRouter.get('/tasks/:id/comments', handle((req, res) => {
  res.json({ ok: true, items: listTaskComments(taskCtx(req), req.params.id) });
}));

tasksRouter.post('/tasks/:id/comments', handle((req, res) => {
  res.json({ ok: true, item: addTaskComment(taskCtx(req), req.params.id, req.body?.body) });
}));

tasksRouter.get('/tasks/:id/items', handle((req, res) => {
  res.json({ ok: true, items: listTaskItems(taskCtx(req), req.params.id) });
}));

tasksRouter.post('/tasks/:id/items', handle((req, res) => {
  res.json({ ok: true, item: addTaskItem(taskCtx(req), req.params.id, req.body?.texto, req.body?.operator || '') });
}));

tasksRouter.patch('/tasks/:taskId/items/:itemId', handle((req, res) => {
  res.json({ ok: true, item: updateTaskItem(taskCtx(req), req.params.taskId, req.params.itemId, req.body || {}) });
}));

tasksRouter.delete('/tasks/:taskId/items/:itemId', handle((req, res) => {
  res.json({ ok: true, deleted: removeTaskItem(taskCtx(req), req.params.taskId, req.params.itemId) });
}));

tasksRouter.get('/tasks/export.csv', (_req, res) => {
  const email = String(_req.user?.email || '').toLowerCase();
  const rows = getDb().prepare('SELECT * FROM tasks WHERE eliminada=0 AND site_code=? ORDER BY fecha_creacion DESC').all(requireSite(_req)).filter(row => canSeeTask(rowToTask(row), email));
  res.type('text/csv').send(toCsv(rows));
});

function getSiteAssistantNames(siteCode) {
  const rows = getDb().prepare(`
    SELECT u.nombre AS name, u.email FROM user_sites us JOIN users u ON u.id=us.user_id
    WHERE us.site_code=? AND us.activo=1 AND u.activo=1 AND lower(COALESCE(us.site_role,'')) LIKE '%asistente%'
    UNION
    SELECT au.nombre AS name, au.email FROM allowed_user_sites aus JOIN allowed_users au ON au.id=aus.allowed_user_id
    WHERE aus.site_code=? AND aus.activo=1 AND au.activo=1 AND lower(COALESCE(aus.site_role,'')) LIKE '%asistente%'
  `).all(siteCode, siteCode);
  return [...new Set(rows.map(row => String(row.name || row.email || '').trim()).filter(Boolean))];
}

function toCsv(rows) {
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  return [headers.join(','), ...rows.map(row => headers.map(key => `"${String(row[key] ?? '').replaceAll('"', '""')}"`).join(','))].join('\n');
}
