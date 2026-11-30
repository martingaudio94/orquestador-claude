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

- **Claude Code**: la extensión oficial de VS Code o el CLI `claude`, con su autenticación configurada.
  Para usarla con una API key de Anthropic, definí la variable de entorno `ANTHROPIC_API_KEY`.
- **git**, y cada repo del sistema tiene que ser un repo git.

## Uso

1. **Cargar los repos**: abrí el ícono **Claude Orquestador** de la barra de actividades y apretá **+**. Elegí las carpetas
   de los repos; pueden estar en cualquier lado. La lista es global: la ves sin importar qué carpeta tengas abierta.
   Al agregarlos se mapean solos; **↻** vuelve a mapear.
2. **Pedir un cambio**: en el chat de Claude Code (en una conversación nueva), pedí el cambio normalmente, por ejemplo:
   *"agregá un campo `confidence` a la respuesta de /predict y mostralo en el front"*.
   Claude usa la herramienta `ejecutar_pedido` del orquestador. Los repos tienen que estar sin cambios sin commitear.
3. **Seguir el progreso** en la vista **Último pedido**: cada paso con su estado.
4. **Revisar**: al terminar, la vista lista los archivos cambiados de cada repo; clic en uno abre el diff.
5. **Aprobar o rechazar** con los botones de la vista, o pidiéndoselo a Claude Code:
   - **Aprobar**: commit en todos los repos, en la branch del pedido (el merge o push lo hacés vos).
   - **Rechazar**: descarta los cambios, vuelve cada repo a su branch original y borra la branch del pedido.

Hasta que no apruebes o rechaces un pedido, no se puede lanzar otro.

También podés preguntarle a Claude Code sobre el sistema (*"¿qué endpoints expone back?"*): usa la herramienta `ver_sistema`.

## Configuración

Todo se guarda en `~/.claude-orquestador/`:

| Archivo | Qué es |
| --- | --- |
| `repos.json` | Repos cargados. Editable desde el menú **...** de la vista Repos para ajustar el rol o el comando de tests. |
| `system-map.json` | Mapa del sistema (también desde el menú **...**). |
| `status.json` | Estado del último pedido. |
| `log.txt` | Detalle de todo lo que pasó (botón de log en la vista Último pedido). |

```json
{ "repos": [{ "name": "back", "path": "/home/yo/sistema/back", "role": "API backend (Express)", "test": "npm test" }] }
```

`test` es opcional: es el comando que verifica cada cambio. Se detecta solo para proyectos Node (`npm test`) y Python (pytest).

## Qué toca en tu máquina

- Registra el servidor MCP **`orquestador`** en Claude Code a nivel usuario (equivale a `claude mcp add -s user ...`, queda en
  `~/.claude.json`). Para quitarlo: `claude mcp remove -s user orquestador`.
- Los agentes leen y modifican el código de los repos cargados a través de Claude Code (y por lo tanto de la API de Anthropic).
  No corren comandos: los tests los corre la extensión con el comando configurado en `repos.json`.

## Limitaciones

- El chequeo de contratos compara método y ruta de las llamadas HTTP, no los campos.
- Si un paso falla porque a otro repo le falta algo que el plan no previó, el reintento no puede arreglarlo: el pedido se frena
  con el error y queda para que lo rechaces o lo corrijas a mano.

## Licencia

MIT
