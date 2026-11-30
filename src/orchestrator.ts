import { execFileSync, execSync } from 'child_process';
import * as path from 'path';
import { z } from 'zod';
import { runAgent } from './agent';
import { checkContracts } from './contracts';
import { Log, RepoMap, RepoMapSchema, SystemMap, updateRepoMap } from './mapper';
import { Repo, Workspace } from './workspace';

const PlanSchema = z.object({
	steps: z.array(z.object({
		repo: z.string().describe('Nombre exacto del repo, tal como aparece en el mapa'),
		instruction: z.string().describe('Qué cambiar en ese repo, con el contrato exacto: método, ruta, nombres y tipos de campos'),
	})).describe('Un paso por repo que haya que tocar, ordenados: productor del dato → quien lo expone → quien lo consume'),
});

export type Plan = z.infer<typeof PlanSchema>;
export interface StepResult { repo: string; summary: string }
export type StepState = 'pending' | 'running' | 'done' | 'error';

// Lo que devuelve cada agente que ejecuta un paso: su resumen y el mapa de su repo ya actualizado.
const StepOutputSchema = z.object({
	summary: z.string().describe('Resumen breve de lo que cambiaste (archivos y contrato)'),
	map: RepoMapSchema.describe('El mapa de TU repo después de tus cambios: el mapa actual de tu repo con tus cambios aplicados'),
});

