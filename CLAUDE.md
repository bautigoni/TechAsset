# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Comandos

```bash
npm install              # primera vez
npm run db:init          # seedea la base (SQLite local o Postgres via DATABASE_URL)
npm run dev              # backend (8000) + Vite (5173) en paralelo
npm run server           # solo backend
npm run build            # tsc -b && vite build (verificación principal antes de mergear)
npm run start            # producción local (sirve dist/ desde Express en 8000)
npm run preview          # vite preview de dist/
npm test                 # tests de integración (node:test) en server/tests/, base SQLite temporal
npm run release:broadcast -- --version=vX.Y.Z --title="..." --file=./release-notes.md
npm run release:broadcast:dry -- --version=vX.Y.Z ...  # simula sin enviar
node scripts/dev/pedidos.mjs                           # Pedidos de cambios pendientes (ver sección)
```

`npm run build` debe pasar antes de cerrar cualquier cambio. `npm test` también (por ahora cubre Pedidos de cambios). Los tests montan `server/app.js` (la app sin `listen`); `server/index.js` solo arranca base, workers y puerto.

Node: producción (VM) corre **Node 20**; `engines.node` acepta 20 a 26. `better-sqlite3` está fijado en **12.9.0** exacto: es la última versión con binario precompilado para Node 20 en Linux (la VM tiene 1 GB de RAM y compilarlo ahí es arriesgado) y para Node 24 en Windows. No subirlo sin chequear los binarios de la release. Con npm 11, si `better-sqlite3` no carga localmente, correr `npx prebuild-install` dentro de `node_modules/better-sqlite3` (npm ya no ejecuta los scripts de instalación por defecto). El Dockerfile usa `node:22-bookworm-slim` (no Alpine — `better-sqlite3` necesita glibc).

## Arquitectura — Postgres con adaptador SQLite-like

La regla más importante de este repo: **la base es la fuente de verdad**. Google Sheets / CSV publicado se usan **solo para importación manual** de inventario, nunca para sincronización viva. Prestar/devolver no escribe en planillas. Si Google falla, la app sigue funcionando.

- Frontend: React 19 + Vite 6 + TypeScript en `src/`. PWA instalable (`public/manifest.webmanifest` + `public/sw.js`).
- Backend: Express en `server/`.
- Base: el driver se elige por env en `server/db.js` → `server/pg-sync.js`:
  - `DATABASE_URL` seteada → Postgres real (driver `pg` ya en deps).
  - Si no, fallback a **SQLite** vía `better-sqlite3` en `./data/techasset.db`.
  - El adaptador `pg-sync.js` expone la misma API que `better-sqlite3` (`prepare`, `run`, `get`, `all`, `transaction`, named params `@id`), así que el código de routes no cambia entre drivers.
- En producción Express sirve `dist/` y la API en el mismo `:8000`. En desarrollo Vite proxea `/api/*` y `/sheet.csv` al backend (ver `vite.config.ts`).
- Volumen persistente: `./data/` (db SQLite, cache CSV, `tmp/`, uploads). En Postgres el volumen es externo (gestionado por el deploy).
- Migración: `server/migrate_to_postgres.cjs` (script standalone, se corre una vez para migrar de SQLite → Postgres).

## Multi-sede

Todo dato operativo (dispositivos, préstamos, tareas, agenda, aulas, inventario maker, etc.) está particionado por `site_code` (ej. `NFPT`, `NFND`). **NFPT y NFND nunca cruzan datos.** Identidad de dispositivo: `site_code + etiqueta`.

- Sede activa del usuario: cookie de sesión + `siteContext.service.js`. Helpers `requireSite(req)`, `isSuperadmin(req.user)`, `isSiteManager(req, siteCode)`.
- Componentes que dependen de la sede leen `activeSite` desde props (ej. `ClassroomStatusPage` muestra el plano real solo en `NFPT` y un placeholder "Próximamente" en `NFND`).
- Roles: `Superadmin` (toda la app) > `Jefe TIC` (su sede) > asistentes y consulta. Tabla `allowed_users` + `allowed_user_sites` define el acceso. Estado de un usuario: `Pendiente | Activo | Rechazado | Inactivo`. Borrado de usuarios = soft delete (`activo=0`, `deleted_at`, `deleted_by`); no se borra historial.

## Auth y mails

- Login por mail autorizado + contraseña (o Google). El alta es por código de invitación.
- `server/routes/auth.routes.js`:
  - `POST /api/auth/register` → canjea la invitación, crea `allowed_users`, dispara `notifyRegistration` (no bloqueante).
  - `POST /api/auth/login` → mismo mensaje para mail inexistente y contraseña errónea (no revela qué mails tienen cuenta); el estado Pendiente/Rechazado se informa recién con la contraseña correcta. Límite de intentos fallidos en memoria (8 por IP+mail, 100 por IP, ventana 15 min).
  - Cuentas sin contraseña (allowlist viejo) **no** se reclaman con la primera contraseña tipeada: se les manda un link de un solo uso (`password_tokens`, hash SHA-256, vence en 1 h). `POST /api/auth/password/request` ("olvidé mi contraseña", respuesta idéntica exista o no la cuenta) y `POST /api/auth/password/confirm`. El link abre `/login?password=<token>`.
