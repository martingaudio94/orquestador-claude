import { execFile, execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import * as vscode from 'vscode';
import { CLAUDE_ENV } from './agent';
import { MAP_FILE, mapSystem, readMap } from './mapper';
import { StepState } from './orchestrator';
import { Change, changedFiles, headContent } from './git';
import { approveRequest, isAlive, readStatus, rejectRequest } from './request';
import { log, LOG_FILE, readWorkspace, repoFromFolder, SYSTEM_DIR, WORKSPACE_FILE, writeWorkspace } from './workspace';

const MCP_NAME = 'orquestador';

export function activate(context: vscode.ExtensionContext) {
	fs.mkdirSync(SYSTEM_DIR, { recursive: true });
	const repos = new Tree(repoItems);
	const request = new Tree(requestItems);

	// El servidor MCP escribe status.json y el mapa en otro proceso: refrescamos el panel cuando cambian.
	let timer: NodeJS.Timeout | undefined;
	const watcher = fs.watch(SYSTEM_DIR, (_, file) => {
		if (file?.endsWith('.json')) {
			clearTimeout(timer);
			timer = setTimeout(() => { repos.refresh(); request.refresh(); }, 200);
		}
	});

	context.subscriptions.push(
		{ dispose: () => watcher.close() },
		vscode.window.registerTreeDataProvider('CORE.repos', repos),
		vscode.window.registerTreeDataProvider('CORE.request', request),
		vscode.commands.registerCommand('CORE.addRepos', () => guard(addRepos)),
		vscode.commands.registerCommand('CORE.removeRepo', (item: vscode.TreeItem) => guard(async () => removeRepo(String(item.id)))),
		vscode.commands.registerCommand('CORE.mapSystem', () => guard(mapAll)),
		vscode.commands.registerCommand('CORE.editRepos', () => open(WORKSPACE_FILE)),
		vscode.commands.registerCommand('CORE.showMap', () => open(MAP_FILE)),
		vscode.commands.registerCommand('CORE.showLog', () => open(LOG_FILE)),
		vscode.commands.registerCommand('CORE.approve', () => guard(() => review('approve'))),
		vscode.commands.registerCommand('CORE.reject', () => guard(() => review('reject'))),
		vscode.commands.registerCommand('CORE.refresh', () => { repos.refresh(); request.refresh(); }),
		vscode.workspace.registerTextDocumentContentProvider(HEAD_SCHEME, headProvider),
	);
	const claude = findClaude();
	if (!claude) {
		vscode.window.showErrorMessage('Claude Orquestador necesita Claude Code: instalá la extensión "Claude Code" (o el CLI `claude`) y recargá VS Code.');
		return;
	}
	process.env[CLAUDE_ENV] = claude; // para los agentes que se lanzan desde el panel (mapeo)
	guard(() => registerMcp(context.asAbsolutePath(path.join('dist', 'mcp.js')), claude));
}

/** Ejecutable de Claude Code: primero el de la extensión oficial de VS Code, si no el CLI del PATH. */
function findClaude(): string | undefined {
	const win = process.platform === 'win32';
	const ext = vscode.extensions.getExtension('anthropic.claude-code');
	const bundled = ext && path.join(ext.extensionPath, 'resources', 'native-binary', win ? 'claude.exe' : 'claude');
	if (bundled && fs.existsSync(bundled)) {
		return bundled;
	}
	try {
		return execFileSync(win ? 'where' : 'which', ['claude'], { encoding: 'utf8' })
			.split(/\r?\n/).map(p => p.trim())
			.find(p => p && (!win || p.toLowerCase().endsWith('.exe'))); // un .cmd de npm no se puede lanzar sin shell
	} catch {
		return undefined;
	}
}

export function deactivate() {}

async function addRepos(): Promise<void> {
	const folders = await vscode.window.showOpenDialog({
		canSelectFolders: true,
		canSelectFiles: false,
		canSelectMany: true,
		defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
		openLabel: 'Agregar al sistema',
	});
	if (!folders?.length) {
		return;
	}
	const ws = readWorkspace();
	for (const folder of folders) {
		const repo = repoFromFolder(folder.fsPath);
		if (ws.repos.some(r => path.resolve(r.path) === path.resolve(repo.path))) {
			continue;
		}
		if (ws.repos.some(r => r.name === repo.name)) {
			throw new Error(`ya hay un repo llamado "${repo.name}"; cambiale el nombre en ${WORKSPACE_FILE} (menú "...")`);
		}
		ws.repos.push(repo);
	}
	writeWorkspace(ws);
	await mapAll();
}

function removeRepo(name: string): void {
	const ws = readWorkspace();
	writeWorkspace({ repos: ws.repos.filter(r => r.name !== name) });
}

async function mapAll(): Promise<void> {
	await vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Notification, title: 'Mapeando el sistema (ver log)...' },
		() => mapSystem(SYSTEM_DIR, readWorkspace(), log), // solo re-mapea los repos que cambiaron
	);
}

