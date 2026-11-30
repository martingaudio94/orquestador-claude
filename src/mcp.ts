/**
 * Servidor MCP (stdio) que Claude Code levanta por su cuenta: así los pedidos se hacen desde su chat.
 * La extensión lo registra con `claude mcp add` (ver extension.ts). Ojo: stdout es el canal MCP,
 * nunca escribir ahí (el log va a ~/.claude-orquestador/log.txt).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { readMap } from './mapper';
import { mapForPrompt } from './orchestrator';
import { approveRequest, executeRequest, rejectRequest } from './request';
import { readWorkspace, SYSTEM_DIR } from './workspace';

const server = new McpServer({ name: 'orquestador', version: '0.0.1' }, {
	instructions: [
		'Orquesta cambios que cruzan varios repos conectados (front, back, IA...) cargados en el panel "Claude Orquestador" de VS Code.',
		'Si el usuario pide un cambio que toca esos repos, usá ejecutar_pedido en vez de editar los archivos vos:',
		'arma el plan, cambia cada repo con su propio agente y verifica tests y contratos HTTP entre repos.',
		'Para preguntas sobre cómo está armado el sistema, usá ver_sistema.',
	].join(' '),
});

const text = (t: string, isError = false) => ({ content: [{ type: 'text' as const, text: t }], isError });

server.registerTool('ver_sistema', {
	description: 'Devuelve los repos cargados y el mapa del sistema: endpoints que expone y consume cada repo, modelos, puertos y variables de entorno.',
}, async () => {
	const ws = readWorkspace();
	if (!ws.repos.length) {
		return text('No hay repos cargados. El usuario los agrega desde el panel "Claude Orquestador" de VS Code.');
	}
	// Solo los repos cargados: el mapa puede tener todavía repos que se quitaron del panel (se limpian al re-mapear).
	const map = readMap(SYSTEM_DIR);
	const repos = map && Object.fromEntries(Object.entries(map.repos).filter(([name]) => ws.repos.some(r => r.name === name)));
	return text(JSON.stringify({ repos: ws.repos, mapa: repos ? mapForPrompt({ ...map, repos }) : 'todavía no se mapeó (botón "Mapear" del panel)' }, null, 2));
});

server.registerTool('ejecutar_pedido', {
	description: [
		'Implementa un cambio en el sistema de varios repos: arma un plan por repo, cada repo lo cambia un agente propio,',
		'y verifica tests y contratos HTTP con reintentos. Tarda varios minutos. Los repos tienen que estar sin cambios sin commitear.',
		'Crea la branch feature/<slug> en cada repo que toca y deja los cambios sin commitear para que el usuario',
		'los revise y apruebe o rechace. El progreso se ve en el panel de VS Code.',
	].join(' '),
	inputSchema: { pedido: z.string().describe('El pedido del usuario, completo y con todos los detalles que dio') },
}, async ({ pedido }) => {
	try {
		return text(await executeRequest(pedido));
	} catch (e) {
		return text(`El pedido falló: ${e instanceof Error ? e.message : e}`, true);
	}
});

const review = (name: string, description: string, action: () => string) =>
	server.registerTool(name, { description }, async () => {
		try {
			return text(action());
		} catch (e) {
			return text(`No se pudo: ${e instanceof Error ? e.message : e}`, true);
		}
	});

review('aprobar_pedido',
	'Aprueba el último pedido: hace commit de sus cambios en la branch feature/<slug> de cada repo. Usala SOLO si el usuario lo pide explícitamente.',
	approveRequest);
review('rechazar_pedido',
	'Rechaza el último pedido: descarta sus cambios, vuelve cada repo a su branch original y borra la branch. Usala SOLO si el usuario lo pide explícitamente.',
	rejectRequest);

server.connect(new StdioServerTransport());
