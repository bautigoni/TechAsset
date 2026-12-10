import type { CSSProperties, ReactNode } from 'react';
import type { PersonWrapped, SiteWrapped, WrappedData } from '../../services/wrappedApi';
import type { Art, Tone } from './WrappedBackground';
import { number, plural, loans, times, percent, dayName, peakOf, hourRange, comparison } from './wrappedText';

// El guion del Wrapped: qué pantallas hay y qué dice cada una. Un dato que no
// alcanza para una pantalla se saltea, así nunca queda una vacía.

export interface Slide { key: string; tone: Tone; art: Art; body: ReactNode }

const TONES: Tone[] = ['violeta', 'fuego', 'coral', 'lima'];
const ARTS: Art[] = ['arcs', 'rings', 'blobs', 'fan', 'portal'];

export function buildSlides(data: WrappedData): Slide[] {
  if (!data.total) return [];
  const slides: Array<Pick<Slide, 'key' | 'body'>> = [];
  const add: Add = (key, body) => slides.push({ key, body });
  if (data.kind === 'colegio') siteScript(data, add);
  else personScript(data, add);
  // Cada pantalla cambia de dibujo y de colores; la última vuelve al globo de la portada.
  return slides.map((slide, index) => ({ ...slide, tone: TONES[index % TONES.length], art: index === slides.length - 1 ? 'globe' : ARTS[index % ARTS.length] }));
}

type Add = (key: string, body: ReactNode) => void;

// ---------- Piezas de una pantalla ----------

export const order = (value: number) => ({ '--i': value }) as CSSProperties;

export function Kicker({ children }: { children: ReactNode }) {
  return <p className="wr-kicker wr-in">{children}</p>;
}

export function Title({ children, at = 1 }: { children: ReactNode; at?: number }) {
  return <p className={`wr-title wr-in ${typeof children === 'string' && children.length > 22 ? 'is-long' : ''}`} style={order(at)} role="heading" aria-level={2}>{children}</p>;
}

export function Text({ children, at = 3 }: { children: ReactNode; at?: number }) {
  return <p className="wr-text wr-in" style={order(at)}>{children}</p>;
}

/** Cifra grande con la receta `number-pop-in`. */
function Big({ value }: { value: number | string }) {
  const text = typeof value === 'number' ? value.toLocaleString('es-AR') : value;
  return (
    <p className="wr-big wr-in" style={order(1)} aria-label={text}>
      <span className="t-digit-group is-animating" aria-hidden="true">
        {[...text].map((char, position) => <span key={position} className="t-digit" data-stagger={Math.min(3, position)}>{char}</span>)}
      </span>
    </p>
  );
}

type Row = { label: string; detail: string };

function Rows({ items, title, from = 5 }: { items: Array<Row | false | null | undefined>; title?: string; from?: number }) {
  const shown = items.filter((item): item is Row => Boolean(item));
  if (!shown.length) return null;
  return (
    <>
      {title && <p className="wr-rows-title wr-in" style={order(from)}>{title}</p>}
      <ul className="wr-rows">
        {shown.map((item, position) => (
          <li key={item.label} className="wr-in" style={order(from + position + (title ? 1 : 0))}><span>{item.label}</span><b>{item.detail}</b></li>
        ))}
      </ul>
    </>
  );
}

function HourChart({ hours }: { hours: WrappedData['hours'] }) {
  const max = Math.max(1, ...hours.map(item => item.value));
  return (
    <div className="wr-hours wr-in" style={order(3)} role="img" aria-label={`Movimiento por hora: ${hours.filter(item => item.value).map(item => `${item.hour} h, ${item.value}`).join('; ')}`}>
      {hours.map(item => (
        <span key={item.hour} className={item.value === max ? 'is-peak' : ''}>
          <i style={{ '--v': item.value / max } as CSSProperties} />
          <em>{item.hour}</em>
        </span>
      ))}
    </div>
  );
}

const ranked = (items: Array<{ name?: string; label?: string; value: number }>) =>
  items.map((item, position) => ({ label: `${position + 2}. ${item.name ?? item.label}`, detail: number(item.value) }));
const spaced = (text: string) => (text ? ` ${text}` : '');
// El resumen trae cinco de cada cosa; en una pantalla entran tres.
const three = <Item,>(items: Item[]) => items.slice(0, 3);

// ---------- El colegio ----------

