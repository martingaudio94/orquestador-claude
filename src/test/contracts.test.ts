import * as assert from 'assert';
import { callPath, findViolations } from '../contracts';

suite('callPath', () => {
	test('saca la base URL en variable, el host local y la query', () => {
		assert.strictEqual(callPath('${API_URL}/api/products'), '/api/products');
		assert.strictEqual(callPath('{IA_URL}/predict'), '/predict');
		assert.strictEqual(callPath('http://localhost:3000/api/x?page=1'), '/api/x');
		assert.strictEqual(callPath('http://ia:8000/predict'), '/predict'); // servicio de docker
		assert.strictEqual(callPath('/api/y#top'), '/api/y');
	});

	test('ignora llamadas externas o sin ruta', () => {
		assert.strictEqual(callPath('https://api.github.com/users'), undefined);
		assert.strictEqual(callPath('${URL}'), undefined);
		assert.strictEqual(callPath('relativo/sin/barra'), undefined);
	});
});

suite('findViolations', () => {
	const routes = [
		{ method: 'GET', path: '/api/products', file: 'server.js' },
		{ method: 'GET', path: '/api/users/:id', file: 'server.js' },
		{ method: 'POST', path: '/predict', file: 'main.py' },
		{ method: 'ANY', path: '/admin/', file: 'urls.py' },
	];
	const call = (method: string, url: string) => ({ method, url, file: 'app.js' });

	test('acepta llamadas que coinciden, con parámetros y ANY', () => {
		assert.deepStrictEqual(findViolations({
			front: [
				call('GET', '${API}/api/products'),
				call('GET', '${API}/api/users/${userId}'),
				call('DELETE', '/admin'),
			],
			back: [call('POST', 'http://localhost:8000/predict')],
		}, routes), []);
	});

	test('reporta ruta inexistente y método equivocado', () => {
		assert.deepStrictEqual(findViolations({
			front: [call('GET', '${API}/api/productos'), call('GET', '${IA}/predict')],
		}, routes), [
			'front: GET /api/productos (app.js) no lo expone ningún repo',
			'front: GET /predict (app.js) no lo expone ningún repo',
		]);
	});
});
