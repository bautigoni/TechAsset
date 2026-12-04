import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Base temporal antes de cargar db.js (lee la ruta al importarse).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'techasset-taskdone-'));
process.env.SQLITE_DB_PATH = path.join(dir, 'test.db');
process.env.DATABASE_URL = '';
process.env.DB_DRIVER = 'sqlite';
const { isDoneTaskStateName } = await import('../db.js');

test('columnas que por nombre son de terminadas', () => {
  for (const name of ['Hecha', 'hecho', 'Hechas', 'Terminadas', 'Terminado', 'Finalizada', 'Completadas', 'Cerradas', 'Resuelto', 'Listas', 'Archivadas', 'Archivo', ' TERMINADA ', 'Términada'])
    assert.equal(isDoneTaskStateName(name), true, name);
  for (const name of ['Pendiente', 'En proceso', 'Para terminar', 'Hacer', '', null, undefined, 'Lista de compras'])
    assert.equal(isDoneTaskStateName(name), false, String(name));
});