/**
 * Registra el servidor MCP en Claude Code (scope usuario), o lo actualiza si cambió alguna ruta.
 * Se ejecuta con el propio VS Code como Node (ELECTRON_RUN_AS_NODE): el usuario no necesita Node instalado.
 */
async function registerMcp(script: string, claude: string): Promise<void> {
	let current: { command?: string; args?: string[]; env?: Record<string, string> } | undefined;
	try {
		current = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8')).mcpServers?.[MCP_NAME];
	} catch {
		// sin config de Claude Code todavía
	}
	if (current?.command === process.execPath && current.args?.[0] === script && current.env?.[CLAUDE_ENV] === claude) {
		return;
	}
	const mcp = (...args: string[]) => promisify(execFile)(claude, ['mcp', ...args]);
	try {
		if (current) {
			await mcp('remove', '-s', 'user', MCP_NAME);
		}
		await mcp('add', '-s', 'user', MCP_NAME, '-e', 'ELECTRON_RUN_AS_NODE=1', '-e', `${CLAUDE_ENV}=${claude}`, '--', process.execPath, script);
	} catch (e) {
		throw new Error(`no pude registrar el servidor MCP en Claude Code: ${e}`);
	}
	vscode.window.showInformationMessage('Claude Orquestador quedó conectado a Claude Code. Abrí una conversación nueva para usarlo.');
}

function repoItems(): vscode.TreeItem[] {
	const map = readMap(SYSTEM_DIR);
	return readWorkspace().repos.map(r => {
		const item = new vscode.TreeItem(r.name);
		item.id = r.name;
		item.description = map?.repos[r.name] ? r.role : `${r.role} · sin mapear`;
		item.tooltip = `${r.path}\nTests: ${r.test ?? '(ninguno)'}`;
		item.iconPath = new vscode.ThemeIcon('repo');
		item.contextValue = 'repo';
		item.resourceUri = vscode.Uri.file(r.path);
		return item;
	});
}

const ICONS: Record<StepState | 'interrupted', string> = {
	pending: 'circle-outline', running: 'sync~spin', done: 'pass', error: 'error', interrupted: 'debug-disconnect',
};