- Seguridad de la API (`server/index.js`): `/uploads/<categoría>/<SEDE>/...` exige sesión con acceso a esa sede (solo `site-logos` es público); CORS solo para orígenes propios; `trust proxy` loopback (Caddy local); el `operator`/`operador` de cualquier escritura se pisa con el usuario de la sesión; `requireModuleEditor` (en `siteContext.service.js`) exige `canEditModule` por prefijo de ruta para los routers viejos. `PATCH /settings/mail` es solo superadmin; enviar credenciales 365, solo admin de sede.
- Frontend: la sede activa es **por pestaña** (`src/services/activeSite.ts`, memoria + sessionStorage); un 401 fuera de `/api/auth` dispara `techasset:session-expired` y la app vuelve al login.
- `server/routes/sites.routes.js` `POST /api/allowed-users/:id/:action` (`approve|reject|deactivate|delete`) dispara `notifyAllowedUserAction`.
- Mail bot: `server/services/mail.service.js` (`sendMail`) + plantillas card-style en `server/services/mailTemplates.js` (`buildRegistrationUserMail`, `buildRegistrationAdminMail`, `buildUserApprovedMail`, `buildUserRejectedMail`, `buildUserDeactivatedMail`).
- Variables `.env` que controlan envíos:
  - `APP_BASE_URL` (fallback `http://127.0.0.1:8000`) — usado para el botón "Revisar solicitud" → `{APP_BASE_URL}/sede/{site_code}/configuracion/usuarios`.
  - `SUPERADMIN_EMAILS` (CSV).
  - `SMTP_*`, `MAIL_FROM`, `MODO_PRUEBA`. Si `MODO_PRUEBA=true` se loguea en consola pero **no se envía**. Si SMTP está incompleto o falla, el flujo (registro/aprobación) **no se rompe**.
- Settings de mail también editables vía UI (`PATCH /api/settings/mail`) y persisten en SQLite (`app_settings` table) sobreescribiendo los valores de `.env`.

## Dispositivos / inventario

- `server/services/deviceInventory.service.js` arma el inventario desde la base (`local_devices` + `local_states`, sin los `hidden_devices`). Caché en memoria por sede (60 s) que se invalida en cada escritura de equipos/préstamos (las rutas llaman `invalidateDeviceInventoryCache` y además hay un hook global en `server/index.js`); `getInventoryVersion` sirve de clave para cachés derivadas (la vida útil de `GET /api/devices`). Si agregás una escritura que cambia equipos por fuera de esas rutas, invalidá.
- Merge de estado (`mergeStateOverrides`): cuando la planilla dice `Prestado | No encontrada | Fuera de servicio` y `local_states` dice `Disponible | Devuelto | vacío`, **gana la planilla** salvo que el local tenga `updated_at` con menos de 90 segundos (ventana para tolerar sync en curso). Esto evita que filas viejas de `local_states` pisen ediciones manuales en la hoja.
- Importación CSV: Borrar dispositivo = ocultar (`activo=0`, `deleted_at`). Reimportar el mismo `site_code+etiqueta` lo reactiva (`activo=1`, `deleted_at=NULL`). No hay blacklist permanente.
- Alias operativo: `Filtro + Numero Operativo` (ej. `Touch 34`). Función central `getOperationalAlias` en `src/utils/classifyDevice.ts`. Se autonumeran los `PLANI` que no tengan número (estable por etiqueta) en `withOperationalAliases` desde `useDevices`.
- Búsqueda flexible (`src/utils/normalizeSearch.ts`): debe encontrar `touch 34`, `touch34`, `34touch`, `D1436`, `plani 5`, `planificación 5`, etc. — usa `normalizeAlias`, `flexibleDeviceKey`, `parseOperationalAlias`. Si tocás esto, mantener todos los formatos.
- Tabla en `data/techasset.db`. Endpoint `POST /api/devices/sync-from-sheet` borra entradas triviales (`Disponible/Devuelto/vacío`) de `local_states` para forzar a la planilla como fuente; útil cuando se acumulan restos de pruebas.

## Estado de aulas (planos)

`src/components/classrooms/`:
- `ClassroomStatusPage.tsx` orquesta selector de pisos + modal de aula (`ClassroomInfoPanel`). Filtra por sede activa: NFPT muestra los modelos reales, NFND muestra placeholder "Próximamente".
- Modelos SVG en `models/`: `PrimerPisoModel.jsx` (planta baja real), `FloorMapPrimerPiso.jsx` (1er piso real, exporta `default` + `ROOMS`), `SecondFloorModel` (2do piso). `PrimerPisoModel.jsx` es el barrel que expone `PrimerPisoModel`, `FirstFloorModel`, `SecondFloorModel` y `ALL_FLOOR_ROOMS`.
- Convención de IDs por piso para que no colisionen entre plantas: `room_*` (planta baja), `pp_*` (1er piso), `p2_*` (2do piso).
- Equipamiento por aula es array dinámico (`equipment_json` en `classrooms`). Estados válidos: `OK | Con falla | No tiene | En reparación | Sin revisar`. `'No encontrado'` está deprecado; al leer se migra a `'Con falla'` (`migrateLegacyClassroomData` corre una vez al startup).
- Modal usa el wrapper `.modal` global (centrado, scroll interno, bloquea scroll de fondo con `body.modal-open`, cierra con backdrop / X / Escape).

