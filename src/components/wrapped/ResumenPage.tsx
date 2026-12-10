import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import type { PersonWrapped, SiteWrapped, WrappedData } from '../../services/wrappedApi';
import { prefetchView } from '../../utils/lazyView';
import { Button } from '../layout/Button';
import { SkeletonView } from '../layout/Skeleton';
import { PERIODS, useWrappedSource, type WrappedScope, type WrappedTarget } from './useWrappedSource';
import { comparison, dayName, number, percent, plural } from './wrappedText';

// Resumen: los mismos datos del Wrapped como informe, todo en una página y sin
// animaciones. Uno por colegio y uno por persona.

const SCOPES: Array<{ key: WrappedScope; label: string }> = [
  { key: 'colegio', label: 'El colegio' },
  { key: 'yo', label: 'El mío' },
  { key: 'persona', label: 'Otra persona' }
];

type Line = { label: string; detail?: string; value: ReactNode };
type Lines = Array<Line | false | null | undefined | 0>;

export function ResumenPage({ initial, canSeeOthers, siteName, onPresentation }: {
  initial: WrappedTarget;
  /** Con acceso a Analítica: además del propio, el del colegio y el de cualquiera. */
  canSeeOthers: boolean;
  siteName: string;
  onPresentation: (target: WrappedTarget) => void;
}) {
  const [chosenScope, setScope] = useState<WrappedScope>(initial.scope);
  const scope = canSeeOthers ? chosenScope : 'yo';
  const { target, data, loading, error, retry, period, setPeriod, people, matches, query, setQuery, person, setPerson, who } = useWrappedSource(scope, initial);

  // La presentación, ya bajada: al tocar el botón abre en el momento.
  useEffect(() => prefetchView('wrapped'), []);

  const title = scope === 'colegio' ? `Resumen de ${siteName}` : scope === 'yo' ? 'Tu resumen' : person ? `Resumen de ${person.name}` : 'Resumen de una persona';
  const empty = data && !data.total;
  return (
    <section className="view active resumen-view">
      <header className="rs-head">
        <div className="rs-title">
          <h2>{title}</h2>
          <p>{data ? dates(data) : ' '}</p>
        </div>
        {data && !empty && <Button onClick={() => onPresentation(target)}>Ver como presentación</Button>}
      </header>

      <div className="rs-filters">
        {canSeeOthers && <Choice label="De quién" options={SCOPES} value={scope} onChange={setScope} />}
        <Choice label="Período" options={PERIODS} value={period} onChange={setPeriod} />
      </div>

      {scope === 'persona' && (
        <div className="card rs-people">
          <input className="input" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Buscar una persona" aria-label="Buscar una persona" autoComplete="off" />
          <div className="rs-matches" role="group" aria-label="Personas">
            {matches.slice(0, 8).map(item => (
              <button key={item.key} type="button" aria-pressed={person?.key === item.key} onClick={() => setPerson(item)}>{item.name}</button>
            ))}
            {people && !matches.length && <p className="muted">Nadie con ese nombre en este período.</p>}
          </div>
        </div>
      )}

      {error ? (
        <div className="card rs-message" role="alert"><p>{error}</p><Button onClick={retry}>Reintentar</Button></div>
      ) : !who ? (
        <div className="card rs-message"><p>Elegí a una persona para ver su resumen.</p></div>
      ) : !data ? (
        <SkeletonView />
      ) : empty ? (
        <div className="card rs-message"><p>No hay movimientos registrados en este período.</p></div>
      ) : (
        <div className={`rs-sheet ${loading ? 'is-loading' : ''}`} aria-busy={loading}>
          {data.kind === 'colegio' ? <SiteReport data={data} /> : <PersonReport data={data} />}
        </div>
      )}
    </section>
  );
}

// ---------- El colegio ----------

