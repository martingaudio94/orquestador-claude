# Orquestador multi-repo para Claude Code

Pedile a Claude Code cambios que cruzan varios repos — por ejemplo un front, un back y un servicio de IA — y la extensión
los implementa en todos, de forma coordinada y verificada.

> Extensión independiente, no oficial: no está hecha ni respaldada por Anthropic.

## Qué hace

- **Entiende el sistema**: mapea cada repo (endpoints que expone y que consume, modelos, puertos, variables de entorno)
  combinando extractores deterministas con un agente de solo lectura por repo.
- **Planifica**: un paso por repo, en orden de dependencia (quien produce el dato → quien lo expone → quien lo consume),
  fijando el contrato exacto (método, ruta, campos y tipos) para que todos los repos coincidan.
- **Implementa y verifica**: cada repo lo cambia su propio agente. Después de cada paso corren los tests del repo y se chequea
  que todas las llamadas HTTP entre repos sigan teniendo un endpoint que las atienda. Si algo falla, reintenta hasta 3 veces.
- **Git coordinado**: crea la misma branch `feature/<pedido>` en cada repo que toca. Vos revisás los diffs y aprobás
  (commit en todos) o rechazás (se descarta todo y se borra la branch).

## Requisitos

| | |
| --- | --- |
| **VS Code** | 1.140 o más nuevo. |
| **Claude Code** | La extensión oficial **Claude Code** de VS Code, o el CLI `claude`, con la sesión iniciada. En Windows, si usás el CLI, instalalo con el instalador nativo (un `claude.cmd` instalado con npm no sirve). Para usar una API key de Anthropic, definí la variable de entorno `ANTHROPIC_API_KEY`. |
| **git** | Instalado, y cada repo del sistema tiene que ser un repo git. |
| **Tests (opcional)** | Lo que necesite cada repo para correr sus tests (`npm test`, `python -m pytest`, etc.). Sin comando de tests, ese repo solo se verifica por contratos. |

No hace falta instalar Node: la extensión usa el de VS Code.

## Instalación

### Desde el Marketplace

En VS Code, abrí **Extensiones** (`Ctrl+Shift+X`), buscá **Orquestador multi-repo para Claude Code** e instalala.

### Desde un archivo `.vsix`

```
code --install-extension claude-orquestador.vsix
```

O en VS Code: **Extensiones → `...` → Install from VSIX...** y elegí el archivo.

### Desde el código

```
git clone https://github.com/martingaudio94/orquestador-claude.git
cd orquestador-claude
npm ci
npm run vsix
code --install-extension claude-orquestador.vsix
```

### Después de instalar

1. Recargá VS Code (`Ctrl+Shift+P` → **Developer: Reload Window**).
2. Aparece el ícono **Claude Orquestador** en la barra de actividades (a la izquierda).
3. La extensión se conecta sola con Claude Code y avisa con un mensaje. Para comprobarlo desde una terminal:
   `claude mcp list` tiene que mostrar `orquestador ... ✔ Connected`.

## Primeros pasos

1. **Cargá los repos.** En el panel **Claude Orquestador**, vista **Repos**, apretá **+** y elegí las carpetas de los repos
   (podés elegir varias a la vez; pueden estar en cualquier lado). La lista es global: la ves en cualquier ventana de VS Code,
   sin importar qué carpeta tengas abierta.
2. **Esperá el mapeo.** Al agregarlos, cada repo se analiza (tarda un poco la primera vez; después se reutiliza mientras el repo
   no cambie). Un repo que dice *sin mapear* todavía no terminó o falló: mirá el log.
3. **Revisá la configuración** (opcional pero recomendado): menú **`...`** de la vista Repos → **Editar repos.json**.
   Poné un `role` descriptivo a cada repo (ayuda al plan) y el comando `test` si no se detectó solo.
4. **Abrí una conversación nueva en Claude Code.** Las conversaciones que ya estaban abiertas no ven las herramientas nuevas.

## Uso

### Pedir un cambio

En el chat de Claude Code, pedí el cambio como siempre. Ejemplos:

- *"Agregá un campo `confidence` a la respuesta de /predict y mostralo en el front."*
- *"Agregá en back un endpoint GET /api/health que devuelva `{status: 'ok'}` y en front una función que lo llame."*
- *"Renombrá el campo `user_id` a `customer_id` en todo el sistema."*

Claude usa la herramienta `ejecutar_pedido` del orquestador. Si en algún caso se pone a editar archivos por su cuenta,
pedíselo explícito: *"usá el orquestador para..."*.

Antes de pedir, los repos tienen que estar **sin cambios sin commitear** (si no, el pedido se cancela y te avisa cuáles).

### Seguir el progreso

La vista **Último pedido** muestra el pedido y cada paso:
pendiente (○), en curso (girando), listo (✓) o con error (✕). El botón de log abre el detalle de todo lo que pasó.
Un pedido tarda de uno a varios minutos según el tamaño del cambio.

### Revisar y aprobar

Cuando termina, la misma vista lista los archivos cambiados de cada repo. Clic en un archivo abre el diff
(a la izquierda cómo estaba, a la derecha cómo quedó). Después:

- **✓ Aprobar**: commit en todos los repos, en la branch `feature/<pedido>`. Los repos quedan parados en esa branch;
  el merge y el push los hacés vos como siempre.
- **Rechazar**: descarta los cambios, vuelve cada repo a su branch original y borra la branch del pedido.

También podés decírselo a Claude Code (*"aprobalo"* / *"rechazalo"*).
Hasta que no apruebes o rechaces un pedido, no se puede lanzar otro.

Si el pedido falla a mitad de camino, lo que alcanzó a hacer queda igual para revisar: podés rechazarlo, o aprobarlo
y terminarlo a mano.

### Preguntar sobre el sistema

*"¿Qué endpoints expone back?"*, *"¿quién llama a /predict?"*: Claude usa la herramienta `ver_sistema`, que devuelve
los repos y su mapa.

### Botones del panel

| Vista | Botón | Qué hace |
| --- | --- | --- |
| Repos | **+** | Agregar repos. |
| Repos | **↻** | Volver a mapear (solo los repos que cambiaron). |
| Repos | 🗑 (sobre un repo) | Quitarlo de la lista (no toca el repo). |
| Repos | **`...`** | Editar `repos.json`, ver el mapa del sistema. |
| Último pedido | **✓ / Rechazar** | Aprobar o rechazar (solo con un pedido pendiente). |
| Último pedido | **↻** | Refrescar la lista de archivos cambiados. |
| Último pedido | Log | Abrir el log. |

## Configuración

Todo se guarda en `~/.claude-orquestador/` (en Windows, `C:\Users\<usuario>\.claude-orquestador\`):

| Archivo | Qué es |
| --- | --- |
| `repos.json` | Repos cargados. Editable para ajustar nombre, rol o comando de tests. |
| `system-map.json` | Mapa del sistema. |
| `status.json` | Estado del último pedido. |
| `log.txt` | Detalle de todo lo que pasó. |

```json
{
  "repos": [
    { "name": "front", "path": "C:\\proyectos\\tienda\\front", "role": "frontend web (React)", "test": "npm test" },
    { "name": "back", "path": "C:\\proyectos\\tienda\\back", "role": "API backend (Express, :3000)", "test": "npm test" },
    { "name": "ia", "path": "C:\\proyectos\\tienda\\ia", "role": "servicio de IA (FastAPI, :8000)", "test": "python -m pytest -q" }
  ]
}
```

- `name`: único; es como se nombra el repo en el plan.
- `role`: qué es el repo; cuanto más claro, mejor plan.
- `test` (opcional): comando que verifica cada cambio. Se detecta solo para Node (`npm test`) y Python (`python -m pytest -q`).

## Problemas comunes

| Síntoma | Solución |
| --- | --- |
| No aparece el ícono del panel | Recargá VS Code. Revisá que la extensión esté habilitada en **Extensiones**. |
| *"necesita Claude Code"* al abrir VS Code | Instalá la extensión **Claude Code** (o el CLI `claude` con el instalador nativo) y recargá. |
| Claude Code no usa el orquestador | Abrí una conversación nueva. Corré `claude mcp list` y verificá que `orquestador` esté *Connected*. Si no aparece, recargá VS Code. |
| *"hay cambios sin commitear en: ..."* | Commiteá o descartá los cambios de esos repos y volvé a pedir. |
| *"los tests de X ya fallan antes de empezar"* | El pedido no arranca con tests rotos. Arreglalos o corregí el comando `test` en `repos.json`. |
| *"está esperando que lo apruebes o rechaces"* | Hay un pedido anterior pendiente: aprobalo o rechazalo en el panel. |
| El pedido figura *interrumpido* | Se cerró Claude Code mientras corría. Rechazalo para volver todo atrás y pedilo de nuevo. |
| Un repo dice *sin mapear* | Mirá el log (botón de log) y apretá **↻**. |

## Qué toca en tu máquina

- Registra el servidor MCP **`orquestador`** en Claude Code a nivel usuario (equivale a `claude mcp add -s user ...`;
  queda en `~/.claude.json`).
- Los agentes leen y modifican el código de los repos cargados a través de Claude Code (y por lo tanto de la API de Anthropic).
  No corren comandos: los tests los corre la extensión con el comando configurado en `repos.json`.
- Crea branches y, solo cuando aprobás, commits en esos repos. Nunca hace push.

## Desinstalar

1. Desinstalá la extensión desde **Extensiones**.
2. Quitá el servidor de Claude Code: `claude mcp remove -s user orquestador`.
3. (Opcional) Borrá la carpeta `~/.claude-orquestador/`.

## Limitaciones

- El chequeo de contratos compara método y ruta de las llamadas HTTP, no los campos.
- Si un paso falla porque a otro repo le falta algo que el plan no previó, el reintento no puede arreglarlo: el pedido se frena
  con el error y queda para que lo rechaces o lo corrijas a mano.
- Un pedido a la vez.

## Desarrollo

```
npm ci
npm run watch      # build continuo; F5 abre una ventana de VS Code con la extensión cargada
npm test           # tests en una instancia de VS Code
npm run vsix       # genera claude-orquestador.vsix
```

## Licencia

MIT