## Tareas TIC

- Tabla `tasks` con columnas extra: `responsables_json` (array `["Bauti","Equi"]`), `turno`. `responsable` (string) se mantiene por compatibilidad: `"Ambos"` cuando hay dos. Asignar a ambos asistentes guarda en ambos.
- Subtareas: tabla `task_items`, endpoints `GET/POST/PATCH/DELETE /api/tasks/:id/items`. Cada cambio queda en `task_history`.
- Edición de tareas: `TaskModal` se abre tanto para crear como para editar (recibe `initial`). Tareas acepta `openTaskId` para abrir una apenas llega (lo usa la tarjeta del Inicio).
- Terminada = columna con `is_done` **o** con nombre de terminada ("Hecha", "Terminadas", "Finalizado", "Archivo"...): `isDoneTaskStateName` en `server/db.js` y la misma regex en `dashboard/NowPanel.tsx`.
- "Tu tarea prioritaria" del Inicio (`NowPanel`): solo abiertas; primero las tuyas que estén vivas; orden: no olvidadas (sin vencimiento y sin movimiento en 45 días van al final), Urgente/Alta > Media > Baja, vencimiento más cercano, movida más recientemente. Tocarla abre la tarea.
- Deshacer con Rehacer: `undoableToast({ message, undo, redo })` en `layout/Feedback.tsx` (Deshacer → "Rehacer" → Deshacer, sin límite). Lo usan mover una tarea entre columnas, quitar una subtarea y borrar equipos (uno o en lote). Toda acción nueva con Deshacer va por ahí.
- Notas internas tipo chat / Traspaso TIC: `internal_notes` table + `/api/internal-notes` CRUD. Renderizado en la tab "Traspaso TIC" dentro de `TasksPage`.

- Toda la lógica vive en `server/services/tasks.service.js` (permisos de privadas, historial, avisos, alta duplicada); `tasks.routes.js` y el conector MCP solo la llaman. Una regla nueva va ahí, no en la ruta.

### Conector MCP (asistentes de IA)

- `POST /mcp`: servidor MCP sin estado (`@modelcontextprotocol/sdk`), un servidor por pedido. Herramientas en `server/services/mcp/tools.js`: `contexto_tareas`, `listar_tareas`, `ver_tarea`, `crear_tarea`, `editar_tarea`, `comentar_tarea`, `agregar_subtarea`, `editar_subtarea`. **No hay borrar, a propósito.**
- Dos maneras de conectarse (`server/services/mcp/auth.service.js`): OAuth con PKCE y registro dinámico (`/.well-known/*`, `/oauth/*` en `server/routes/mcp.routes.js`, pantalla de permiso en `mcp/pages.js`) o un código personal de Configuración → "Conectar un asistente de IA". En la base solo quedan hashes (`mcp_clients`, `mcp_connections`).
- Los permisos se leen en cada llamada de la cuenta de la persona (sede, rol, privadas): desactivarla o desconectar el asistente corta en el momento. El token MCP no sirve para `/api`.
- Sin sesión, `/oauth/authorize` manda a `/login?next=…`; `next` solo acepta `/oauth/authorize?…` (App, LoginPage y Google). El SW no toca `/oauth`, `/mcp` ni `/.well-known`.
- La pantalla de permiso necesita `Referrer-Policy: same-origin`: con `no-referrer` el navegador manda `Origin: null` y se rechaza.

## Resumen y Wrapped

- Hay uno por persona y uno por colegio (sede), con los mismos datos en dos vistas (`src/components/wrapped/`, comparten `useWrappedSource.ts` y `wrappedText.ts`): `resumen` (`ResumenPage`, informe formal; desde Analítica o al salir de la presentación) y `wrapped` (`WrappedPage`, pantallas animadas con música, lo que se ve primero: menú lateral "Resumen" y cuenta → "Tu resumen" abren el propio, la tarjeta del Dashboard el del colegio; al terminar o cerrar vuelve al Resumen de lo mismo). El propio lo ve cualquiera; el del colegio y el de otra persona, quien ve Analítica.
- `GET /api/wrapped?quien=yo|colegio|<clave>&periodo=anio|trimestre|mes` y `GET /api/wrapped/personas` (`server/services/wrapped.service.js`), en hora argentina. En enero y febrero "año" es el que terminó. Las tareas privadas no se cuentan nunca.
- Quién es quién: `wrappedPeople.service.js` une los nombres escritos a mano entre sí y con las cuentas de la sede (claves `u:<id>` / `n:<nombre>`).
- Se junta solo lo claro (mismo nombre en otro orden, "Ana Pérez"/"Ana María Pérez", "Micaela"/"Micaela física") y solo si no hay otra persona con la que confundirse. Lo parecido se pregunta en Analítica (`SamePersonCard`, `GET/POST /api/wrapped/dudas`, tabla `person_matches` por sede); un nombre que puede ser de varias personas no entra en los rankings hasta que alguien lo aclare.
- Pantallas: `wrappedSlides.tsx`; fondo animado con WebGL (`WrappedBackground.tsx`: seis dibujos y cuatro paletas, pulsa con la música; sin WebGL queda el fijo de `wrapped.css`); música generada con Web Audio (`wrappedMusic.ts`). Con `prefers-reduced-motion` no anima ni avanza solo.

