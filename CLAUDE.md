# Claude Orquestador — Extensión de VS Code

## Objetivo
Abrir N repos (front, back, IA...) como un solo sistema, entender cómo se conectan
e implementar cambios que los cruzan, de forma automática: el usuario escribe un pedido y la extensión hace el resto.

Estado: los 5 pasos hechos. Pedidos desde el chat de Claude Code (MCP), panel lateral con repos, pasos, diffs y aprobar/rechazar.
- Todo el estado es global, en `~/.claude-orquestador/`: `repos.json` (rutas absolutas), `system-map.json`, `status.json`
  (último pedido) y `log.txt`. No depende de la carpeta abierta en VS Code.
- [src/extension.ts](src/extension.ts) — panel en la barra de actividades: vista "Repos" (agregar desde cualquier carpeta, quitar,
  mapear) y vista "Último pedido" (lee `status.json`, refresca con `fs.watch`; con revisión pendiente lista los archivos
  cambiados por repo, clic → `vscode.diff` contra HEAD vía el esquema `core-head`, y botones aprobar/rechazar). Al activarse busca el ejecutable de
  Claude Code (`findClaude`: el de la extensión `anthropic.claude-code`, si no `claude` del PATH; en Windows solo `.exe`) y registra
  el servidor MCP: `claude mcp add -s user orquestador -e ELECTRON_RUN_AS_NODE=1 -e ORQUESTADOR_CLAUDE=<claude> -- <VS Code> <ext>/dist/mcp.js`
  (corre con el propio VS Code como Node; solo re-registra si cambió alguna ruta, mirando `~/.claude.json`).
- [src/mcp.ts](src/mcp.ts) — servidor MCP stdio que levanta Claude Code: `ver_sistema`, `ejecutar_pedido`, `aprobar_pedido`, `rechazar_pedido`. El pedido corre en
  ese proceso (no en VS Code). stdout es el canal MCP: nunca loguear ahí.
- [src/request.ts](src/request.ts) — `executeRequest()`: chequeo limpio → mapa → plan → branch → `runPlan`, escribiendo `status.json`
  paso a paso; `approveRequest()` / `rejectRequest()`. No se acepta un pedido nuevo con otro esperando revisión.
- [src/git.ts](src/git.ts) — helpers de git con `execFileSync` (sin simple-git: ya se llamaba a git así en todos lados).
- [src/workspace.ts](src/workspace.ts) — `repos.json` global, `log()` compartido
- [src/extractors.ts](src/extractors.ts) — extractores deterministas (regex)
- [src/mapper.ts](src/mapper.ts) — hash por repo, agente por repo, escribe `system-map.json` (que también sirve de caché)
- [src/agent.ts](src/agent.ts) — `runAgent()`: único punto que llama al SDK (texto o salida estructurada con zod).
  Usa `pathToClaudeCodeExecutable` = `process.env.ORQUESTADOR_CLAUDE` (el Claude Code del usuario).
- [src/orchestrator.ts](src/orchestrator.ts) — chequeo de repos limpios, plan (agente sin herramientas, solo ve el mapa)
  y ejecución secuencial (un agente por repo con Read/Edit/Write/Glob/Grep, sin Bash)
- La consistencia entre repos sale de que el plan fija el contrato exacto (método, ruta, campos y tipos) en cada instrucción;
  cada agente recibe además el resumen de los pasos anteriores.
- [src/contracts.ts](src/contracts.ts) — chequeo de contratos determinista: cada llamada HTTP (de los extractores) debe coincidir
  en método + ruta con algún endpoint expuesto. Ignora hosts externos (con punto, salvo 127.0.0.1). Solo método y ruta, no campos.
- Verificación en `runPlan`:
  - Antes de empezar: si los tests de un repo del plan ya fallan, aborta. Las violaciones que ya existían se guardan como línea de base y no cuentan.
  - Después de cada paso: corren los tests del repo y se chequean las llamadas de ese repo.
  - Si algo falla, un agente nuevo recibe el error y corrige, con hasta 3 reintentos.
  - Al final: chequeo de contratos de todo el sistema.
- Limitación conocida: si el que falla es un consumidor porque falta el endpoint en otro repo, el reintento no puede arreglarlo
  (el agente solo toca su repo). Eso es un plan incompleto; se frena con error.

## Principio de diseño: KISS
- La solución más simple que funcione. Nada de abstracciones, configuraciones ni features "por si acaso".
- Determinista antes que LLM. Secuencial antes que paralelo, salvo que se mida que hace falta.
- Pocos archivos, funciones cortas, sin capas intermedias.

## Comandos
- `npm run watch` — build en modo watch (lo usa F5)
- `npm run compile` — tipos + lint + bundle a `dist/`
- `npm test` — compila a `out/` y corre los tests en una instancia de VS Code
- Un test: `npm run compile-tests` y `npx vscode-test --grep "<nombre>"`
- `npm run vsix` — genera `claude-orquestador.vsix` universal (~7 MB). Instalar: `code --install-extension claude-orquestador.vsix`.
- `npm run publish` — publica en el Marketplace (antes: `npx @vscode/vsce login <publisher>` con un PAT de Azure DevOps,
  scope Marketplace → Manage). Subir `version` en package.json y agregar la entrada en CHANGELOG.md antes de cada publicación.