function requestItems(): vscode.TreeItem[] {
	const status = readStatus();
	if (!status) {
		return [];
	}
	const state = status.state === 'running' && !isAlive(status.pid) ? 'interrupted' : status.state;
	const labels = { running: 'en curso', done: 'terminado', error: 'falló', interrupted: 'interrumpido' };
	const head = new vscode.TreeItem(status.request);
	head.description = labels[state];
	head.tooltip = status.request;
	head.iconPath = new vscode.ThemeIcon(ICONS[state]);

	const steps = status.steps.map((s, i) => {
		const item = new vscode.TreeItem(`${i + 1}. ${s.repo}`);
		item.description = s.instruction;
		item.tooltip = s.instruction;
		item.iconPath = new vscode.ThemeIcon(ICONS[s.state]);
		return item;
	});
	if (state === 'running' && !status.steps.length) {
		steps.push(Object.assign(new vscode.TreeItem('Mapeando y armando el plan...'), { iconPath: new vscode.ThemeIcon('sync~spin') }));
	}
	if (status.error) {
		const err = new vscode.TreeItem(status.error.split('\n')[0]);
		err.tooltip = status.error;
		err.iconPath = new vscode.ThemeIcon('warning');
		steps.push(err);
	}

	// Revisión: archivos cambiados por repo; clic → diff contra HEAD.
	const pending = status.review === 'pending' && state !== 'running';
	vscode.commands.executeCommand('setContext', 'CORE.reviewPending', pending);
	if (status.review) {
		head.description += ` · ${status.branch} · ${{ pending: 'para revisar', approved: 'aprobado', rejected: 'rechazado' }[status.review]}`;
	}
	const changes = pending ? (status.repos ?? []).map(repoChanges) : [];
	return [head, ...steps, ...changes];
}

function repoChanges(repo: { name: string; path: string }): Node {
	let files: Change[] = [];
	try {
		files = changedFiles(repo.path);
	} catch {
		// el repo se movió o no es accesible: se muestra vacío
	}
	const item: Node = new vscode.TreeItem(repo.name, vscode.TreeItemCollapsibleState.Expanded);
	item.description = files.length ? `${files.length} archivo(s) cambiado(s)` : 'sin cambios';
	item.iconPath = new vscode.ThemeIcon('git-branch');
	item.children = files.map(({ status, file }) => {
		const uri = vscode.Uri.file(path.join(repo.path, file));
		const before = vscode.Uri.from({ scheme: HEAD_SCHEME, path: '/' + file, query: repo.path });
		const after = status === 'D' ? before.with({ query: '' }) : uri; // borrado: a la derecha, vacío
		const f = new vscode.TreeItem(uri);
		f.label = file;
		f.description = status;
		f.command = { command: 'vscode.diff', title: 'Ver diff', arguments: [before, after, `${file} (${repo.name}: HEAD ↔ pedido)`] };
		return f;
	});
	return item;
}

/** Contenido de un archivo en HEAD, para el lado izquierdo del diff. query = carpeta del repo (vacía = documento vacío). */
const HEAD_SCHEME = 'core-head';
const headProvider: vscode.TextDocumentContentProvider = {
	provideTextDocumentContent: uri => uri.query ? headContent(uri.query, uri.path.slice(1)) : '',
};

async function review(action: 'approve' | 'reject'): Promise<void> {
	if (action === 'reject') {
		const ok = await vscode.window.showWarningMessage(
			'¿Rechazar el pedido? Se descartan sus cambios y se borra la branch en cada repo.', { modal: true }, 'Rechazar');
		if (ok !== 'Rechazar') {
			return;
		}
	}
	vscode.window.showInformationMessage(action === 'approve' ? approveRequest() : rejectRequest());
}

type Node = vscode.TreeItem & { children?: vscode.TreeItem[] };

/** Items que se recalculan en cada refresh; cada uno puede traer sus hijos. */
class Tree implements vscode.TreeDataProvider<Node> {
	private changed = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.changed.event;
	constructor(private items: () => Node[]) {}
	refresh() { this.changed.fire(); }
	getTreeItem(item: Node) { return item; }
	getChildren(item?: Node) { return item ? item.children ?? [] : this.items(); }
}

async function open(file: string): Promise<void> {
	const full = path.join(SYSTEM_DIR, file);
	if (!fs.existsSync(full)) {
		vscode.window.showInformationMessage(`Todavía no existe ${full}`);
		return;
	}
	await vscode.window.showTextDocument(vscode.Uri.file(full));
}

/** Convierte cualquier error en un mensaje para el usuario. */
async function guard(task: () => Promise<void>): Promise<void> {
	try {
		await task();
	} catch (e) {
		const text = e instanceof Error ? e.message : String(e);
		log(`Error: ${text}`);
		vscode.window.showErrorMessage(`Claude Orquestador: ${text}`);
	}
}