## Próxima agenda

Se calcula en el front (`NowPanel.tsx` del dashboard y `AgendaPage.tsx`, no hay endpoint): actividad en curso (Entregado/Pendiente y horario actual entre `desde`/`hasta`), si no la próxima del día, si no la próxima de la semana. Cancelado/Realizado nunca aparecen como próxima.

Ojo con el orden de rutas en Express: un `/:id` declarado antes tapa a las rutas literales del mismo prefijo (pasaba con `/agenda/history` y `/agenda/export.csv`). Restringir el parámetro (`/:id(\d+)`) o declararlo al final. Las rutas `/api/*` inexistentes responden 404 JSON (no el `index.html`).

## Loans (préstamos)

- `LoanForm.tsx` soporta escaneo continuo: toggle abre tabla de equipos escaneados, agrega por scanner USB (Enter) o manual, marca duplicados / no disponibles, y un único form de persona/rol/ubicación/motivo aplica al lote.
- `POST /api/loans/lend` y `/return` actualizan SQLite y registran en `local_movements`. **No** hacen llamadas externas a Apps Script. Si alguien introduce esa dependencia de nuevo, romper la review.

- Lotes: `POST /api/loans/lend-batch` y `/return-batch` (un request, inventario armado una vez, cada equipo se resuelve por separado). Los usan la selección múltiple de Préstamos/Dispositivos y el escaneo continuo.
- El estado de un equipo se decide en UN lugar: `getLoanState` / `getDeviceStateKey` en `src/utils/deviceState.ts`, con la misma regla que `isAvailableState`/`isLoanedState` del server. Si cambia una, cambiar la otra.

## Historial y papelera

- `GET /api/history?kind=loans|all&q&from&to&tipo&before&limit` (`server/routes/history.routes.js`): filtros en SQL y paginado por cursor (`timestamp|id`). Pantalla `HistoryPage` (visible si el rol ve Préstamos o Dispositivos).
- Papelera de dispositivos: `GET /api/devices/deleted` + `POST /api/devices/:etiqueta/restore`. Borrar = ocultar; al borrar sale un toast con "Deshacer".
- `GET /api/agenda` omite por defecto las terminadas de más de 120 días (`?all=1` trae todo; la respuesta trae `olderHidden`).

## UI compartida

- `src/components/layout/Feedback.tsx`: `confirmDialog`, `promptDialog` (texto o `options`), `toast` (con acción "Deshacer"), `copyToClipboard`, `errorMessage`. **No usar `window.confirm/prompt/alert`** ni tragarse errores con `.catch(() => {})` en acciones del usuario.
- `src/components/layout/Selection.tsx`: `useSelection` + `SelectionBar` (`floating` la monta en el body). Selección múltiple en Préstamos, Dispositivos, Tickets y Tareas.
- `useDialogFocus`: foco, Tab y Escape de cualquier diálogo (lo usan `Modal`, el de aula y el de novedades).
- `utils/a11y` `clickableProps` para filas/tarjetas clickeables; `utils/download` para descargas/CSV (con BOM); `SelectField` en vez de `<select>` nativo (no queda ninguno).
- Módulos que cada sede prende en Configuración: además de los de siempre, `knowledge`, `reminders` y `canvas` (arrancan apagados en sedes existentes).

## Cierre del día

`/api/daily-closures` (GET/POST + `/preview`) genera un resumen automático: préstamos activos, tareas pendientes/en proceso/hechas hoy, agenda del día y sus incidencias, aulas con problema, notas importantes. El operador agrega observaciones desde `DailyClosureModal` y se persiste en `daily_closures`.

## IA (Claude)

Toda la IA usa **Claude** (`@anthropic-ai/sdk`, modelo `CLAUDE_MODEL`, default `claude-haiku-5-5`) por `server/services/claude.service.js` (`claudeClient`, `claudeText`, `hasClaude`). Sin `ANTHROPIC_API_KEY` todo cae a su fallback local (asistente por reglas, resúmenes determinísticos, informe de aula local). Ya no se usa la Responses API de OpenAI: lo único que queda de OpenAI es la **transcripción de audio** del asistente de voz (`assistant/audio.service.js`), porque Claude no transcribe; sin `OPENAI_API_KEY` la voz responde "no configurado" y el resto anda igual.

