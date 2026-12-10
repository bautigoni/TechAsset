import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2, Pause, Play, Volume2, VolumeX, X } from 'lucide-react';
import { PERIODS, useWrappedSource, type WrappedScope, type WrappedTarget } from './useWrappedSource';
import { Text, Title, buildSlides, order, type Slide } from './wrappedSlides';
import { WrappedBackground } from './WrappedBackground';
import { startWrappedMusic, type WrappedMusic } from './wrappedMusic';

// Wrapped: el Resumen en pantallas de a una, con música ("Ver como presentación").
// Es una vista más de la app (no una ventana encima):
// /sede/<sede>/wrapped el propio, /sede/<sede>/wrapped/colegio el del colegio.

const SCOPES: Array<{ key: WrappedScope; label: string }> = [
  { key: 'yo', label: 'El tuyo' },
  { key: 'colegio', label: 'El colegio' },
  { key: 'persona', label: 'Otra persona' }
];
const EMPTY: Record<WrappedScope, string> = {
  yo: 'Todavía no hay nada a tu nombre en este período. Probá con otro.',
  colegio: 'Todavía no hay préstamos en este período. Probá con otro.',
  persona: 'No hay nada de esa persona en este período.'
};
const MUTED_KEY = 'techasset_wrapped_muted';

