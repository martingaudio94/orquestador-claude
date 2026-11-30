// Extractores deterministas: sin IA, con regex. Rápidos y gratis.
// Encuentran lo obvio; el agente del mapeo completa lo que se escape.
import * as fs from 'fs';
import * as path from 'path';

export interface Route { method: string; path: string; file: string }
export interface Call { method: string; url: string; file: string }

export interface Facts {
	dependencies: string[];
	env: string[];
	ports: number[];
	services: string[]; // servicios de docker-compose
	routes: Route[];    // endpoints que expone
	calls: Call[];      // llamadas HTTP que hace
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'venv', '.venv', '__pycache__', '.next', 'coverage']);
const SOURCE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.jsx', '.tsx', '.py']);
const MAX_FILE_BYTES = 500_000;

export function extractFacts(repoDir: string): Facts {
	const facts: Facts = { dependencies: [], env: [], ports: [], services: [], routes: [], calls: [] };
	const read = (f: string) => {
		const p = path.join(repoDir, f);
		return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined;
	};

	const pkg = read('package.json');
	if (pkg) {
		const json = JSON.parse(pkg);
		facts.dependencies.push(...Object.keys({ ...json.dependencies, ...json.devDependencies }));
	}
	const reqs = read('requirements.txt');
	if (reqs) {
		facts.dependencies.push(...reqs.split(/\r?\n/).map(l => l.trim().split(/[<>=~!;\[ ]/)[0]).filter(l => l && !l.startsWith('#') && !l.startsWith('-')));
	}
	const pyproject = read('pyproject.toml');
	if (pyproject) {
		const block = pyproject.match(/^dependencies\s*=\s*\[([\s\S]*?)\]/m)?.[1] ?? '';
		facts.dependencies.push(...[...block.matchAll(/["']([A-Za-z0-9_.-]+)/g)].map(m => m[1]));
	}

	const envExample = read('.env.example');
	if (envExample) {
		facts.env.push(...[...envExample.matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*=/gm)].map(m => m[1]));
	}

	const compose = read('docker-compose.yml') ?? read('docker-compose.yaml') ?? read('compose.yml') ?? read('compose.yaml');
	if (compose) {
		const services = compose.split(/^services:\s*$/m)[1] ?? '';
		facts.services.push(...[...services.matchAll(/^ {2}([\w.-]+):\s*$/gm)].map(m => m[1]));
		facts.ports.push(...[...compose.matchAll(/["']?(\d{2,5}):\d{2,5}["']?/g)].map(m => Number(m[1])));
	}

	for (const file of sourceFiles(repoDir)) {
		const rel = path.relative(repoDir, file).replace(/\\/g, '/');
		scanSource(fs.readFileSync(file, 'utf8'), rel, facts);
	}

	return {
		dependencies: unique(facts.dependencies),
		env: unique(facts.env),
		ports: unique(facts.ports).sort((a, b) => a - b),
		services: unique(facts.services),
		routes: uniqueBy(facts.routes, r => `${r.method} ${r.path} ${r.file}`),
		calls: uniqueBy(facts.calls, c => `${c.method} ${c.url} ${c.file}`),
	};
}

/** Busca rutas, llamadas, variables de entorno y puertos en un archivo de código. */
export function scanSource(src: string, file: string, facts: Facts): void {
	const add = <T>(list: T[], items: Iterable<T>) => list.push(...items);
	const verb = (s: string) => s.toUpperCase();

	// Express / Fastify / Koa: app.get('/x', ...), router.post("/x", ...)
	add(facts.routes, [...src.matchAll(/(?<!@)\b(?:app|router|server|api)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g)]
		.map(m => ({ method: verb(m[1]), path: m[2], file })));
	// FastAPI / Flask: @app.get("/x"), @router.post("/x"), @app.route("/x")
	add(facts.routes, [...src.matchAll(/@\w+\.(get|post|put|patch|delete|route)\(\s*['"]([^'"]+)['"]/g)]
		.map(m => ({ method: m[1] === 'route' ? 'ANY' : verb(m[1]), path: m[2], file })));
	// Django: path("x/", view)
	add(facts.routes, [...src.matchAll(/\b(?:re_)?path\(\s*r?['"]([^'"]*)['"]\s*,/g)]
		.map(m => ({ method: 'ANY', path: '/' + m[1], file })));

	// fetch("url") / fetch(`url`) — sin método explícito se asume GET
	add(facts.calls, [...src.matchAll(/\bfetch\(\s*['"`]([^'"`]+)['"`]\s*(,\s*\{[^}]*?method:\s*['"](\w+)['"])?/g)]
		.map(m => ({ method: verb(m[3] ?? 'GET'), url: m[1], file })));
	// axios.get(...), requests.post(...), httpx.put(...)
	add(facts.calls, [...src.matchAll(/\b(?:axios|requests|httpx|client|http)\.(get|post|put|patch|delete)\(\s*f?['"`]([^'"`]+)['"`]/g)]
		.map(m => ({ method: verb(m[1]), url: m[2], file })));

	// process.env.X, os.environ["X"], os.getenv("X"), os.environ.get("X")
	add(facts.env, [...src.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)|os\.(?:environ\[|getenv\(|environ\.get\()\s*['"]([A-Z][A-Z0-9_]*)['"]/g)]
		.map(m => m[1] ?? m[2]));

	// .listen(3000), port=8000, --port 8000, PORT || 3000
	add(facts.ports, [...src.matchAll(/(?:\.listen\(\s*|\bport\s*[=:]\s*|--port[ =]|PORT\s*(?:\|\||\?\?|or)\s*)(\d{2,5})\b/gi)]
		.map(m => Number(m[1])));
}

function* sourceFiles(dir: string): Generator<string> {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			if (!SKIP_DIRS.has(entry.name)) {
				yield* sourceFiles(full);
			}
		} else if (SOURCE_EXT.has(path.extname(entry.name)) && fs.statSync(full).size <= MAX_FILE_BYTES) {
			yield full;
		}
	}
}

const unique = <T>(xs: T[]) => [...new Set(xs)];
const uniqueBy = <T>(xs: T[], key: (x: T) => string) => [...new Map(xs.map(x => [key(x), x])).values()];