- Asistente (`assistant/chat.service.js`): loop de tool use; las tools se definen en el formato viejo (`parameters`) y se mapean a `input_schema` en `CLAUDE_TOOLS`. El contenido del assistant se devuelve entero en cada vuelta (con los bloques de thinking) y los `tool_result` de una vuelta van juntos en un solo mensaje.

## Pedidos de cambios

Sección para que cualquier cuenta con sesión pida correcciones o cosas nuevas charlando con una IA que pregunta lo que falta y arma un resumen construible. No depende de la sede ni del rol. Por eso el router va **antes** de `requireEditor` (un rol de consulta puede pedir cambios).

**Lo enviado es de lectura para todos, a propósito:** cualquier cuenta ve los pedidos enviados de cualquiera, de cualquier sede (lista y detalle, con conversación, resumen, capturas, estado y nota). Los borradores (`draft`) son solo del dueño, y escribir (`messages`, `reply`, `submit`, `withdraw`, `DELETE`) también. La regla está en un solo lugar: `getVisibleRequest` para leer y `ownRequestOrFail` para escribir.

- Tabla `change_requests` (id uuid texto, `status` `draft|pending|in_progress|done|discarded` con CHECK, `summary_json`, `messages_json`, `images_json`, `note`, fechas). Servicio `server/services/changeRequests.service.js`, IA en `requestInterviewer.service.js` (Haiku + salida estructurada con zod; el **mapa de la app** está en `APP_MAP`: mantenerlo al día cuando cambien pantallas), rutas en `server/routes/changeRequests.routes.js`.
- Capturas en `PRIVATE_DATA_DIR` (default `data/private/requests/<user_id>/`), **no** en `data/uploads` (eso se sirve por estático con solo tener sesión). Se validan por magic bytes (JPG/PNG/WEBP, 5 MB); las sirve solo `/api/requests/:id/images/:imageId` (con la misma regla de lectura que el pedido) o la de admin.
- Usuario: `/api/requests` (lista, abrir borrador sin duplicar, mensajes multipart, `reply` aparte para poder reintentar, `submit`, `withdraw`, `DELETE` solo borradores). Borrador ajeno = mismo 404 que inexistente; escribir un enviado ajeno = 403. Las vistas de cuenta salen de `requestViewFor` (`mine` y `requester.nombre`, nunca el mail ni el id de otro); toda respuesta de escritura también, porque el front reemplaza el pedido con ella.
- Lista: una sola query, tope `REQUEST_LIMITS.listSize` (200, con `truncated` si quedó algo afuera), borradores propios primero y sin las conversaciones de los demás (los ítems no traen `messages`, `images`, `userMessages` ni `awaitingReply`).
- Admin: `/api/admin/requests*`. Sesión propia con `REQUESTS_ADMIN_PASSWORD` (cookie `techasset_requests_admin`, path `/api/admin`) o un Superadmin logueado. Va **antes** de `authMiddleware`.
- Front: vista `pedidos` (`src/components/requests/RequestsPage.tsx`), URL `/sede/<sede>/pedidos[/<id>]`; siempre en el menú y con el botón «Sugerir un cambio» de la barra superior. El chat no tiene scroll propio: una sola columna centrada y el scroll de la página. La columna `users.can_request_changes` quedó en la base de producción sin uso.
- Estados que ve quien lo mandó: **Recibido** (`pending` sin `read_at`) → **Leído** (`pending` con `read_at`) → **En proceso** (`in_progress`) → **Hecho** (`done`), o Descartado. `read_at` lo pone `POST /api/admin/requests/:id/read` (el script, al listar) o cualquier cambio de estado; abrir el detalle de admin no lo marca.
- Flujo del dev ("mirá las correcciones"): `node scripts/dev/pedidos.mjs` (lee `scripts/dev/.secrets.json` con `{ url, password }`, gitignoreado; la contraseña es la env `REQUESTS_ADMIN_PASSWORD` de la app en Coolify; baja capturas a `.pedidos/<id>/`, también gitignoreado; lo listado queda Leído, `--no-leer` para no marcar), implementar, deployar y `node scripts/dev/pedidos.mjs estado <id> done "nota cálida que diga dónde está el cambio"`. Marcá Hecho **después** del deploy, nunca antes.

## Lista de docentes y alumnos

- Tabla `people_roster` (por sede: `nombre`, `nombre_norm`, `tipo` docente|alumno, `curso`). Servicio `server/services/peopleRoster.service.js` (lista en memoria por sede, se invalida al escribir; `parseRosterText` entiende títulos "Docentes:"/"Alumnos 3S:", cursos sueltos como título, "Nombre - 3S", "Nombre (2F)" y viñetas). Rutas `/api/people-roster` (escribir = permiso del módulo Préstamos).
- Se carga pegándole la lista al Asistente (`cargar_lista_personas`, con botón de confirmar) o en Configuración → "Lista de docentes y alumnos" (plegada al final a propósito).
- Alimenta `/loans/suggest` y `/photo-passes/suggest` (aparecen con la marca "Lista" aunque nunca hayan pedido nada) y `buscar_persona` del Asistente (curso y tipo; si no está, lo dice y no adivina).
- Personas del historial de préstamos agrupadas: `server/services/loanPeople.service.js` (caché por sede, se invalida en cada préstamo). No volver a leer `loan_events` entero por tecla.

