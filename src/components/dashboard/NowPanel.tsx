import { useEffect, useState } from 'react';
import type { AgendaItem, TaskItem } from '../../types';
import { minutesFromTime } from '../../utils/dates';
import { getRecessSchedules } from '../../services/schedulesApi';
import { DailyHandoffChat } from './DailyHandoffChat';

function todayIso() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function normalize(value?: string) {
  return String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function todayName() {
  return ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'][new Date().getDay()];
}

function isAgendaToday(item: AgendaItem) {
  if (item.fecha) return item.fecha === todayIso();
  return normalize(item.dia) === todayName();
}

function isOpenAgenda(item: AgendaItem) {
  return item.estado !== 'Realizado' && item.estado !== 'Cancelado';
}

function isPendingAgenda(item: AgendaItem) {
  return item.estado === 'Pendiente';
}

// Misma regla que `isDoneTaskStateName` del server: una columna "Terminadas"
// sin tildar como final no cuenta como abierta.
const DONE_STATE = /^(hech[oa]s?|terminad[oa]s?|finalizad[oa]s?|completad[oa]s?|cerrad[oa]s?|resuelt[oa]s?|list[oa]s?|archivad[oa]s?|archivo)$/;

function isOpenTask(item: TaskItem) {
  return !item.done && !DONE_STATE.test(normalize(item.estado).trim());
}

const DAY = 24 * 60 * 60 * 1000;
// Sin vencimiento ni movimiento en este tiempo, una tarea deja de competir
// por "prioritaria" (sigue en Tareas, pero no tapa a las que están vivas).
const STALE_AFTER_DAYS = 45;

function priorityRank(task: TaskItem) {
  const value = normalize(task.prioridad);
  return value === 'urgente' || value === 'alta' ? 0 : value === 'baja' ? 2 : 1;
}

function lastTouched(task: TaskItem) {
  const time = new Date(task.ultimaModificacion || task.fechaCreacion || 0).getTime();
  return Number.isFinite(time) ? time : 0;
}

function isStale(task: TaskItem, now: number) {
  return !task.fechaVencimiento && now - lastTouched(task) > STALE_AFTER_DAYS * DAY;
}

// Orden: vivas antes que olvidadas; después urgencia; después lo que vence
// antes (lo vencido primero); a igualdad, la que se movió más recientemente.
function compareTasks(a: TaskItem, b: TaskItem, now: number) {
  const stale = Number(isStale(a, now)) - Number(isStale(b, now));
  if (stale) return stale;
  const priority = priorityRank(a) - priorityRank(b);
  if (priority) return priority;
  const dueA = a.fechaVencimiento ? new Date(`${a.fechaVencimiento}T00:00:00`).getTime() : Number.MAX_SAFE_INTEGER;
  const dueB = b.fechaVencimiento ? new Date(`${b.fechaVencimiento}T00:00:00`).getTime() : Number.MAX_SAFE_INTEGER;
  if (dueA !== dueB) return dueA - dueB;
  return lastTouched(b) - lastTouched(a);
}

export function NowPanel({ agenda, tasks, operator, consultationMode = false, onAgenda, onTasks, onOpenTask }: {
  agenda: AgendaItem[];
  tasks: TaskItem[];
  operator: string;
  consultationMode?: boolean;
  onAgenda: () => void;
  onTasks: () => void;
  onOpenTask?: (task: TaskItem) => void;
}) {
  // Primero las tuyas: la más urgente asignada a vos gana sobre la más urgente
  // del equipo. Si no tenés ninguna abierta, cae a la del equipo.
  const isMine = (task: TaskItem) => {
    const name = String(operator || '').trim().toLowerCase();
    if (!name) return false;
    return String(task.responsable || '').toLowerCase().includes(name)
      || (task.responsables || []).some(item => String(item || '').toLowerCase().includes(name));
  };
  const [activeRecess, setActiveRecess] = useState<Array<{ groupName: string; label: string; startTime: string; endTime: string }>>([]);
  useEffect(() => { getRecessSchedules().then(response => setActiveRecess(response.active || [])).catch(() => setActiveRecess([])); }, []);
  const nowMinutes = new Date().getHours() * 60 + new Date().getMinutes();
  const validAgenda = agenda.filter(item => isOpenAgenda(item) && item.estado !== 'Faltaron equipos');
  const agendaToday = validAgenda.filter(item => isAgendaToday(item));
  const pendingTodayCount = agenda.filter(item => isAgendaToday(item) && isPendingAgenda(item)).length;
  const pendingTasks = tasks.filter(isOpenTask).length;
  const today = todayIso();
  const currentAgenda = agendaToday.find(item => minutesFromTime(item.desde) <= nowMinutes && minutesFromTime(item.hasta) >= nowMinutes && (item.estado === 'Entregado' || item.estado === 'Pendiente'));
  const nextToday = agendaToday
    .filter(item => minutesFromTime(item.desde) > nowMinutes && item.estado === 'Pendiente')
    .sort((a, b) => minutesFromTime(a.desde) - minutesFromTime(b.desde))[0];
  const futureAgenda = validAgenda
    .filter(item => !isAgendaToday(item) && (item.fecha ? item.fecha >= today : true) && item.estado === 'Pendiente')
    .sort((a, b) => String(a.fecha || '9999-12-31').localeCompare(String(b.fecha || '9999-12-31')) || weekdayRank(a.dia) - weekdayRank(b.dia) || minutesFromTime(a.desde) - minutesFromTime(b.desde))[0];
  const nextAgenda = currentAgenda || nextToday || futureAgenda;
  const nowMs = Date.now();
  const byPriority = (a: TaskItem, b: TaskItem) => compareTasks(a, b, nowMs);
  const openTasks = tasks.filter(isOpenTask);
  const mine = openTasks.filter(task => isMine(task) && !isStale(task, nowMs)).sort(byPriority);
  // Hasta dos tareas tuyas que estén vivas. Si no tenés ninguna, caen las más
  // urgentes del equipo; si tampoco hay, el chat se queda con todo el ancho.
  const topTasks = (mine.length ? mine : [...openTasks].sort(byPriority)).slice(0, 2);

  return (
    <section className="card panel-ahora">
      <div className="card-head">
        <div>
          <h3>Ahora</h3>
          <p className="muted">Traspaso del día y tu tarea prioritaria</p>
        </div>
        <div className="head-actions">
          <button className="btn btn-secondary mini-action-btn" type="button" onClick={onAgenda}>Ver Agenda</button>
          <button className="btn btn-secondary mini-action-btn" type="button" onClick={onTasks}>Ver Tareas</button>
        </div>
      </div>
      <div className={`ahora-split ${topTasks.length ? '' : 'is-solo'}`}>
        <DailyHandoffChat operator={operator} consultationMode={consultationMode} />

        {topTasks.length > 0 && (
          <div className="ahora-task">
            <div className="handoff-chat-head">
              <strong>{topTasks.length > 1 ? 'Tus tareas prioritarias' : 'Tu tarea prioritaria'}</strong>
              {activeRecess.length > 0 && <span className="muted">Recreo hasta {activeRecess.map(item => item.endTime).join(' · ')}</span>}
            </div>
            {topTasks.map(task => (
              <button
                key={task.id}
                type="button"
                className={`ahora-task-card prioridad-${String(task.prioridad || '').toLowerCase()}`}
                onClick={() => onOpenTask ? onOpenTask(task) : onTasks()}
              >
                <span className="ahora-task-flag">{task.prioridad || 'Sin prioridad'}{isMine(task) ? ' · asignada a vos' : ''}</span>
                <strong>{task.titulo}</strong>
                <span className="ahora-task-meta">
                  {[task.estado, task.responsable, task.fechaVencimiento ? `vence ${task.fechaVencimiento}` : ''].filter(Boolean).join(' · ')}
                </span>
              </button>
            ))}
            <div className="ahora-agenda-line">
              {nextAgenda
                ? <>{currentAgenda ? 'En curso' : `Próxima ${nextAgenda.desde}`} · {nextAgenda.curso || nextAgenda.actividad}</>
                : pendingTodayCount ? `${pendingTodayCount} pendiente${pendingTodayCount === 1 ? '' : 's'} en agenda hoy` : 'Sin próximas actividades'}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function weekdayRank(day?: string) {
  const order = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
  const today = new Date().getDay();
  const idx = order.indexOf(normalize(day));
  return idx < 0 ? 99 : (idx - today + 7) % 7;
}
