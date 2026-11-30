import * as assert from 'assert';
import { parseStatus, slugify } from '../git';

suite('git', () => {
	test('slugify saca acentos, símbolos y corta en 40', () => {
		assert.strictEqual(slugify('Agregá un campo `confidence` a /predict'), 'agrega-un-campo-confidence-a-predict');
		assert.strictEqual(slugify('???'), 'pedido');
		assert.ok(slugify('a'.repeat(30) + ' ' + 'b'.repeat(30)).length <= 40);
		assert.ok(!slugify('a'.repeat(39) + ' b').endsWith('-'));
	});

	test('parseStatus lee modificados, nuevos, borrados y renombrados', () => {
		const z = ' M src/app.js\0?? src/nuevo archivo.js\0 D viejo.js\0R  nuevo.js\0antes.js\0';
		assert.deepStrictEqual(parseStatus(z), [
			{ status: 'M', file: 'src/app.js' },
			{ status: '??', file: 'src/nuevo archivo.js' },
			{ status: 'D', file: 'viejo.js' },
			{ status: 'R', file: 'nuevo.js' },
		]);
	});
});