- `publisher` (`tu-publisher`) en package.json es un marcador: reemplazarlo por el real antes de publicar.
- Repo: https://github.com/martingaudio94/orquestador-claude (branch `master`).
- `engines.vscode` y `@types/vscode` están en 1.140 para que instale en el VS Code local (1.142); no subirlos sin chequear `code --version`.

## Stack
- TypeScript + esbuild (dos bundles: `dist/extension.js` y `dist/mcp.js`), `@anthropic-ai/claude-agent-sdk`,
  `@modelcontextprotocol/sdk` (se bundlea), zod. git vía `execFileSync`.
- El SDK es `external` en esbuild y se empaqueta desde `node_modules` (por eso `.vscodeignore` no lo excluye).
  Su binario nativo por plataforma (`@anthropic-ai/claude-agent-sdk-*`) NO se empaqueta (excluido en `.vscodeignore`):
  se usa el Claude Code del usuario. Así el `.vsix` es universal y no redistribuye el binario de Anthropic.
- Auth para usuarios del Marketplace: la de su propio Claude Code; el README recomienda API key (`ANTHROPIC_API_KEY`).
  No ofrecer login de claude.ai como parte del producto.
- El SDK es solo ESM y el bundle es CJS: cargarlo con `await import('@anthropic-ai/claude-agent-sdk')`, nunca con import estático.
- `outputFormat`: quitar `$schema` del resultado de `z.toJSONSchema()`; el CLI rechaza el draft 2020-12 (ya lo hace `runAgent`).
- Tipos del SDK desde nuestro código CJS: `import type { ... } from '@anthropic-ai/claude-agent-sdk' with { 'resolution-mode': 'import' }`.

## Flujo
1. **Cargar repos**: botón "+" del panel → `~/.claude-orquestador/repos.json` (`{ repos: [{ name, path, role, test }] }`).
   Roles y comandos de test se editan a mano en ese archivo (menú "..." del panel).
2. **Mapear** (al agregar repos, con el botón del panel, y al empezar cada pedido) → `~/.claude-orquestador/system-map.json`:
   - extractores deterministas (docker-compose, package.json, requirements/pyproject, rutas, .env.example)
   - un agente por repo con `cwd` = repo y `tools: ['Read','Glob','Grep']`, salida validada con zod.
     (`allowedTools` solo auto-aprueba, no restringe.)
   - el mapa queda cacheado en `system-map.json` con un hash por repo; solo se re-mapea un repo si su hash cambió por fuera
     de la extensión (ej: edición manual). Sin watcher: se revisa al abrir y al empezar cada pedido.
   - cuando un agente modifica un repo, NO se re-mapea: ese mismo agente devuelve el mapa de su repo actualizado
     (`StepOutputSchema` en orchestrator.ts) y `updateRepoMap()` lo guarda con el hash nuevo.
3. **Ejecutar pedido** (desde el chat de Claude Code, que llama a la herramienta `ejecutar_pedido`):
   - si algún repo tiene cambios sin commitear → abortar y avisar
   - plan ordenado por dependencias (productor → expositor → consumidor), un paso por repo, ejecución secuencial
   - crear la misma `feature/<slug>` en los repos del plan (no en todos: no deja branches vacías); se guarda la branch
     original de cada uno (`base`) para volver al rechazar
   - cada paso: un agente con `cwd` = repo (lee el CLAUDE.md del repo solo; no pasar `settingSources: []`)
   - verificar: test del repo + contratos (comparar endpoints consumidos vs. expuestos en el mapa).
     Si falla, reintenta hasta 3 veces; si no, se frena y se muestra el error.
   - el usuario ve los diffs: aprueba → `git add -A` + commit en cada repo con cambios (queda en la branch del pedido; el hash
     del mapa se actualiza para no re-mapear); rechaza → `reset --hard`, `clean -fd`, checkout de `base` y `branch -D`.
     Si el pedido falla a mitad, igual queda pendiente de revisión.
4. **UI**: panel nativo (TreeViews + diff editor de VS Code) en vez de webview: alcanza y es más simple.

## Orden de construcción
1. Abrir sistema + mapeo
2. Pedido → plan → ejecución secuencial
3. Verificación con reintento
4. Git (branch + commit coordinado)
5. UI (panel lateral + diffs + aprobar/rechazar)

## Reglas
- Probar solo contra `C:\dev\sandbox`, nunca contra repos reales. `~/.claude-orquestador/repos.json` apunta a sus tres repos git
  (su `.claude-workspace.json` viejo ya no se usa):
  `front` (JS) → `back` (Express, :3000) → `ia` (FastAPI, :8000, `POST /predict`).
  `back/node_modules` está instalado (sin lockfile, ignorado por git) para que corran sus tests; ia usa `python -m pytest -q`.
  Para volver a limpio: `git reset --hard && git clean -fd -e node_modules` en cada repo.
- Prueba rápida del mapeo sin abrir VS Code: `npm run compile-tests` y
  `node -e "const w=require('./out/workspace.js');require('./out/mapper.js').mapSystem(w.SYSTEM_DIR,w.readWorkspace(),console.log)"`
- Prueba del servidor MCP: mandarle JSON-RPC por stdin a `node dist/mcp.js` (initialize → tools/list → tools/call).
  `claude mcp list` muestra si Claude Code lo ve conectado.
- Comandos nuevos: declararlos en `contributes.commands` y registrarlos en `activate()` con el mismo ID (`CORE.`).
