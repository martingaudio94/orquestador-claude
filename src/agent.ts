import type { Options } from '@anthropic-ai/claude-agent-sdk' with { 'resolution-mode': 'import' };
import { z } from 'zod';

/** Variable de entorno con la ruta al ejecutable de Claude Code (la setea la extensión y la recibe el servidor MCP). */
export const CLAUDE_ENV = 'ORQUESTADOR_CLAUDE';

/**
 * Corre un agente hasta el final y devuelve su resultado.
 * Con `schema`, pide salida estructurada y la valida con zod; sin `schema`, devuelve el texto final.
 */
export async function runAgent(prompt: string, options: Options): Promise<string>;
export async function runAgent<T>(prompt: string, options: Options, schema: z.ZodType<T>): Promise<T>;
export async function runAgent<T>(prompt: string, options: Options, schema?: z.ZodType<T>): Promise<T | string> {
	// El SDK es solo ESM; desde nuestro bundle CJS se carga con import() dinámico.
	const { query } = await import('@anthropic-ai/claude-agent-sdk');

	// No empaquetamos el binario de Claude Code: usamos el que tiene instalado el usuario (lo resuelve extension.ts).
	const claude = process.env[CLAUDE_ENV];
	if (!claude) {
		throw new Error('no encontré Claude Code: instalá la extensión "Claude Code" (o el CLI `claude`) y recargá VS Code');
	}
	options = { ...options, pathToClaudeCodeExecutable: claude };

	if (schema) {
		// Sin "$schema": el CLI no reconoce el draft 2020-12 que declara zod.
		const { $schema: _, ...jsonSchema } = z.toJSONSchema(schema);
		options = { ...options, outputFormat: { type: 'json_schema', schema: jsonSchema } };
	}

	for await (const msg of query({ prompt, options })) {
		if (msg.type === 'result') {
			if (msg.subtype !== 'success') {
				throw new Error(`el agente falló (${msg.subtype})`);
			}
			return schema ? schema.parse(msg.structured_output) : msg.result;
		}
	}
	throw new Error('el agente terminó sin resultado');
}
