import type { WrappedData } from '../../services/wrappedApi';

// Cómo se dicen los números, en el Resumen y en el Wrapped.

export const number = (value: number) => value.toLocaleString('es-AR');
export const plural = (value: number, one: string, many: string) => `${number(value)} ${value === 1 ? one : many}`;
export const loans = (value: number) => plural(value, 'préstamo', 'préstamos');
export const times = (value: number) => plural(value, 'vez', 'veces');
export const percent = (share: number) => `${Math.max(1, Math.round(share * 100))}%`;
const DAY = new Intl.DateTimeFormat('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
export const dayName = (date: string) => DAY.format(new Date(`${date}T12:00:00Z`));
export const peakOf = (data: WrappedData) => data.hours.reduce((best, item) => (item.value > best.value ? item : best), data.hours[0]);
export const hourRange = (hour: number) => `${hour} a ${hour + 1} h`;

export function comparison(total: number, previous: { total: number; label: string } | null) {
  // Con una base muy chica el porcentaje asusta más de lo que informa.
  if (!previous || previous.total < 10) return '';
  const change = Math.round(((total - previous.total) / previous.total) * 100);
  if (Math.abs(change) < 3) return `Casi igual que en ${previous.label}.`;
  if (change > 150) return `En ${previous.label} habían sido ${number(previous.total)}.`;
  return `${Math.abs(change)}% ${change > 0 ? 'más' : 'menos'} que en ${previous.label}.`;
}
