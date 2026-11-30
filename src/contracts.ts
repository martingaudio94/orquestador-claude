// Chequeo de contratos DETERMINISTA: cada llamada HTTP de un repo tiene que
// coincidir (método + ruta) con algún endpoint que exponga algún repo del sistema.
import * as path from 'path';
import { Call, extractFacts, Route } from './extractors';
import { Workspace } from './workspace';

/** Llamadas sin endpoint que las atienda, como textos "repo: MÉTODO /ruta (archivo)". */
export function findViolations(calls: Record<string, Call[]>, routes: Route[]): string[] {
	const violations: string[] = [];
	for (const [repo, repoCalls] of Object.entries(calls)) {
		for (const call of repoCalls) {
			const p = callPath(call.url);
			if (p !== undefined && !routes.some(r => matches(call.method, p, r))) {
				violations.push(`${repo}: ${call.method} ${p} (${call.file}) no lo expone ningún repo`);
			}
		}
	}
	return violations;
}

/** Corre los extractores y busca violaciones. Con `onlyRepo`, revisa solo las llamadas de ese repo. */
export function checkContracts(root: string, ws: Workspace, onlyRepo?: string): string[] {
	const facts = Object.fromEntries(ws.repos.map(r => [r.name, extractFacts(path.resolve(root, r.path))]));
	const routes = Object.values(facts).flatMap(f => f.routes);
	const calls = Object.fromEntries(Object.entries(facts)
		.filter(([name]) => !onlyRepo || name === onlyRepo)
		.map(([name, f]) => [name, f.calls]));
	return findViolations(calls, routes);
}

/**
 * Ruta de una URL de llamada, o undefined si no apunta a nuestro sistema.
 * `${API_URL}/api/x` → `/api/x`; `http://localhost:3000/a?b=1` → `/a`; `https://api.github.com/x` → undefined (externo).
 */
export function callPath(url: string): string | undefined {
	let u = url.replace(/^(\$\{[^}]+\}|\{[^}]+\})/, ''); // base URL en variable: ${API_URL}, {IA_URL}
	const host = u.match(/^https?:\/\/([^/:?#]+)/i)?.[1];
	if (host) {
		const internal = host === 'localhost' || host === '127.0.0.1' || !host.includes('.'); // localhost o nombre de servicio docker
		if (!internal) {
			return undefined;
		}
		u = u.replace(/^https?:\/\/[^/?#]+/i, '');
	}
	u = u.split(/[?#]/)[0];
	return u.startsWith('/') ? u : undefined;
}

function matches(method: string, callPathValue: string, route: Route): boolean {
	if (route.method !== 'ANY' && route.method !== method) {
		return false;
	}
	const a = segments(callPathValue);
	const b = segments(route.path);
	return a.length === b.length && a.every((s, i) => s === b[i] || isParam(s) || isParam(b[i]));
}

const segments = (p: string) => p.split('/').filter(Boolean);
// :id, {id}, ${id}, <id>, <int:id>
const isParam = (s: string) => /^(:\w+|\$?\{[^}]+\}|<[^>]+>)$/.test(s);
