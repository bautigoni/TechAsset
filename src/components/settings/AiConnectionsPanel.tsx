import { useEffect, useState } from 'react';
import { Button } from '../layout/Button';
import { SelectField } from '../layout/SelectField';
import { confirmDialog, copyToClipboard, errorMessage, toast } from '../layout/Feedback';
import { createAiToken, getAiConnections, revokeAiConnection, type AiConnection } from '../../services/mcpApi';
import { formatDate } from '../../utils/formatters';

/**
 * Conectar un asistente de IA (Claude, ChatGPT...) con las Tareas TIC, por MCP.
 *
 * La ve cualquiera con sesión: cada uno conecta su propia cuenta y el asistente
 * puede hacer lo mismo que esa persona. No depende del modo consulta, porque no
 * cambia datos de la sede; si el rol es de solo lectura, el asistente solo lee.
 */
export function AiConnectionsPanel() {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [items, setItems] = useState<AiConnection[]>([]);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [access, setAccess] = useState<'write' | 'read'>('write');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError('');
    getAiConnections()
      .then(response => { setUrl(response.url); setItems(response.items); })
      .catch(reason => setError(errorMessage(reason, 'No se pudieron leer las conexiones.')));
  }, [open]);

  const create = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const response = await createAiToken(name, access === 'write');
      setToken(response.token);
      setItems(response.items);
      setName('');
    } catch (reason) {
      toast({ message: errorMessage(reason, 'No se pudo crear el código.'), tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async (item: AiConnection) => {
    const ok = await confirmDialog({
      title: `Desconectar ${item.name}`,
      message: 'Deja de ver tus tareas en el momento. Para volver a usarlo hay que conectarlo de nuevo.',
      confirmLabel: 'Desconectar',
      danger: true
    });
    if (!ok) return;
    try {
      setItems((await revokeAiConnection(item.id)).items);
      toast({ message: `${item.name} quedó desconectado.`, tone: 'ok' });
    } catch (reason) {
      toast({ message: errorMessage(reason, 'No se pudo desconectar.'), tone: 'error' });
    }
  };

  return (
    <section className="card people-roster-panel ai-connect">
      <button type="button" className="people-roster-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <span>
          <strong>Conectar un asistente de IA</strong>
          <small className="muted">Para que Claude, ChatGPT u otro lea, cree y mueva tus Tareas TIC.</small>
        </span>
        <span className="loan-accessories-chevron" aria-hidden="true">⌄</span>
      </button>
      {open && (
        <div className="stack people-roster-body">
          {error && <div className="tool-error">{error}</div>}
          <div>
            <p className="ai-connect-label">Dirección del conector</p>
            <div className="ai-connect-copy">
              <code>{url || 'Cargando…'}</code>
              <Button type="button" disabled={!url} onClick={() => void copyToClipboard(url, 'Dirección copiada.')}>Copiar</Button>
            </div>
          </div>
          <ol className="ai-connect-steps">
            <li>En Claude: Configuración, Conectores, «Agregar conector personalizado». En ChatGPT: Configuración, Aplicaciones y conectores.</li>
            <li>Pegá la dirección y tocá Conectar.</li>
            <li>Entrá con tu cuenta de TechAsset y aceptá.</li>
          </ol>
          <p className="muted text-12">
            El asistente actúa con tu cuenta: ve tus sedes y tus tareas privadas, respeta tu rol y no puede borrar tareas. Lo que cambia queda en el historial con tu nombre.
          </p>

          {items.length > 0 && (
            <div>
              <p className="ai-connect-label">Conectados</p>
              <ul className="ai-connect-list">
                {items.map(item => (
                  <li key={item.id}>
                    <span>
                      <strong>{item.name}</strong>
                      <small className="muted">
                        {item.canWrite ? 'Lee y modifica' : 'Solo lee'}{item.kind === 'personal' ? ' · con código' : ''} · {item.lastUsedAt ? `usado el ${formatDate(item.lastUsedAt)}` : 'sin usar todavía'}
                      </small>
                    </span>
                    <Button className="mini-action-btn" type="button" onClick={() => void disconnect(item)}>Desconectar</Button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <p className="ai-connect-label">Código personal</p>
            <p className="muted text-12">Solo si tu programa pide un token en vez de abrir TechAsset (Claude Code, Cursor, n8n).</p>
            {token ? (
              <>
                <div className="ai-connect-copy">
                  <code>{token}</code>
                  <Button type="button" variant="primary" onClick={() => void copyToClipboard(token, 'Código copiado.')}>Copiar</Button>
                  <Button type="button" onClick={() => setToken('')}>Listo</Button>
                </div>
                <p className="text-12">Guardalo ahora: no se vuelve a mostrar. Es como una contraseña, no lo compartas.</p>
              </>
            ) : (
              <form className="ai-connect-form" onSubmit={event => { event.preventDefault(); void create(); }}>
                <label>Para qué es
                  <input className="input" value={name} maxLength={60} onChange={event => setName(event.target.value)} placeholder="Claude Code de mi notebook" />
                </label>
                <label>Qué puede hacer
                  <SelectField value={access} onChange={value => setAccess(value as 'write' | 'read')} options={[{ value: 'write', label: 'Leer y modificar' }, { value: 'read', label: 'Solo leer' }]} />
                </label>
                <Button type="submit" disabled={busy}>{busy ? 'Creando…' : 'Crear código'}</Button>
              </form>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