function siteScript(data: SiteWrapped, add: Add) {
  const [star, ...runners] = three(data.topPeople);
  const [device, ...otherDevices] = three(data.topDevices);
  const [type] = data.types;
  const [role] = data.roles;
  const [course] = data.courses;
  const [operator, ...otherOperators] = three(data.operators);
  const peak = peakOf(data);
  const { problems } = data;

  add('total', (
    <>
      <Kicker>{data.site} · {data.label}</Kicker>
      <Big value={data.total} />
      <Title at={2}>{data.total === 1 ? 'préstamo' : 'préstamos'}</Title>
      <Text at={4}>{plural(data.devices, 'equipo', 'equipos')} en {plural(data.activeDays, 'día', 'días')} de movimiento.{spaced(comparison(data.total, data.previous))}</Text>
    </>
  ));

  if (star) add('star', (
    <>
      <Kicker>La persona que más pidió</Kicker>
      <Title>{star.name}</Title>
      <Text>
        {loans(star.value)}{star.role ? `, ${star.role.toLowerCase()}` : ''}.{star.favorite ? ` Su favorito: ${star.favorite.label}, ${times(star.favorite.value)}.` : ''}
      </Text>
      <Rows items={ranked(runners)} />
    </>
  ));

  if (role) add('role', (
    <>
      <Kicker>El rol que más pidió</Kicker>
      <Title>{role.label}</Title>
      <Text>{loans(role.value)}.{course && course.value > 1 ? ` Y el curso que más usó equipos: ${course.label}, con ${course.value}.` : ''}</Text>
      {data.places.length > 1 && <Rows title="Adónde fueron a parar" items={three(data.places).map(place => ({ label: place.label, detail: number(place.value) }))} />}
    </>
  ));

  add('device', (
    <>
      <Kicker>El equipo que no paró</Kicker>
      <Title>{device.name}</Title>
      <Text>
        Salió {times(device.value)}{device.people > 1 ? ` y pasó por ${device.people} personas` : ''}.{device.hours >= 24 ? ` Estuvo afuera ${number(device.hours)} horas.` : ''}
      </Text>
      <Rows items={ranked(otherDevices)} />
    </>
  ));

  if (data.types.length > 1) add('type', (
    <>
      <Kicker>El tipo más pedido</Kicker>
      <Title>{type.label}</Title>
      <Text>{percent(type.value / data.total)} de todo lo que salió.</Text>
      <Rows items={data.types.slice(1).map(item => ({ label: item.label, detail: number(item.value) }))} />
    </>
  ));

  if (peak.value > 1) add('hour', (
    <>
      <Kicker>La hora pico</Kicker>
      <Big value={hourRange(peak.hour)} />
      {data.weekdays[0] && <Text at={2}>Y el día con más pedidos: los {data.weekdays[0].label}.</Text>}
      <HourChart hours={data.hours} />
    </>
  ));

  if (data.recordDay && data.recordDay.value > 2) add('record', (
    <>
      <Kicker>El día récord</Kicker>
      <Title>{dayName(data.recordDay.date)}</Title>
      <Text>{loans(data.recordDay.value)} en un solo día.</Text>
    </>
  ));

  if (data.longest) add('longest', (
    <>
      <Kicker>El préstamo más largo</Kicker>
      <Big value={plural(data.longest.days, 'día', 'días')} />
      <Text>{data.longest.name}{data.longest.person ? `, con ${data.longest.person}` : ''}. Pero volvió.</Text>
    </>
  ));

  const troubles: Array<Row | false | null> = [
    problems.overnight > 0 && { label: 'No volvieron en el día', detail: number(problems.overnight) },
    problems.stillOut > 0 && { label: 'Siguen afuera', detail: number(problems.stillOut) },
    problems.missingParts > 0 && { label: 'Volvieron sin un accesorio', detail: number(problems.missingParts) },
    problems.faulty > 0 && { label: 'Volvieron con una falla', detail: number(problems.faulty) },
    problems.tickets > 0 && { label: 'Tickets de soporte', detail: `${problems.tickets}, ${problems.ticketsSolved} resueltos` },
    problems.worstDevice && { label: 'El que más soporte pidió', detail: problems.worstDevice.name }
  ];
  add('problems', troubles.some(Boolean) ? (
    <>
      <Kicker>No todo fue perfecto</Kicker>
      <Title>Los dolores de cabeza</Title>
      <Rows items={troubles} from={3} />
    </>
  ) : (
    <>
      <Kicker>Dolores de cabeza</Kicker>
      <Title>Ninguno</Title>
      <Text>Todo volvió en el día y sin fallas. Increíble.</Text>
    </>
  ));

  if (operator) add('team', (
    <>
      <Kicker>El equipo TIC</Kicker>
      <Title>{operator.label}</Title>
      <Text>{plural(operator.value, 'entrega o devolución', 'entregas y devoluciones')}: más que nadie. Gracias.</Text>
      <Rows items={[
        ...ranked(otherOperators),
        data.tasksDone > 0 && { label: 'Tareas terminadas entre todos', detail: number(data.tasksDone) },
        data.photoPasses > 0 && { label: 'Cartelitos entregados', detail: number(data.photoPasses) }
      ]} />
    </>
  ));

  add('end', (
    <>
      <Kicker>{data.site} · {data.label}</Kicker>
      <Title>{loans(data.total)}</Title>
      <Rows from={3} items={[
        star && { label: 'Quien más pidió', detail: star.name },
        { label: 'Equipo estrella', detail: device.name },
        type && { label: 'Tipo favorito', detail: type.label },
        peak.value > 1 && { label: 'Hora pico', detail: hourRange(peak.hour) }
      ]} />
    </>
  ));
}

