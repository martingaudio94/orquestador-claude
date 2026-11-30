# Changelog

## 0.1.0

Primera versión pública.

- Panel lateral con los repos del sistema (globales, desde cualquier carpeta) y su mapa: endpoints expuestos y consumidos, modelos, puertos y variables de entorno.
- Pedidos desde el chat de Claude Code (servidor MCP `orquestador`): plan por repo, un agente por repo, tests y chequeo de contratos HTTP con reintentos.
- Branch `feature/<pedido>` coordinada en los repos que toca el pedido.
- Revisión en el panel: archivos cambiados por repo con diff, aprobar (commit) o rechazar (descarta los cambios y borra la branch).