## Préstamos: datos opcionales y "Devolver y prestar"

- Ningún campo del préstamo es obligatorio: alcanza con la persona **o** un comentario (`validateLoanPayload` en el server y `validateLoanFields` en `LoanForm`). Sin nombre, `local_states.prestado_a` queda "Sin nombre" y el comentario va al historial (Historial lo muestra).
- `POST /api/loans/relend`: equipo prestado a otra persona → devolución + préstamo nuevo en una transacción (dos movimientos). Botón "Devolver y prestar" en `LoanForm` cuando el equipo figura prestado y hay persona o comentario.
- Campo de persona con sugerencias: `src/components/loans/SuggestField.tsx` (Tab entra a la lista, flechas, Enter, Esc; la lista vive mientras el foco esté en el campo). Lo usan Préstamos y cartelitos.

## Asistente

- Préstamos, devoluciones y listas **no se escriben desde el modelo**: las herramientas devuelven una `accion` y el chat muestra "Confirmar"/"Cancelar". `POST /api/asistente/confirmar` revalida todo y ejecuta (`confirmAssistantAction`), con permiso del módulo Préstamos.
- Memoria: el front manda la conversación entera y cada respuesta del asistente trae `memory` (lo que consultó con herramientas), que vuelve con el historial. Tope en `toClaudeMessages` (60 mensajes / 60k caracteres).
- Fichas: no se abren solas salvo "abrí la ficha de X" con un solo equipo; cada equipo consultado sale como botón "Ver ficha". Con una ficha abierta el chat queda al costado (`docked`, `body.assistant-docked`); en el celu se pliega y el botón flotante lo reabre donde estaba.
- Campo de texto: textarea que crece; Enter envía, Shift + Enter agrega un renglón. Al abrir el chat el foco va al campo y se ve el último mensaje.

## Rendimiento con Postgres remoto (pg-sync)

Cada query bloquea el hilo entero mientras viaja a Supabase. Reglas:
- `server/index.js`: `keepAliveTimeout` 125 s (más largo que Caddy). Con el default de 5 s, Node cerraba conexiones que Caddy reutilizaba y eso eran los 502.
- `server/asyncErrors.js`: los handlers `async` que fallan van a `next(error)`; `unhandledRejection` se loguea y no mata el proceso.
- `pg-sync`: timeout 15 s (`PG_SYNC_TIMEOUT_MS`), `statement_timeout`/`query_timeout` 12 s (`PG_QUERY_TIMEOUT_MS`) y buffers nuevos por worker.
- Cachés en memoria con invalidación en escritura: `getSiteSetting` (`invalidateSiteSettings` en las rutas que escriben `site_settings`), sesión (2 min), personas, sugerencias, inventario. `ensureColumn` lee las columnas de Postgres una sola vez al arrancar.
- Polls del front: 30 s (tareas y agenda cada ~1 min); notificaciones no pollean con la pestaña oculta. Worker de notificaciones cada 30 s.
- Tareas: el alta entra a la lista con lo que devuelve el POST (sin esperar la relectura) y el server descarta un alta igual de la misma persona en 15 s (doble toque).

## Accesos rápidos

`quick_links` table + `/api/quick-links` CRUD. Validación de URL: solo `http(s)://`, rechaza `javascript:`, `data:`, `vbscript:`. La tabla incluye links institucionales fijos + ediciones desde la UI. Archivos `.bat` administrativos viven en `public/downloads/` y se sirven como descarga (no se ejecutan desde la web).

## Generador de tarjetas (Glifing / Santillana)

`server/routes/tools.routes.js` genera HTML imprimible (A4, ~8 tarjetas/página, 2×4) con templates embebidos como data URL para que la imagen aparezca al imprimir. Templates en `public/templates/` (`glifing-template.png`, `template_santillana.jpeg`). `print-color-adjust: exact` en `html, body` para que el background salga en print.

## Login con Google (OAuth 2.0)

Botón opcional en la pantalla de login al lado del tradicional por mail. Si las vars `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` están vacías, el botón se oculta automáticamente (`GET /api/auth/google/config` → `{ enabled: false }`).

- Servicio: `server/services/googleOAuth.service.js` (`buildAuthUrl`, `exchangeCode`, `verifyIdToken` vía `oauth2.googleapis.com/tokeninfo`).
- Rutas: `server/routes/googleAuth.routes.js`:
  - `GET /api/auth/google/login` → redirige a Google, setea cookie `state` (CSRF) + cookie `site` (sede activa).
  - `GET /api/auth/google/callback` → valida state, intercambia code, verifica id_token (valida `aud` + `email_verified` + dominio si `GOOGLE_ALLOWED_DOMAINS` está seteado), busca en `allowed_users`, crea sesión normal con `createSession`.