// ---------- Una persona ----------

function personScript(data: PersonWrapped, add: Add) {
  // El propio habla de vos; el de otra persona, de ella.
  const say = (you: string, other: string) => (data.isYou ? you : other);
  const { borrowed, attended } = data;
  const [device, ...otherDevices] = three(data.topDevices);
  const [customer, ...otherCustomers] = three(attended.customers);
  const peak = peakOf(data);
  const award = awardFor(data, peak.hour);
  const when = data.period === 'trimestre' ? say('tus últimos 3 meses', 'sus últimos 3 meses') : `${say('tu', 'su')} ${data.label.toLowerCase()}`;

  add('hello', (
    <>
      <Kicker>{data.site}</Kicker>
      <Title>{data.name}</Title>
      <Text>{data.period === 'trimestre' ? 'Así fueron' : 'Así fue'} {when} con los equipos.</Text>
    </>
  ));

  if (attended.total) add('attended', (
    <>
      <Kicker>{say('Pasaron por tus manos', 'Pasaron por sus manos')}</Kicker>
      <Big value={attended.total} />
      <Title at={2}>{attended.total === 1 ? 'entrega o devolución' : 'entregas y devoluciones'}</Title>
      <Text at={4}>
        El {percent(attended.share)} de todo lo que se movió.{attended.of > 1 ? (attended.position === 1 ? ' Nadie hizo más.' : ` Puesto ${attended.position} de ${attended.of} en el equipo.`) : ''}
      </Text>
    </>
  ));

  if (customer && customer.value > 1) add('customer', (
    <>
      <Kicker>{say('A quien más le prestaste', 'A quien más le prestó')}</Kicker>
      <Title>{customer.label}</Title>
      <Text>{times(customer.value)}. Ya se saludan por el nombre.</Text>
      <Rows items={ranked(otherCustomers)} />
    </>
  ));

  // A quien atiende y pidió una sola vez no le suma nada.
  if (borrowed.total > 1 || (borrowed.total && !attended.total)) add('borrowed', (
    <>
      <Kicker>{say('Pediste prestado', 'Pidió prestado')}</Kicker>
      <Big value={times(borrowed.total)} />
      <Text>
        {borrowed.of > 1 && borrowed.position <= 10 ? (borrowed.position === 1 ? `Más que nadie, entre ${borrowed.of} personas.` : `Puesto ${borrowed.position} entre ${borrowed.of} personas.`) : plural(borrowed.devices, 'equipo distinto', 'equipos distintos') + '.'}{spaced(comparison(borrowed.total, borrowed.previous))}
      </Text>
    </>
  ));

  if (device && device.value > 1) add('device', (
    <>
      <Kicker>{say('Tu equipo de siempre', 'Su equipo de siempre')}</Kicker>
      <Title>{device.name}</Title>
      <Text>{say('Te lo llevaste', 'Se lo llevó')} {times(device.value)}{device.hours >= 24 ? `: ${number(device.hours)} horas en total` : ''}.</Text>
      <Rows items={ranked(otherDevices)} />
    </>
  ));

  if (peak.value > 1) add('hour', (
    <>
      <Kicker>{say('Tu hora pico', 'Su hora pico')}</Kicker>
      <Big value={hourRange(peak.hour)} />
      {data.weekdays[0] && <Text at={2}>Sobre todo los {data.weekdays[0].label}.</Text>}
      <HourChart hours={data.hours} />
    </>
  ));

  if (data.recordDay && data.recordDay.value > 2) add('record', (
    <>
      <Kicker>{say('Tu día récord', 'Su día récord')}</Kicker>
      <Title>{dayName(data.recordDay.date)}</Title>
      <Text>{data.attends ? `${number(data.recordDay.value)} entregas y devoluciones` : loans(data.recordDay.value)} en un solo día.</Text>
    </>
  ));

  const late: Array<Row | false | null> = [
    data.overnight > 0 && { label: 'No volvieron en el día', detail: number(data.overnight) },
    data.longest && { label: 'El más largo', detail: `${data.longest.name}, ${plural(data.longest.days, 'día', 'días')}` },
    data.stillOut > 0 && { label: say('Todavía tenés', 'Todavía tiene'), detail: plural(data.stillOut, 'equipo', 'equipos') }
  ];
  if (late.some(Boolean)) add('late', (
    <>
      <Kicker>Sin rencores</Kicker>
      <Title>{say('Se te hizo tarde', 'Se le hizo tarde')}</Title>
      <Rows items={late} from={3} />
    </>
  ));

  const extras: Array<Row | false> = [
    data.tasksDone > 0 && { label: 'Tareas terminadas', detail: number(data.tasksDone) },
    data.ticketsSolved > 0 && { label: 'Tickets resueltos', detail: number(data.ticketsSolved) },
    data.photoPasses > 0 && { label: 'Cartelitos entregados', detail: number(data.photoPasses) }
  ];
  if (extras.some(Boolean)) add('extras', (
    <>
      <Kicker>No todo es prestar</Kicker>
      <Title>Y además</Title>
      <Rows items={extras} from={3} />
    </>
  ));

  add('award', (
    <>
      <Kicker>{say('Tu premio', 'Su premio')}</Kicker>
      <Title>{award.title}</Title>
      <Text>{award.reason}</Text>
    </>
  ));

  add('end', (
    <>
      <Kicker>{data.site} · {data.label}</Kicker>
      <Title>{data.name}</Title>
      <Rows from={3} items={[
        attended.total > 0 && { label: 'Entregas y devoluciones', detail: number(attended.total) },
        borrowed.total > 0 && { label: 'Pedidos', detail: number(borrowed.total) },
        device && device.value > 1 && { label: 'Equipo de siempre', detail: device.name },
        peak.value > 1 && { label: 'Hora pico', detail: hourRange(peak.hour) },
        { label: 'Premio', detail: award.title }
      ]} />
    </>
  ));
}