// La dirección dice cuál se está viendo, y Atrás vuelve a donde se estaba.
function useWrappedUrl(scope: WrappedScope, onBack: () => void) {
  const backRef = useRef(onBack);
  backRef.current = onBack;
  useEffect(() => {
    const match = window.location.pathname.match(/^\/sede\/[^/]+/i);
    if (!match) return;
    const next = `${match[0]}/wrapped${scope === 'colegio' ? '/colegio' : ''}`;
    if (window.location.pathname === next) return;
    const inside = /\/wrapped(\/|$)/i.test(window.location.pathname);
    window.history[inside ? 'replaceState' : 'pushState'](null, '', next);
  }, [scope]);
  useEffect(() => {
    const onPop = () => { if (!/\/wrapped(\/|$)/i.test(window.location.pathname)) backRef.current(); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
}

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const readMuted = () => { try { return localStorage.getItem(MUTED_KEY) === '1'; } catch { return false; } };

export function WrappedPage({ initial, canSeeOthers, siteName, onClose, onBack }: {
  initial: WrappedTarget;
  /** Con acceso a Analítica: además del propio, el del colegio y el de cualquiera. */
  canSeeOthers: boolean;
  siteName: string;
  /** Al cerrar o al terminar: se sigue en el Resumen de lo mismo. */
  onClose: (target: WrappedTarget) => void;
  /** El Atrás del navegador: a donde se estaba. */
  onBack: (target: WrappedTarget) => void;
}) {
  const [chosenScope, setScope] = useState<WrappedScope>(initial.scope);
  const scope = canSeeOthers ? chosenScope : 'yo';
  const source = useWrappedSource(scope, initial);
  const { who, error, retry, period, setPeriod, people, query, setQuery, person, setPerson } = source;
  const data = source.loading ? null : source.data;
  const matches = source.matches.slice(0, 4);
  // -1 = la portada, donde se elige el período. Arranca con un click: es lo que
  // piden los navegadores para poder poner música.
  const [index, setIndex] = useState(-1);
  const [previous, setPrevious] = useState<{ slide: Slide; forward: boolean } | null>(null);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(readMuted);
  const [fullscreen, setFullscreen] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const musicRef = useRef<WrappedMusic | null>(null);
  const [auto] = useState(() => !prefersReducedMotion());

  const close = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    onClose(source.target);
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useWrappedUrl(scope, () => onBack(source.target));

  // Quien no tiene nada a su nombre empieza por el del colegio (una sola vez: después elige).
  const orSite = useRef(Boolean(initial.orSite));
  useEffect(() => {
    if (!data) return;
    if (orSite.current && canSeeOthers && scope === 'yo' && !data.total) setScope('colegio');
    orSite.current = false;
  }, [canSeeOthers, data, scope]);

  const slides = useMemo(() => (data ? buildSlides(data) : []), [data]);
  const last = slides.length - 1;
  const slide = index >= 0 ? slides[index] : null;
  const playing = Boolean(slide);

  const stopMusic = useCallback(() => {
    musicRef.current?.stop();
    musicRef.current = null;
  }, []);
  useEffect(() => stopMusic, [stopMusic]);

  const go = useCallback((next: number) => {
    // Después de la última, el Resumen completo.
    if (last >= 0 && next > last) { closeRef.current(); return; }
    if (next < 0 || next === index) return;
    if (slides[index]) setPrevious({ slide: slides[index], forward: next > index });
    setIndex(next);
  }, [index, last, slides]);

  const start = () => {
    stopMusic();
    musicRef.current = startWrappedMusic(muted);
    setPaused(false);
    setPrevious(null);
    setIndex(0);
    // Para que las flechas anden sin tener que clickear antes.
    stageRef.current?.focus({ preventScroll: true });
  };
  const toggleMuted = () => {
    const next = !muted;
    setMuted(next);
    musicRef.current?.setMuted(next);
    try { localStorage.setItem(MUTED_KEY, next ? '1' : '0'); } catch { /* sin storage: vale para esta vez */ }
  };
  const pulse = useCallback(() => musicRef.current?.pulse() || 0, []);
  const togglePaused = useCallback(() => setPaused(value => !value), []);

  // La música se frena con la pausa y con la pestaña oculta.
  useEffect(() => {
    const sync = () => musicRef.current?.setPaused(paused || document.hidden);
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, [paused, playing]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable=true], .modal, .assistant-panel')) return;
      if (event.key === 'Escape') { if (!document.fullscreenElement) closeRef.current(); return; }
      if (!playing) return;
      if (event.key === 'ArrowRight') go(index + 1);
      else if (event.key === 'ArrowLeft') go(index - 1);
      // En un botón enfocado el espacio es del botón.
      else if (event.key === ' ' && !target?.closest('button')) { event.preventDefault(); togglePaused(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, index, playing, togglePaused]);

  // Alto: lo que queda de la ventana entre la barra y el espacio que la app
  // reserva abajo (navegación del celular), para que entre sin scrollear.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const fit = () => {
      const top = stage.getBoundingClientRect().top + window.scrollY;
      let below = 0;
      for (let node = stage.parentElement; node; node = node.parentElement) below += parseFloat(getComputedStyle(node).paddingBottom) || 0;
      stage.style.setProperty('--wr-height', `${Math.floor(Math.max(440, window.innerHeight - top - below))}px`);
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  useEffect(() => {
    const sync = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen().catch(() => undefined);
  };
  const tone = slide?.tone || 'violeta';
  return (
    <section className="view active wrapped-view">
      <div className={`wr-stage wr-${tone}`} ref={stageRef} tabIndex={-1} role="region" aria-label="Wrapped">
        <WrappedBackground art={slide?.art || 'globe'} tone={tone} pulse={pulse} />
        {previous && (
          <div key={`out-${previous.slide.key}`} className={`wr-panel wr-${previous.slide.tone} is-out`} aria-hidden="true"><div className="wr-body is-still">{previous.slide.body}</div></div>
        )}
        {slide ? (
          <div
            key={slide.key}
            className={`wr-panel wr-${slide.tone} ${previous ? (previous.forward ? 'is-next' : 'is-prev') : ''}`}
            onAnimationEnd={event => { if (event.target === event.currentTarget) setPrevious(null); }}
          >
            <div className="wr-body" aria-live="polite">{slide.body}</div>
          </div>
        ) : (
          <div className="wr-panel">
            <div className="wr-body">
              <Title at={0}>{scope === 'yo' ? 'Tu Wrapped' : scope === 'colegio' ? `El Wrapped de ${siteName}` : '¿De quién?'}</Title>
              {!canSeeOthers && <Text at={1}>Tu resumen en {siteName}: lo que hiciste, tu equipo de siempre y tu premio.</Text>}
              {canSeeOthers && (
                <div className="wr-periods wr-in" style={order(2)} role="group" aria-label="De quién">
                  {SCOPES.map(item => (
                    <button key={item.key} type="button" className="wr-period" aria-pressed={scope === item.key} onClick={() => setScope(item.key)}>{item.label}</button>
                  ))}
                </div>
              )}
              {scope === 'persona' && (
                <div className="wr-people">
                  <input className="wr-search" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Buscar una persona" aria-label="Buscar una persona" autoComplete="off" />
                  <div className="wr-matches" role="group" aria-label="Personas">
                    {matches.map(item => (
                      <button key={item.key} type="button" className="wr-period" aria-pressed={person?.key === item.key} onClick={() => setPerson(item)}><span>{item.name}</span></button>
                    ))}
                    {people && !matches.length && <p className="wr-note">Nadie con ese nombre en este período.</p>}
                  </div>
                </div>
              )}
              <div className="wr-periods wr-in" style={order(3)} role="group" aria-label="Período">
                {PERIODS.map(item => (
                  <button key={item.key} type="button" className="wr-period" aria-pressed={period === item.key} onClick={() => setPeriod(item.key)}>{item.label}</button>
                ))}
              </div>
              <div className="wr-actions wr-in" style={order(4)}>
                {error
                  ? <button type="button" className="wr-button" onClick={retry}>Reintentar</button>
                  : <button type="button" className="wr-button" disabled={!slides.length} onClick={start}>{who && !data ? 'Preparando…' : 'Empezar'}</button>}
                <button type="button" className="wr-button is-quiet" onClick={close}>Ver el resumen</button>
                {/* Con alto reservado: al cargar no se mueve nada. */}
                <p className="wr-note" role="status">
                  {error || (!who ? 'Elegí a alguien para armar su Wrapped.' : data && !slides.length ? EMPTY[scope] : person && scope === 'persona' ? `El Wrapped de ${person.name}. Tiene música.` : 'Tiene música: se apaga con el parlante.')}
                </p>
              </div>
            </div>
          </div>
        )}

        {playing && (
          <>
            <button type="button" className="wr-tap wr-tap-prev" aria-label="Anterior" disabled={index === 0} onClick={() => go(index - 1)} />
            <button type="button" className="wr-tap wr-tap-next" aria-label={index < last ? 'Siguiente' : 'Ver el resumen'} onClick={() => go(index + 1)} />
          </>
        )}

        <div className="wr-top">
          <div className="wr-progress" aria-hidden="true">
            {playing && slides.map((item, position) => (
              <span key={item.key}>
                <i
                  key={position === index ? 'now' : 'idle'}
                  className={position < index || (position === index && !auto) ? 'is-full' : position === index ? 'is-running' : ''}
                  style={paused ? { animationPlayState: 'paused' } : undefined}
                  onAnimationEnd={() => go(index + 1)}
                />
              </span>
            ))}
          </div>
          <div className="wr-controls">
            {playing && <span className="wr-count">{index + 1} de {slides.length}</span>}
            {playing && auto && (
              <button type="button" onClick={togglePaused} aria-label={paused ? 'Seguir' : 'Pausar'}>{paused ? <Play size={18} /> : <Pause size={18} />}</button>
            )}
            <button type="button" onClick={toggleMuted} aria-label={muted ? 'Poner la música' : 'Silenciar la música'} aria-pressed={muted}>{muted ? <VolumeX size={18} /> : <Volume2 size={18} />}</button>
            {document.fullscreenEnabled && (
              <button type="button" onClick={toggleFullscreen} aria-label={fullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}>{fullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}</button>
            )}
            <button type="button" onClick={close} aria-label="Cerrar"><X size={18} /></button>
          </div>
        </div>

        {playing && index === last && (
          <div className="wr-end">
            <button type="button" className="wr-button" onClick={close}>Ver el resumen</button>
            <button type="button" className="wr-button is-quiet" onClick={start}>Ver de nuevo</button>
          </div>
        )}
      </div>
    </section>
  );
}
