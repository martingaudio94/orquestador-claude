import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { z } from 'zod';

/**
 * Todo el estado del sistema es global (no depende de la carpeta abierta en VS Code):
 * lo comparten el panel de la extensión y el servidor MCP que usa Claude Code.
 */
export const SYSTEM_DIR = path.join(os.homedir(), '.claude-orquestador');
export const WORKSPACE_FILE = 'repos.json';
export const LOG_FILE = 'log.txt';

const RepoSchema = z.object({
	name: z.string(),
	path: z.string(), // ruta absoluta (en los tests puede ser relativa a la raíz)
	role: z.string(),
	test: z.string().optional(), // comando de tests del repo
});

const WorkspaceSchema = z.object({ repos: z.array(RepoSchema) });

export type Repo = z.infer<typeof RepoSchema>;
export type Workspace = z.infer<typeof WorkspaceSchema>;

export function readWorkspace(): Workspace {
	const file = path.join(SYSTEM_DIR, WORKSPACE_FILE);
	if (!fs.existsSync(file)) {
		return { repos: [] };
	}
	return WorkspaceSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

export function writeWorkspace(ws: Workspace): void {
	fs.mkdirSync(SYSTEM_DIR, { recursive: true });
	fs.writeFileSync(path.join(SYSTEM_DIR, WORKSPACE_FILE), JSON.stringify(ws, null, 2) + '\n');
}

/** Agrega al log compartido (~/.claude-orquestador/log.txt). */
export function log(msg: string): void {
	fs.mkdirSync(SYSTEM_DIR, { recursive: true });
	fs.appendFileSync(path.join(SYSTEM_DIR, LOG_FILE), `[${new Date().toLocaleString()}] ${msg}\n`);
}

/** Arma la entrada de un repo a partir de su carpeta, adivinando el comando de tests. */
export function repoFromFolder(folder: string): Repo {
	const name = path.basename(folder);
	return { name, path: folder, role: name, test: detectTestCommand(folder) };
}

function detectTestCommand(folder: string): string | undefined {
	const pkg = path.join(folder, 'package.json');
	if (fs.existsSync(pkg) && JSON.parse(fs.readFileSync(pkg, 'utf8')).scripts?.test) {
		return 'npm test';
	}
	if (['pyproject.toml', 'requirements.txt', 'pytest.ini'].some(f => fs.existsSync(path.join(folder, f)))) {
		return 'python -m pytest -q';
	}
	return undefined;
}