function SiteReport({ data }: { data: SiteWrapped }) {
  const { problems } = data;
  return (
    <>
      <Figures items={[
        { label: 'Préstamos', value: number(data.total), detail: comparison(data.total, data.previous) },
        { label: 'Equipos prestados', value: number(data.devices) },
        { label: 'Personas que pidieron', value: number(data.people) },
        { label: 'Días con movimiento', value: number(data.activeDays), detail: data.recordDay ? `Máximo: ${number(data.recordDay.value)}, el ${dayName(data.recordDay.date).replace(',', '')}` : '' }
      ]} />
      <div className="rs-blocks">
        <Block title="Equipos más prestados" unit="Préstamos" items={deviceLines(data)} />
        <Block title="Quiénes más pidieron" unit="Préstamos" items={data.topPeople.map(item => ({ label: item.name, detail: item.role, value: number(item.value) }))} />
        <Block title="Tipo de equipo" unit="Préstamos" items={shareLines(data.types, data.total)} />
        <Block title="Préstamos por hora"><Hours data={data} /></Block>
        <Block title="Días de la semana" unit="Préstamos" items={weekdayLines(data)} />
        <Block title="Rol" unit="Préstamos" items={shareLines(data.roles, data.total)} />
        <Block title="Lugar" unit="Préstamos" items={shareLines(data.places, data.total)} />
        <Block title="Curso" unit="Préstamos" items={shareLines(data.courses, data.total)} />
        <Block title="Equipo TIC" unit="Entregas y devoluciones" items={data.operators.map(item => ({ label: item.label, value: number(item.value) }))} />
        <Block title="Otros trabajos del equipo TIC" items={[
          data.tasksDone > 0 && { label: 'Tareas terminadas', value: number(data.tasksDone) },
          problems.tickets > 0 && { label: 'Tickets de soporte', detail: `${number(problems.ticketsSolved)} resueltos`, value: number(problems.tickets) },
          data.photoPasses > 0 && { label: 'Cartelitos entregados', value: number(data.photoPasses) }
        ]} />
        <Block title="Incidencias" empty="Sin incidencias registradas." items={[
          problems.overnight > 0 && { label: 'Equipos devueltos otro día', value: number(problems.overnight) },
          problems.stillOut > 0 && { label: 'Equipos sin devolver', value: number(problems.stillOut) },
          problems.faulty > 0 && { label: 'Devueltos con una falla', value: number(problems.faulty) },
          problems.missingParts > 0 && { label: 'Devueltos sin un accesorio', value: number(problems.missingParts) },
          data.longest && { label: 'Préstamo más largo', detail: [data.longest.name, data.longest.person].filter(Boolean).join(', '), value: plural(data.longest.days, 'día', 'días') },
          problems.worstDevice && { label: 'Equipo con más tickets', detail: problems.worstDevice.name, value: number(problems.worstDevice.value) }
        ]} />
      </div>
    </>
  );
}

// ---------- Una persona ----------

function PersonReport({ data }: { data: PersonWrapped }) {
  const { borrowed, attended } = data;
  const unit = data.attends ? 'Entregas y devoluciones' : 'Préstamos';
  const place = (rank: { position: number; of: number }) => (rank.of > 1 && rank.position ? `Puesto ${rank.position} de ${rank.of}` : '');
  return (
    <>
      <Figures items={[
        borrowed.total > 0 && { label: 'Préstamos pedidos', value: number(borrowed.total), detail: comparison(borrowed.total, borrowed.previous) || place(borrowed) },
        borrowed.total > 0 && { label: 'Equipos distintos', value: number(borrowed.devices) },
        attended.total > 0 && { label: 'Entregas y devoluciones', value: number(attended.total), detail: `${percent(attended.share)} del total. ${place(attended)}`.trim() },
        data.tasksDone > 0 && { label: 'Tareas terminadas', value: number(data.tasksDone) },
        data.ticketsSolved > 0 && { label: 'Tickets resueltos', value: number(data.ticketsSolved) },
        data.photoPasses > 0 && { label: 'Cartelitos entregados', value: number(data.photoPasses) }
      ]} />
      <div className="rs-blocks">
        <Block title="Equipos que más pidió" unit="Préstamos" items={deviceLines(data)} />
        <Block title="Tipo de equipo" unit="Préstamos" items={shareLines(data.types, borrowed.total)} />
        <Block title="Personas a las que más prestó" unit="Préstamos" items={attended.customers.map(item => ({ label: item.label, value: number(item.value) }))} />
        {data.weekdays.length > 0 && <Block title={`${unit} por hora`}><Hours data={data} /></Block>}
        <Block title="Días de la semana" unit={unit} items={weekdayLines(data)} />
        <Block title="Devoluciones" items={[
          data.overnight > 0 && { label: 'Equipos devueltos otro día', value: number(data.overnight) },
          data.longest && { label: 'Préstamo más largo', detail: data.longest.name, value: plural(data.longest.days, 'día', 'días') },
          data.stillOut > 0 && { label: 'Equipos sin devolver', value: number(data.stillOut) }
        ]} />
      </div>
    </>
  );
}

