import * as fs from 'fs';
import * as path from 'path';
import { changedFiles, currentRef, freeBranchName, git } from './git';
import { mapSystem, readMap, repoHash, writeMap } from './mapper';
import { assertClean, makePlan, runPlan, StepState } from './orchestrator';
import { log, readWorkspace, SYSTEM_DIR } from './workspace';

export const STATUS_FILE = 'status.json';

/** Estado del último pedido: lo escribe el servidor MCP y lo muestra el panel. */
export interface Status {
	request: string;
	state: 'running' | 'done' | 'error';
	pid: number;
	steps: { repo: string; instruction: string; state: StepState }[];
	error?: string;
	branch?: string; // feature/<slug>, la misma en todos los repos del plan
	repos?: { name: string; path: string; base: string }[]; // repos con la branch creada; base = a dónde volver si se rechaza
	review?: 'pending' | 'approved' | 'rejected';
}

export function readStatus(): Status | undefined {
	const file = path.join(SYSTEM_DIR, STATUS_FILE);
	try {
		return JSON.parse(fs.readFileSync(file, 'utf8'));
	} catch {
		return undefined; // no existe o se está escribiendo justo ahora
	}
}

function writeStatus(status: Status): void {
	fs.mkdirSync(SYSTEM_DIR, { recursive: true });
	fs.writeFileSync(path.join(SYSTEM_DIR, STATUS_FILE), JSON.stringify(status, null, 2) + '\n');
}

/** Un estado "running" cuyo proceso ya no existe quedó cortado (se cerró Claude Code, por ejemplo). */
export function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Ejecuta un pedido de punta a punta y devuelve un resumen para Claude Code. */
export async function executeRequest(request: string): Promise<string> {
	const current = readStatus();
	if (current?.state === 'running' && isAlive(current.pid)) {
		throw new Error(`ya hay un pedido en curso: "${current.request}"`);
	}
	if (current?.review === 'pending') {
		throw new Error(`el pedido anterior ("${current.request}") está esperando que lo apruebes o rechaces`);
	}
	const ws = readWorkspace();
	if (!ws.repos.length) {
		throw new Error('no hay repos cargados: agregalos desde el panel "Claude Orquestador" de VS Code');
	}

	const status: Status = { request, state: 'running', pid: process.pid, steps: [] };
	writeStatus(status);
	try {
		log(`Pedido: ${request}`);
		assertClean(SYSTEM_DIR, ws);
		const map = await mapSystem(SYSTEM_DIR, ws, log); // usa la caché si nada cambió
		const plan = await makePlan(request, map, ws);
		log(`Plan:\n${plan.steps.map((s, i) => `  ${i + 1}. [${s.repo}] ${s.instruction}`).join('\n')}`);
		status.steps = plan.steps.map(s => ({ ...s, state: 'pending' }));

		// Branch coordinada: la misma feature/<slug> en cada repo del plan.
		const repos = plan.steps.map(s => ws.repos.find(r => r.name === s.repo)!);
		const dirs = repos.map(r => path.resolve(SYSTEM_DIR, r.path));
		status.branch = freeBranchName(dirs, request);
		status.repos = repos.map((r, i) => ({ name: r.name, path: dirs[i], base: currentRef(dirs[i]) }));
		status.review = 'pending'; // desde acá hay algo que aprobar o descartar, aunque después falle
		writeStatus(status);
		for (const dir of dirs) {
			git(dir, 'checkout', '-b', status.branch);
		}
		log(`Branch ${status.branch} creada en: ${repos.map(r => r.name).join(', ')}`);

		const results = await runPlan(SYSTEM_DIR, request, plan, map, ws, log, (i, state) => {
			status.steps[i].state = state;
			writeStatus(status);
		});
		status.state = 'done';
		writeStatus(status);
		log('Pedido terminado.');
		return [
			'Pedido terminado y verificado (tests de cada repo + contratos HTTP).',
			...results.map(r => `- ${r.repo}: ${r.summary}`),
			`Los cambios quedaron sin commitear en la branch ${status.branch} de: ${results.map(r => r.repo).join(', ')}.`,
			'El usuario los revisa en el panel "Claude Orquestador" de VS Code y los aprueba (commit) o rechaza (se descartan).',
		].join('\n');
	} catch (e) {
		status.state = 'error';
		status.error = e instanceof Error ? e.message : String(e);
		writeStatus(status);
		log(`Error: ${status.error}`);
		throw e;
	}
}

type Review = Status & { repos: NonNullable<Status['repos']>; branch: string };

function pendingReview(): Review {
	const status = readStatus();
	if (!status || status.review !== 'pending' || !status.repos || !status.branch) {
		throw new Error('no hay ningún pedido esperando aprobación');
	}
	if (status.state === 'running' && isAlive(status.pid)) {
		throw new Error('el pedido todavía está en curso');
	}
	return status as Review;
}

/** Commit en todos los repos del pedido (los que tienen cambios). Quedan parados en la branch del pedido. */
export function approveRequest(): string {
	const status = pendingReview();
	const map = readMap(SYSTEM_DIR);
	const message = `${status.request.split('\n')[0].slice(0, 72)}\n\n${status.request}`;
	const committed: string[] = [];
	for (const repo of status.repos) {
		if (!changedFiles(repo.path).length) {
			continue;
		}
		git(repo.path, 'add', '-A');
		git(repo.path, 'commit', '-m', message);
		committed.push(repo.name);
		// El mapa de un paso verificado ya describe este contenido: solo cambia el hash (commit nuevo), no hace falta re-mapear.
		const entry = map?.repos[repo.name];
		if (entry && status.steps.find(s => s.repo === repo.name)?.state === 'done') {
			entry.hash = repoHash(repo.path);
		}
	}
	if (map) {
		writeMap(SYSTEM_DIR, map);
	}
	status.review = 'approved';
	writeStatus(status);
	const text = committed.length ? `Commit en ${status.branch} de: ${committed.join(', ')}.` : 'No había cambios para commitear.';
	log(`Aprobado. ${text}`);
	return text;
}

/** Descarta los cambios, vuelve cada repo a su branch original y borra la branch del pedido. */
export function rejectRequest(): string {
	const status = pendingReview();
	for (const repo of status.repos) {
		git(repo.path, 'reset', '--hard');
		git(repo.path, 'clean', '-fd'); // no toca lo ignorado (node_modules, .venv...)
		git(repo.path, 'checkout', repo.base);
		try {
			git(repo.path, 'branch', '-D', status.branch);
		} catch {
			// no llegó a crearse en este repo
		}
	}
	status.review = 'rejected';
	writeStatus(status);
	const text = `Cambios descartados y branch ${status.branch} borrada en: ${status.repos.map(r => r.name).join(', ')}.`;
	log(`Rechazado. ${text}`);
	return text;
}
