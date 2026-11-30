import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { extractFacts, Facts, scanSource } from '../extractors';

const empty = (): Facts => ({ dependencies: [], env: [], ports: [], services: [], routes: [], calls: [] });

suite('scanSource', () => {
	test('rutas de Express', () => {
		const f = empty();
		scanSource(`app.get('/api/a', h); router.post("/api/b", h);`, 'x.js', f);
		assert.deepStrictEqual(f.routes.map(r => `${r.method} ${r.path}`), ['GET /api/a', 'POST /api/b']);
	});

	test('rutas de FastAPI, Flask y Django', () => {
		const f = empty();
		scanSource(`@app.post("/predict")\n@bp.route('/old')\npath("users/", view)`, 'x.py', f);
		assert.deepStrictEqual(f.routes.map(r => `${r.method} ${r.path}`), ['POST /predict', 'ANY /old', 'ANY /users/']);
	});

	test('llamadas HTTP con fetch, axios y requests', () => {
		const f = empty();
		scanSource(
			"fetch(`${API}/a`); fetch('/b', { method: 'POST' }); axios.put('/c'); requests.delete(f\"{URL}/d\")",
			'x', f,
		);
		assert.deepStrictEqual(f.calls.map(c => `${c.method} ${c.url}`), ['GET ${API}/a', 'POST /b', 'PUT /c', 'DELETE {URL}/d']);
	});

	test('variables de entorno y puertos', () => {
		const f = empty();
		scanSource(`process.env.IA_URL; os.getenv("MODEL"); app.listen(process.env.PORT || 3000); uvicorn --port 8000`, 'x', f);
		assert.deepStrictEqual(f.env, ['IA_URL', 'MODEL', 'PORT']);
		assert.deepStrictEqual(f.ports, [3000, 8000]);
	});
});

suite('extractFacts', () => {
	let dir: string;

	setup(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-test-'));
		const write = (f: string, s: string) => {
			fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
			fs.writeFileSync(path.join(dir, f), s);
		};
		write('package.json', JSON.stringify({ dependencies: { express: '1' } }));
		write('requirements.txt', 'fastapi==0.1\n# comentario\nuvicorn[standard]>=0.30\n');
		write('.env.example', 'IA_URL=http://x\nPORT=3000\n');
		write('docker-compose.yml', 'services:\n  api:\n    ports:\n      - "3000:3000"\n  db:\n    image: postgres\n');
		write('src/server.js', `app.get('/api/x', h);`);
		write('node_modules/lib/index.js', `app.get('/no-debe-aparecer', h);`);
	});

	teardown(() => fs.rmSync(dir, { recursive: true, force: true }));

	test('junta manifiestos y código, e ignora node_modules', () => {
		const f = extractFacts(dir);
		assert.deepStrictEqual(f.dependencies, ['express', 'fastapi', 'uvicorn']);
		assert.deepStrictEqual(f.env, ['IA_URL', 'PORT']);
		assert.deepStrictEqual(f.services, ['api', 'db']);
		assert.deepStrictEqual(f.ports, [3000]);
		assert.deepStrictEqual(f.routes, [{ method: 'GET', path: '/api/x', file: 'src/server.js' }]);
	});
});