// ---------- Piezas ----------

function Choice<Key extends string>({ label, options, value, onChange }: { label: string; options: Array<{ key: Key; label: string }>; value: Key; onChange: (key: Key) => void }) {
  return (
    <div className="rs-choice" role="group" aria-label={label}>
      {options.map(option => (
        <button key={option.key} type="button" aria-pressed={value === option.key} onClick={() => onChange(option.key)}>{option.label}</button>
      ))}
    </div>
  );
}

function Figures({ items }: { items: Lines }) {
  return (
    <dl className="rs-figures">
      {real(items).map(item => (
        <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd>{item.detail && <dd className="rs-detail">{item.detail}</dd>}</div>
      ))}
    </dl>
  );
}

/** Un bloque sin datos no se dibuja, salvo que tenga algo para decir (`empty`). */
function Block({ title, unit, items = [], empty, children }: { title: string; unit?: string; items?: Lines; empty?: string; children?: ReactNode }) {
  const lines = real(items);
  if (!lines.length && !empty && !children) return null;
  return (
    <section className="rs-block">
      <div className="rs-block-head"><h3>{title}</h3>{unit && <span>{unit}</span>}</div>
      {children || (lines.length ? (
        <ul>
          {lines.map(line => (
            <li key={`${line.label}-${line.detail || ''}`}><span>{line.label}{line.detail && <small>{line.detail}</small>}</span><b>{line.value}</b></li>
          ))}
        </ul>
      ) : <p className="muted">{empty}</p>)}
    </section>
  );
}

function Hours({ data }: { data: WrappedData }) {
  const max = Math.max(1, ...data.hours.map(item => item.value));
  return (
    <div className="rs-hours" role="img" aria-label={data.hours.filter(item => item.value).map(item => `${item.hour} h: ${item.value}`).join('; ')}>
      {data.hours.map(item => (
        <span key={item.hour}>
          <em>{item.value || ''}</em>
          <i style={{ '--v': item.value / max } as CSSProperties} />
          <small>{item.hour}</small>
        </span>
      ))}
    </div>
  );
}

const real = (items: Lines) => items.filter(Boolean) as Line[];
const deviceLines = (data: WrappedData): Lines => data.topDevices.map(item => ({ label: item.name, detail: item.name === item.tag ? '' : item.tag, value: number(item.value) }));
const WEEK = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados', 'domingos'];
const weekdayLines = (data: WrappedData): Lines => [...data.weekdays].sort((a, b) => WEEK.indexOf(a.label) - WEEK.indexOf(b.label)).map(item => ({ label: item.label.charAt(0).toUpperCase() + item.label.slice(1), value: number(item.value) }));
const shareLines = (items: Array<{ label: string; value: number }>, total: number): Lines => items.map(item => ({ label: item.label, detail: `${percent(item.value / total)} del total`, value: number(item.value) }));

const DATE = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Argentina/Buenos_Aires' });
function dates(data: WrappedData) {
  const from = DATE.format(new Date(data.from));
  // "to" es el primer instante que ya no entra.
  const to = DATE.format(new Date(new Date(data.to).getTime() - 1));
  const year = / de [0-9]{4}$/;
  // El año se dice una sola vez si es el mismo.
  return `Del ${from.match(year)?.[0] === to.match(year)?.[0] ? from.replace(year, '') : from} al ${to}`;
}
