import { useEffect, useMemo, useState } from 'react';
import { getWrapped, getWrappedPeople, type WrappedData, type WrappedPeriod } from '../../services/wrappedApi';
import { errorMessage } from '../layout/Feedback';

// De quién, de cuándo y los datos: lo comparten el Resumen (ResumenPage) y su
// versión en pantallas (WrappedPage).

export const PERIODS: Array<{ key: WrappedPeriod; label: string }> = [
  { key: 'anio', label: 'Año' },
  { key: 'trimestre', label: '3 meses' },
  { key: 'mes', label: 'Este mes' }
];
export type WrappedScope = 'yo' | 'colegio' | 'persona';
export type WrappedPerson = { key: string; name: string; value: number };
/** Qué se está viendo: pasa del Resumen a la presentación y vuelve. */
export interface WrappedTarget { scope: WrappedScope; period?: WrappedPeriod; person?: WrappedPerson | null; /** Sin nada propio, el del colegio. */ orSite?: boolean }

const plain = (value: string) => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

export function useWrappedSource(scope: WrappedScope, initial: WrappedTarget) {
  const [people, setPeople] = useState<WrappedPerson[] | null>(null);
  const [person, setPerson] = useState<WrappedPerson | null>(initial.person || null);
  const [query, setQuery] = useState('');
  const [period, setPeriod] = useState<WrappedPeriod>(initial.period || 'anio');
  const [data, setData] = useState<WrappedData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  const who = scope === 'persona' ? person?.key || '' : scope;
  useEffect(() => {
    let cancelled = false;
    setError('');
    setLoading(Boolean(who));
    if (!who) { setData(null); return; }
    getWrapped(who, period)
      .then(result => { if (!cancelled) setData(result); })
      .catch(reason => { if (!cancelled) { setData(null); setError(errorMessage(reason, 'No se pudo armar el resumen.')); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [who, period, attempt]);

  // La lista de gente del período. Si la persona elegida no tuvo nada en el
  // período nuevo, se vuelve a elegir.
  useEffect(() => {
    if (scope !== 'persona') return;
    let cancelled = false;
    getWrappedPeople(period)
      .then(items => {
        if (cancelled) return;
        setPeople(items);
        setPerson(current => items.find(item => item.key === current?.key) || null);
      })
      .catch(reason => { if (!cancelled) setError(errorMessage(reason, 'No se pudo traer la lista de personas.')); });
    return () => { cancelled = true; };
  }, [scope, period, attempt]);

  const matches = useMemo(() => {
    const words = plain(query).split(/\s+/).filter(Boolean);
    return (people || []).filter(item => words.every(word => plain(item.name).includes(word)));
  }, [people, query]);

  const target: WrappedTarget = { scope, period, person };
  return { target, who, data, loading, error, retry: () => setAttempt(value => value + 1), period, setPeriod, people, matches, query, setQuery, person, setPerson };
}
