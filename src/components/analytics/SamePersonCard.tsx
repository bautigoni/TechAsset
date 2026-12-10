import { useEffect, useState } from 'react';
import { answerPersonDoubt, getPersonDoubts, type DoubtAnswer, type PersonDoubt, type PersonDoubtSide } from '../../services/wrappedApi';
import { formatDate } from '../../utils/formatters';
import { Button } from '../layout/Button';
import { errorMessage } from '../layout/Feedback';

// "¿Son la misma persona?": los nombres se escriben a mano en cada préstamo. Los
// que no se pueden juntar con seguridad se preguntan de a uno; si no hay dudas,
// no aparece nada.
export function SamePersonCard() {
  const [doubts, setDoubts] = useState<PersonDoubt[] | null>(null);
  const [last, setLast] = useState<PersonDoubt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    // Si falla la consulta no se muestra: no es algo que la persona haya pedido.
    getPersonDoubts().then(items => { if (!cancelled) setDoubts(items); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const save = async (doubt: PersonDoubt, answer: DoubtAnswer) => {
    setBusy(true);
    setError('');
    try {
      const items = await answerPersonDoubt(doubt.a.id, doubt.b.id, answer);
      setDoubts(items);
      setLast(answer ? doubt : null);
    } catch (reason) {
      setError(errorMessage(reason, 'No se pudo guardar la respuesta.'));
    } finally {
      setBusy(false);
    }
  };

  const doubt = doubts?.[0];
  if (!doubt && !last) return null;
  return (
    <section className="card same-person" aria-live="polite">
      <div className="card-head">
        <h3>{doubt ? '¿Son la misma persona?' : 'Nombres aclarados'}</h3>
        {doubts && doubts.length > 1 && <span className="muted">Quedan {doubts.length}</span>}
      </div>
      {doubt ? (
        <>
          <div className="same-person-pair">
            <Side side={doubt.a} />
            <Side side={doubt.b} />
          </div>
          <div className="same-person-actions">
            <Button variant="primary" disabled={busy} onClick={() => void save(doubt, 'misma')}>Sí, es la misma</Button>
            <Button disabled={busy} onClick={() => void save(doubt, 'distintas')}>No, son distintas</Button>
            <Button disabled={busy} onClick={() => void save(doubt, 'no_se')}>No sé</Button>
          </div>
        </>
      ) : <p className="muted">No quedan nombres por aclarar. Gracias.</p>}
      {error && <p className="same-person-error" role="alert">{error}</p>}
      {last && !error && (
        <p className="muted same-person-last">
          Anotado: {last.a.name} y {last.b.name}. <button type="button" disabled={busy} onClick={() => void save(last, '')}>Deshacer</button>
        </p>
      )}
    </section>
  );
}

function Side({ side }: { side: PersonDoubtSide }) {
  const details = [side.role, side.course, side.place].filter(Boolean).join(', ');
  return (
    <div className="same-person-side">
      <strong>{side.name}</strong>
      <span>{side.loans ? `${side.loans} ${side.loans === 1 ? 'préstamo' : 'préstamos'}, el último el ${formatDate(side.last, { day: 'numeric', month: 'long' })}` : 'Tiene cuenta, sin préstamos'}</span>
      {details && <span>{details}</span>}
    </div>
  );
}