- El gatekeeper sigue siendo `allowed_users`: si el mail no está autorizado, redirect a `/login?error=not_authorized` con mensaje claro.
- Auditoría: cada login queda en `local_movements` con `tipo='auth'`, `origen='Google'`.
- Setup completo en `server/scripts/README.md` (Google Cloud Console + redirect URIs + test users).

## PWA + notificaciones push

- `public/manifest.webmanifest` + `public/sw.js`: shell cache, network-first para `/api/*`, cache-first para assets estáticos, listener `push` y `notificationclick`.
- Registro del SW en `src/main.tsx` (solo prod).
- Banner de instalación: `src/components/common/InstallBanner.tsx`, montado como hermano de `<App />`. Solo aparece en mobile, si no está instalada y el browser disparó `beforeinstallprompt`.
- Campana + popover + toasts: `src/components/layout/NotificationBell.tsx` + `src/hooks/useNotifications.ts` (polling 30s, dispara toast en nuevas).
- Backend notificaciones: `server/services/notifications.service.js` (`notifyUser`, `notifySiteAdmins`, `broadcastRelease`, `sendPush` con fallback graceful).
- Tablas: `notifications`, `push_subscriptions`, `release_notes` (todas en `server/db.js`, idempotentes con `CREATE TABLE IF NOT EXISTS`).
- Hooks: `tasks.routes.js` y `tickets.routes.js` llaman `notifySiteAdmins` en POST (no bloqueante).
- Modal "Qué hay de nuevo": `src/components/common/ReleaseNotesModal.tsx` + `GET /api/release-notes/latest`.
- VAPID setup: si `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` no están seteados, las push caen gracefully a in-app + mail sin romper.
- Broadcast de release: `POST /api/admin/release-notes` (solo Superadmin, idempotente por `version`). Alternativa CLI: `npm run release:broadcast -- --version=vX.Y.Z --title="..." --file=./release-notes.md`.

## Deployment

**Producción (desde el 18/11/2026): Coolify, con SQLite.** Lo de la VM de abajo quedó como historia.

- App `techasset` en https://coolify.becode.com.ar (uuid `gf1ozexolaookol4pag0njp7`), dominios `techasset.bauhub.online` y `techasset-nuevo.becode.com.ar`. Build por `Dockerfile`, healthcheck `/api/health`.
- Rama desplegada: **`pedidos-noviembre`**. Coolify tiene el auto-deploy prendido, pero el push **no** lo dispara (no le llega el webhook de GitHub): después de pushear hay que lanzar el deploy con `POST /api/v1/deploy` `{"uuid":"gf1ozexolaookol4pag0njp7"}` (token de la API de Coolify) y seguirlo en `/api/v1/deployments/<deployment_uuid>`. Tarda ~13 min (build ~9, más 3 de espera antes del healthcheck); es rolling update, así que el contenedor viejo sigue atendiendo hasta que el nuevo está sano. No deployar sin el OK del dueño.
- El login de admin de pedidos tiene tope de 10 intentos cada 15 min por IP, y `pedidos.mjs` hace un login por llamada: para marcar muchos pedidos, hacerlo con un solo login.
- Base: SQLite en el volumen persistente `/app/data` (también uploads y `private/`). Redeployar no la toca. La mudanza la importó de Supabase al arrancar (`IMPORT_FROM_DATABASE_URL` + `IMPORT_ID`, con marca `.imported-<id>` en `data/`): **no cambiar `IMPORT_ID`**, porque la reimporta y pisa todo lo cargado después del 18/11.
- Envs y logs por la API de Coolify (`/api/v1/applications/<uuid>/envs`, `/logs`); la terminal del contenedor, por la web de Coolify.
- Adjuntos viejos: varios archivos de `uploads/tickets`, `uploads/inventory` (NFND) y capturas de pedidos no llegaron al volumen (los logs dan ENOENT). Falta subirlos con `POST /api/admin/import-archive` desde la VM vieja.

### Antes (VM bauhub, julio–noviembre 2026): systemd

