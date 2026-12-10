import { apiGet, apiSend } from './apiClient';
import type { AnalyticsRow } from './analyticsApi';

// Datos del Wrapped (server/services/wrapped.service.js).

export type WrappedPeriod = 'anio' | 'trimestre' | 'mes';

interface WrappedBase {
  period: WrappedPeriod;
  label: string;
  from: string;
  /** El primer instante que ya no entra. */
  to: string;
  /** Nombre de la sede. */
  site: string;
  total: number;
  types: AnalyticsRow[];
  topDevices: Array<{ tag: string; name: string; value: number; people: number; hours: number }>;
  hours: Array<{ hour: number; value: number }>;
  weekdays: AnalyticsRow[];
  recordDay: { date: string; value: number } | null;
  longest: { name: string; tag: string; person: string; days: number } | null;
  tasksDone: number;
  photoPasses: number;
}

type Previous = { total: number; label: string } | null;

/** El de todo un colegio. */
export interface SiteWrapped extends WrappedBase {
  kind: 'colegio';
  previous: Previous;
  people: number;
  devices: number;
  activeDays: number;
  topPeople: Array<{ name: string; value: number; role: string; favorite: AnalyticsRow | null }>;
  roles: AnalyticsRow[];
  places: AnalyticsRow[];
  courses: AnalyticsRow[];
  operators: AnalyticsRow[];
  problems: {
    overnight: number; stillOut: number; faulty: number; missingParts: number;
    tickets: number; ticketsSolved: number; worstDevice: { name: string; value: number } | null;
  };
}

/** El de una persona: lo que pidió y, si es del equipo TIC, lo que atendió. */
export interface PersonWrapped extends WrappedBase {
  kind: 'persona';
  name: string;
  isYou: boolean;
  borrowed: { total: number; previous: Previous; devices: number; position: number; of: number };
  attended: { total: number; share: number; position: number; of: number; customers: AnalyticsRow[] };
  /** true = hizo más entregas que pedidos (de ahí salen la hora pico y el día récord). */
  attends: boolean;
  overnight: number;
  stillOut: number;
  ticketsSolved: number;
}

export type WrappedData = SiteWrapped | PersonWrapped;

/** who: 'yo', 'colegio' o la clave de una persona (getWrappedPeople). */
export const getWrapped = (who: string, period: WrappedPeriod) =>
  apiGet<{ ok: true; wrapped: WrappedData }>(`/api/wrapped?quien=${encodeURIComponent(who)}&periodo=${period}`).then(response => response.wrapped);

export const getWrappedPeople = (period: WrappedPeriod) =>
  apiGet<{ ok: true; items: Array<{ key: string; name: string; value: number }> }>(`/api/wrapped/personas?periodo=${period}`).then(response => response.items);

// ── ¿Son la misma persona? ──────────────────────────────────────────────

export interface PersonDoubtSide { id: string; name: string; account: boolean; loans: number; last: string; role: string; place: string; course: string }
export interface PersonDoubt { a: PersonDoubtSide; b: PersonDoubtSide }
/** '' borra la respuesta (Deshacer). */
export type DoubtAnswer = 'misma' | 'distintas' | 'no_se' | '';

export const getPersonDoubts = () =>
  apiGet<{ ok: true; items: PersonDoubt[] }>('/api/wrapped/dudas').then(response => response.items);

export const answerPersonDoubt = (a: string, b: string, respuesta: DoubtAnswer) =>
  apiSend<{ ok: true; items: PersonDoubt[] }>('/api/wrapped/dudas', 'POST', { a, b, respuesta }).then(response => response.items);
