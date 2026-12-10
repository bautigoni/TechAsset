// Las dos pantallas del conector MCP que se ven fuera de la app: el permiso y los
// errores. Van armadas en el server (sin JS) para que un asistente las abra rápido
// y nada externo se cargue en la pantalla donde se da el permiso.

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

const layout = (title, body) => `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)} · TechAsset</title>
<link rel="icon" href="/favicon.png">
<style>
  :root { color-scheme: dark light; --bg: #09101d; --card: #0f1b36; --line: #2c3d5f; --text: #e8eefb; --muted: #99a9c6; --accent: #3b82f6; }
  @media (prefers-color-scheme: light) { :root { --bg: #eef4ff; --card: #fff; --line: #c7d5ee; --text: #10203a; --muted: #60728f; --accent: #2563eb; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: 24px 16px; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: 100%; max-width: 440px; padding: 28px; border: 1px solid var(--line); border-radius: 16px; background: var(--card); overflow-wrap: anywhere; }
  h1 { margin: 0 0 8px; font-size: 22px; line-height: 1.25; }
  p { margin: 0 0 16px; color: var(--muted); }
  b { color: var(--text); font-weight: 600; }
  ul { margin: 0 0 16px; padding-left: 20px; }
  li { margin-bottom: 6px; }
  label { display: flex; gap: 12px; align-items: flex-start; margin-bottom: 20px; padding: 14px; border: 1px solid var(--line); border-radius: 12px; cursor: pointer; }
  input[type=checkbox] { flex: none; width: 20px; height: 20px; margin: 2px 0 0; accent-color: var(--accent); }
  small { display: block; color: var(--muted); font-size: 14px; }
  .actions { display: flex; flex-wrap: wrap; gap: 10px; }
  button { flex: 1 1 140px; min-height: 46px; padding: 0 18px; border: 1px solid var(--line); border-radius: 12px; background: transparent; color: var(--text); font: inherit; font-weight: 600; cursor: pointer; white-space: nowrap; }
  button.primary { border-color: var(--accent); background: var(--accent); color: #fff; }
  button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .foot { margin: 18px 0 0; font-size: 14px; }
</style>
</head>
<body><main>${body}</main></body>
</html>`;

export function messagePage(title, text) {
  return layout(title, `<h1>${escapeHtml(title)}</h1><p style="margin:0">${escapeHtml(text)}</p>`);
}

export function consentPage({ client, params, redirectHost, user, sites, csrf }) {
  const hidden = Object.entries({ ...params, csrf }).map(([key, value]) => `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(value)}">`).join('');
  return layout('Conectar un asistente', `
<h1>¿Conectar ${escapeHtml(client.name)} con tus tareas?</h1>
<p>Entrás como <b>${escapeHtml(user.nombre || user.email)}</b> (${escapeHtml(user.email)}).</p>
<ul>
  <li>Va a leer las Tareas TIC que ves vos en ${escapeHtml(sites.map(site => site.siteCode).join(', '))}, incluidas tus tareas privadas.</li>
  <li>No puede borrar tareas ni ver otras secciones de TechAsset.</li>
</ul>
<form method="post" action="/oauth/authorize">
  ${hidden}
  <label><input type="checkbox" name="escribir" value="1" checked><span>Puede crear y modificar tareas<small>Si lo sacás, solo las lee.</small></span></label>
  <div class="actions">
    <button type="submit" name="decision" value="deny">Cancelar</button>
    <button type="submit" name="decision" value="allow" class="primary">Conectar</button>
  </div>
</form>
<p class="foot">Al aceptar volvés a <b>${escapeHtml(redirectHost)}</b>. Si no empezaste vos esta conexión, cancelá. La podés cortar cuando quieras desde Configuración.</p>`);
}