// El premio: lo más llamativo que tenga, de lo más difícil a lo más común.
function awardFor(data: PersonWrapped, peakHour: number): { title: string; reason: string } {
  const { borrowed, attended } = data;
  const favorite = data.topDevices[0];
  if (attended.of > 1 && attended.position === 1) return { title: 'El alma del mostrador', reason: `${percent(attended.share)} de las entregas y devoluciones.` };
  if (borrowed.of > 2 && borrowed.position === 1) return { title: 'Número uno', reason: 'Nadie pidió más equipos en todo el colegio.' };
  if (data.tasksDone >= 10) return { title: 'Máquina de tareas', reason: `${number(data.tasksDone)} terminadas.` };
  if (favorite && favorite.value >= 4 && favorite.value / borrowed.total >= 0.5) return { title: 'Fidelidad total', reason: `${favorite.name}, ${times(favorite.value)}. El resto, ni mirarlos.` };
  if (borrowed.devices >= 8) return { title: 'Espíritu explorador', reason: `${borrowed.devices} equipos distintos.` };
  if (borrowed.total >= 5 && !data.overnight && !data.stillOut) return { title: 'Reloj suizo', reason: `${loans(borrowed.total)} y todos volvieron en el día.` };
  if (peakHour <= 8) return { title: 'Primera hora', reason: 'El día todavía no arrancó y ya hay movimiento.' };
  if (peakHour >= 15) return { title: 'Última hora', reason: 'Cuando los demás ya se van.' };
  return { title: 'Parte del equipo', reason: 'Cada movimiento cuenta.' };
}
