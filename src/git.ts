import { execFileSync } from 'child_process';

export function git(dir: string, ...args: string[]): string {
	return execFileSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** "Agregá un campo `confidence` a /predict" → "agrega-un-campo-confidence-a-predict" */
export function slugify(text: string): string {
	const slug = text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
		.replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 40).replace(/-+$/, '');
	return slug || 'pedido';
}

function branchExists(dir: string, branch: string): boolean {
	try {
		git(dir, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
		return true;
	} catch {
		return false;
	}
}

/** Branch actual, o el commit si está en detached HEAD: es a donde se vuelve al rechazar. */
export function currentRef(dir: string): string {
	const branch = git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
	return branch === 'HEAD' ? git(dir, 'rev-parse', 'HEAD').trim() : branch;
}

/** Un nombre `feature/<slug>` libre en todos los repos (le agrega -2, -3... si hace falta). */
export function freeBranchName(dirs: string[], request: string): string {
	const base = `feature/${slugify(request)}`;
	for (let n = 1; ; n++) {
		const name = n === 1 ? base : `${base}-${n}`;
		if (!dirs.some(d => branchExists(d, name))) {
			return name;
		}
	}
}

export interface Change { status: string; file: string }

/** Archivos cambiados respecto de HEAD, incluidos los nuevos sin trackear (salida de `git status --porcelain -z`). */
export function parseStatus(porcelainZ: string): Change[] {
	const entries = porcelainZ.split('\0');
	const changes: Change[] = [];
	for (let i = 0; i < entries.length; i++) {
		const e = entries[i];
		if (e.length < 4) {
			continue;
		}
		const status = e.slice(0, 2).trim();
		changes.push({ status, file: e.slice(3) });
		if (status.includes('R') || status.includes('C')) {
			i++; // el origen del rename viene en la entrada siguiente
		}
	}
	return changes;
}

export function changedFiles(dir: string): Change[] {
	return parseStatus(git(dir, 'status', '--porcelain', '-z', '-uall'));
}

/** Contenido del archivo en HEAD; vacío si es nuevo. */
export function headContent(dir: string, file: string): string {
	try {
		return git(dir, 'show', `HEAD:${file.replace(/\\/g, '/')}`);
	} catch {
		return '';
	}
}
