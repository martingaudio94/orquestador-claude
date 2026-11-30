import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { z } from 'zod';
import { runAgent } from './agent';
import { extractFacts, Facts } from './extractors';
import { Repo, Workspace } from './workspace';

export const MAP_FILE = 'system-map.json';

// Lo que devuelve el agente de cada repo (salida estructurada).
export const RepoMapSchema = z.object({
	summary: z.string().describe('Qué hace el repo, en una o dos frases'),
	exposes: z.array(z.object({
		method: z.string(),
		path: z.string(),
		file: z.string(),
		description: z.string(),
	})).describe('Endpoints HTTP que este repo expone'),
	consumes: z.array(z.object({
		method: z.string(),
		path: z.string().describe('Ruta llamada, sin host (ej: /api/users)'),
		target: z.string().describe('A quién llama: nombre del servicio, host o variable de entorno con la URL base'),
		file: z.string(),
	})).describe('Endpoints HTTP de otros servicios que este repo llama'),
	models: z.array(z.object({
		name: z.string(),
		fields: z.array(z.string()),
		file: z.string(),
	})).describe('Modelos de datos principales (DB, DTOs, schemas de request/response)'),
	ports: z.array(z.number()),
	env: z.array(z.string()).describe('Variables de entorno que usa'),
});

export type RepoMap = z.infer<typeof RepoMapSchema>;

export interface RepoEntry { role: string; hash: string; facts: Facts; map: RepoMap }
export interface SystemMap { generatedAt: string; repos: Record<string, RepoEntry> }

export type Log = (msg: string) => void;

/**
 * Mapea el sistema. Re-mapea solo los repos cuyo hash cambió respecto
 * del system-map.json existente; el resto se reutiliza.
 */
export async function mapSystem(root: string, ws: Workspace, log: Log): Promise<SystemMap> {
	const previous = readMap(root);
	const entries = await Promise.all(ws.repos.map(async (repo): Promise<[string, RepoEntry]> => {
		const dir = path.resolve(root, repo.path);
		const hash = repoHash(dir);
		const cached = previous?.repos[repo.name];
		if (cached && cached.hash === hash) {
			log(`${repo.name}: sin cambios, uso el mapa cacheado`);
			return [repo.name, cached];
		}
		log(`${repo.name}: extrayendo datos deterministas...`);
		const facts = extractFacts(dir);
		log(`${repo.name}: ${facts.routes.length} rutas, ${facts.calls.length} llamadas encontradas. Lanzando agente...`);
		const map = await mapRepoWithAgent(dir, repo, facts);
		log(`${repo.name}: listo`);
		return [repo.name, { role: repo.role, hash, facts, map }];
	}));

	const systemMap: SystemMap = { generatedAt: new Date().toISOString(), repos: Object.fromEntries(entries) };
	writeMap(root, systemMap);
	return systemMap;
}

/**
 * Actualiza la entrada de un repo con el mapa que devolvió el agente que lo modificó.
 * Los datos deterministas y el hash se recalculan (son baratos); no se vuelve a lanzar el agente de mapeo.
 */
export function updateRepoMap(root: string, systemMap: SystemMap, repo: Repo, map: RepoMap): void {
	const dir = path.resolve(root, repo.path);
	systemMap.repos[repo.name] = { role: repo.role, hash: repoHash(dir), facts: extractFacts(dir), map };
	systemMap.generatedAt = new Date().toISOString();
	writeMap(root, systemMap);
}

export function writeMap(root: string, systemMap: SystemMap): void {
	fs.writeFileSync(path.join(root, MAP_FILE), JSON.stringify(systemMap, null, 2) + '\n');
}

export function readMap(root: string): SystemMap | undefined {
	const file = path.join(root, MAP_FILE);
	return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
}

/** Hash del estado del repo: commit actual + cambios sin commitear. Sin git → siempre distinto. */
export function repoHash(dir: string): string {
	const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
	try {
		const state = git('rev-parse', 'HEAD') + git('status', '--porcelain') + git('diff', 'HEAD');
		return createHash('sha256').update(state).digest('hex').slice(0, 16);
	} catch {
		return 'nogit-' + Date.now();
	}
}

async function mapRepoWithAgent(dir: string, repo: Repo, facts: Facts): Promise<RepoMap> {
	const prompt = [
		`Analizá el repo "${repo.name}" (rol: ${repo.role}) que está en el directorio actual.`,
		'Es parte de un sistema de varios repos que se comunican por HTTP.',
		'Necesito: endpoints que expone, endpoints de otros servicios que llama, modelos de datos, puertos y variables de entorno.',
		'Ya extraje esto con regex (puede estar incompleto o tener falsos positivos; verificalo y completalo):',
		JSON.stringify(facts, null, 2),
		'Sé breve: leé solo los archivos necesarios. Las rutas de archivos, relativas a la raíz del repo.',
	].join('\n\n');

	const tools = ['Read', 'Glob', 'Grep'];
	try {
		return await runAgent(prompt, {
			cwd: dir,
			tools,               // restringe las herramientas disponibles: solo lectura
			allowedTools: tools, // y las auto-aprueba (no hay nadie para aceptar permisos)
			maxTurns: 40,
		}, RepoMapSchema);
	} catch (e) {
		throw new Error(`mapeo de ${repo.name}: ${e instanceof Error ? e.message : e}`);
	}
}