- Caddy corre en el host y proxea `techasset.bauhub.online` → `reverse_proxy 127.0.0.1:3013` (ver `/etc/caddy/Caddyfile`).
- En el 3013 escucha el servicio systemd `techasset` (`/etc/systemd/system/techasset.service`): `node server/index.js` desde `/opt/apps/techasset`, con `.env` ahí (PORT=3013, `DATABASE_URL` a Postgres/Supabase, `ANTHROPIC_API_KEY`, `REQUESTS_ADMIN_PASSWORD`, y `OPENAI_API_KEY` solo si se quiere la voz del asistente).
- **Deploy: `ssh oracle` y correr `/opt/apps/techasset/deploy.sh`** (pull + npm install + build + `systemctl restart techasset` + health check). El restart NO es opcional: node no relee código del disco — actualizar la carpeta sin reiniciar deja el proceso viejo sirviendo (causa histórica de "deployé y sigue igual").
- Cuidado con el nombre: el `hostname` de la VM es `bauhub`, pero el alias en `~/.ssh/config` es **`oracle`** (`168.75.68.75`, user `ubuntu`, key `oracle-bauhub.key`). `ssh bauhub` no resuelve.
- La VM **no tiene credenciales de GitHub**: el código llega por un `git bundle` subido por scp, y el `origin` del repo remoto apunta a ese archivo en `/tmp` (que se borra al reiniciar la VM). Si `deploy.sh` avisa que el bundle no existe, desde la máquina de desarrollo: `git bundle create /tmp/techasset.bundle <sha-en-la-vm>..main`, `scp` a `bauhub:/tmp/`, `git remote set-url origin` al nuevo path y correr `deploy.sh`. El script imprime los comandos exactos con el SHA correcto.
- La VM tiene 1GB de RAM: el build tarda ~2-3 min. Si no da, buildear local y subir `dist/`, después `deploy.sh --no-build`.
- El container `techasset-nfs` (compose del mismo dir) quedó **detenido a propósito**: era un deploy paralelo que no recibía tráfico y confundía (`restart=no`). No volver a levantarlo salvo que se migre Caddy a apuntarle.
- `Dockerfile`/`docker-compose.yml` quedan para entornos que sí usen Docker: la imagen escucha `:8000` sin exponer puertos al host; el reverse proxy debe compartir la red `proxy-network` y proxear `techasset:8000`. Volumen `./data:/app/data` para SQLite/cache CSV/uploads.

## Convenciones

- Mantener tema oscuro, sidebar/topbar/cards/responsive existentes. No refactor destructivo.
- Migraciones SQLite idempotentes en `server/db.js` (`ensureColumn`, `CREATE TABLE IF NOT EXISTS`). Datos legacy: traducir, no borrar (ej. `'No encontrado' → 'Con falla'`, `piso='Primer piso' → 'Planta baja'`).
- Cualquier feature operativa nueva debe respetar `consultationMode` (vista jefe = bloquea ediciones).
- En español rioplatense (`vos`, `acordate`). Encoding UTF-8 — vigilar mojibake `Ã©`/`prÃ³xima` en CSVs y mails.
- Logs: `[devices/perf]` está silenciado salvo que `DEBUG_DEVICE_PERF=1`. No volver a llenar la consola por default.

## Rendimiento

- **En producción cada query es un viaje SINCRÓNICO a Supabase** (`pg-sync` bloquea el proceso con `Atomics.wait`): un request cuesta queries × latencia y frena a todos los demás. Cada query que se saca de un endpoint que se pollea vale. Antes de sumar queries a algo que corre en cada request (auth, middlewares, `/api/devices`, `/api/movements`, notificaciones), medí.
- Cachés del server: sesión en memoria 30 s (`getUserSession`, `last_seen_at` cada 5 min, se limpia ante escrituras de usuarios/sedes/accesos), inventario por sede (ver arriba).
- Caché del front: `apiGet` responde 15 s con lo último visto y revalida en segundo plano (`X-Revalidate: 1`); `apiSend` la vacía. Lo polleado/crítico está excluido (`NO_CACHE` en `apiClient.ts`). Toda escritura tiene que pasar por `apiSend` (o llamar `clearApiCache`).
- Fechas: usar `formatDate` / `dateFormatter` de `utils/formatters` (formateador cacheado), nunca `toLocaleString` en listas.
- Layout: no alternar lecturas de layout (`getBoundingClientRect`, `offsetWidth`) con escrituras en un loop; medir con `ResizeObserver`.
- Bancos de prueba: `server/scripts/bench/bench-api.mjs` (queries y latencia de la API) y `perf/` (arranque, pantallas y scroll del front en Edge headless con CPU 4×; `perf/compare.mjs` compara builds intercalados). Ver `perf/README.md`.
- **Nunca puede haber scroll horizontal**, en ninguna vista, ancho o breakpoint — salvo que el usuario lo pida explícitamente para un contenedor puntual. El `<body>` jamás scrollea en X. Contenido ancho (tablas, planos SVG, bloques de código) scrollea *dentro* de su propio contenedor con `overflow-x: auto`, nunca empujando la página. Antes de cerrar un cambio de UI, verificar en mobile (360px) y desktop.

## Animaciones y transiciones

- Las animaciones salen de [transitions.dev](https://transitions.dev) (plan Pro). Antes de escribir un keyframe a mano, buscar si ya existe la receta: `npx transitions-pro list`. Catálogo local en `src/styles/transitions/`.
- Estética sobria: micro-transiciones, easing y timing correctos. Nada de glows, confetti, bounces exagerados ni "AI slop".
- **Siempre respetar `prefers-reduced-motion: reduce`** — toda animación nueva va con su guard.
- Animar preferentemente `transform` y `opacity` (compositor). Evitar animar `width`, `height`, `top`/`left` o `box-shadow` en loops.