/** Falla si algún repo tiene cambios sin commitear: no mezclamos trabajo del usuario con el de los agentes. */
export function assertClean(root: string, ws: Workspace): void {
	const dirty = ws.repos.filter(r =>
		execFileSync('git', ['status', '--porcelain'], { cwd: path.resolve(root, r.path), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== '');
	if (dirty.length) {
		throw new Error(`hay cambios sin commitear en: ${dirty.map(r => r.name).join(', ')}`);
	}
}

export async function makePlan(request: string, map: SystemMap, ws: Workspace): Promise<Plan> {
	const prompt = [
		'Sos el orquestador de un sistema de varios repos. Este es el mapa del sistema:',
		JSON.stringify(mapForPrompt(map), null, 2),
		`Pedido del usuario: ${request}`,
		'Armá el plan: solo los repos que hay que tocar, un paso por repo, en orden de dependencia',
		'(primero quien produce el dato, después quien lo expone, al final quien lo consume).',
		'Cada instrucción debe fijar el contrato exacto (método, ruta, nombres y tipos de campos),',
		'para que todos los repos coincidan aunque cada agente vea solo su repo.',
	].join('\n\n');

	const plan = await runAgent(prompt, { tools: [], maxTurns: 5 }, PlanSchema);
	validatePlan(plan, ws);
	return plan;
}

export function validatePlan(plan: Plan, ws: Workspace): void {
	const names = new Set(ws.repos.map(r => r.name));
	const seen = new Set<string>();
	if (!plan.steps.length) {
		throw new Error('el plan no tiene pasos');
	}
	for (const { repo } of plan.steps) {
		if (!names.has(repo)) {
			throw new Error(`el plan menciona un repo que no existe: ${repo}`);
		}
		if (seen.has(repo)) {
			throw new Error(`el plan tiene dos pasos para el mismo repo: ${repo}`);
		}
		seen.add(repo);
	}
}

const MAX_RETRIES = 3;
const TEST_TIMEOUT_MS = 5 * 60_000;

/**
 * Ejecuta los pasos en orden; cada agente ve el mapa, el pedido y lo que hicieron los pasos anteriores.
 * Después de cada paso verifica (tests del repo + contratos) y, si falla, el agente corrige hasta MAX_RETRIES veces.
 * Cada paso verificado actualiza en system-map.json el mapa de su repo con lo que devolvió el mismo agente:
 * no hace falta volver a mapear el repo.
 */
export async function runPlan(
	root: string, request: string, plan: Plan, map: SystemMap, ws: Workspace, log: Log,
	onStep: (index: number, state: StepState) => void = () => {},
): Promise<StepResult[]> {
	// Línea de base: no arrancamos en rojo, y las violaciones que ya existían no cuentan.
	for (const step of plan.steps) {
		const repo = ws.repos.find(r => r.name === step.repo)!;
		const failure = runTests(root, repo);
		if (failure) {
			throw new Error(`los tests de ${repo.name} ya fallan antes de empezar; arreglalos primero:\n${failure}`);
		}
	}
	const baseline = new Set(checkContracts(root, ws));

	const results: StepResult[] = [];
	for (const [i, step] of plan.steps.entries()) {
		const repo = ws.repos.find(r => r.name === step.repo)!;
		const label = `Paso ${i + 1}/${plan.steps.length} (${repo.name})`;
		log(`${label}: ${step.instruction}`);
		onStep(i, 'running');

		const prompt = [
			`Trabajás en el repo "${repo.name}" (rol: ${repo.role}), que es el directorio actual.`,
			'Es parte de un sistema de varios repos. Mapa del sistema:',
			JSON.stringify(mapForPrompt(map), null, 2),
			`Pedido general del usuario: ${request}`,
			results.length ? `Lo que ya hicieron los pasos anteriores:\n${results.map(r => `- ${r.repo}: ${r.summary}`).join('\n')}` : '',
			`Tu tarea en este repo: ${step.instruction}`,
			'Respetá exactamente el contrato de la tarea. Tocá solo este repo.',
			'No podés correr comandos: al terminar, la extensión corre los tests del repo y chequea los contratos HTTP.',
			`Al terminar, devolvé un resumen breve y el mapa de "${repo.name}" actualizado: partí de su entrada en el mapa de arriba y aplicale solo tus cambios.`,
		].filter(Boolean).join('\n\n');

		let feedback = '';
		for (let attempt = 0; ; attempt++) {
			const { summary, map: repoMap } = await runRepoAgent(root, repo, feedback ? `${prompt}\n\n${feedback}` : prompt);
			const problems = verifyStep(root, ws, repo, baseline);
			if (!problems.length) {
				updateRepoMap(root, map, repo, repoMap); // los pasos siguientes ya ven el mapa nuevo
				log(`${label} listo y verificado: ${summary}`);
				results.push({ repo: repo.name, summary });
				onStep(i, 'done');
				break;
			}
			log(`${label}: la verificación falló (intento ${attempt + 1}):\n${problems.join('\n')}`);
			if (attempt === MAX_RETRIES) {
				onStep(i, 'error');
				throw new Error(`${label} sigue fallando después de ${MAX_RETRIES} reintentos. Los cambios quedaron sin commitear para revisar.`);
			}
			feedback = [
				'IMPORTANTE: ya hiciste un intento de esta tarea (los cambios están en el repo) y la verificación falló.',
				'Corregí el problema sin deshacer lo que está bien:',
				problems.join('\n'),
			].join('\n');
		}
	}

	// Chequeo final del sistema entero: un repo fuera del plan puede seguir llamando a algo que cambió.
	const broken = checkContracts(root, ws).filter(v => !baseline.has(v));
	if (broken.length) {
		throw new Error(`el sistema quedó con contratos rotos:\n${broken.join('\n')}`);
	}
	return results;
}

function runRepoAgent(root: string, repo: Repo, prompt: string): Promise<{ summary: string; map: RepoMap }> {
	const tools = ['Read', 'Edit', 'Write', 'Glob', 'Grep'];
	return runAgent(prompt, {
		cwd: path.resolve(root, repo.path),
		tools,
		allowedTools: tools,
		permissionMode: 'acceptEdits',
		maxTurns: 80,
	}, StepOutputSchema);
}

/** Problemas después de un paso: tests del repo + llamadas de este repo sin endpoint (las nuevas). */
function verifyStep(root: string, ws: Workspace, repo: Repo, baseline: Set<string>): string[] {
	const problems: string[] = [];
	const failure = runTests(root, repo);
	if (failure) {
		problems.push(`Fallan los tests (\`${repo.test}\`):\n${failure}`);
	}
	const broken = checkContracts(root, ws, repo.name).filter(v => !baseline.has(v));
	if (broken.length) {
		problems.push(`Contratos rotos (llamadas sin endpoint que las atienda):\n${broken.join('\n')}`);
	}
	return problems;
}

/** Corre los tests del repo. Devuelve undefined si pasan (o no hay comando), o el final de la salida si fallan. */
export function runTests(root: string, repo: Repo): string | undefined {
	if (!repo.test) {
		return undefined;
	}
	try {
		execSync(repo.test, { cwd: path.resolve(root, repo.path), encoding: 'utf8', timeout: TEST_TIMEOUT_MS, stdio: 'pipe' });
		return undefined;
	} catch (e) {
		const err = e as { stdout?: string; stderr?: string; message: string };
		const output = `${err.stdout ?? ''}${err.stderr ?? ''}`.trim() || err.message;
		return output.slice(-3000);
	}
}

/** El mapa sin los datos crudos de los extractores: lo que el agente ya resumió alcanza. */
export function mapForPrompt(map: SystemMap) {
	return Object.fromEntries(Object.entries(map.repos).map(([name, e]) => [name, { role: e.role, ...e.map }]));
}
