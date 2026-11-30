import * as assert from 'assert';
import { validatePlan } from '../orchestrator';
import { Workspace } from '../workspace';

const ws: Workspace = { repos: [{ name: 'back', path: 'back', role: 'api' }, { name: 'front', path: 'front', role: 'web' }] };
const step = (repo: string) => ({ repo, instruction: 'x' });

suite('validatePlan', () => {
	test('acepta un plan válido', () => {
		validatePlan({ steps: [step('back'), step('front')] }, ws);
	});

	test('rechaza un plan vacío', () => {
		assert.throws(() => validatePlan({ steps: [] }, ws), /no tiene pasos/);
	});

	test('rechaza repos inexistentes', () => {
		assert.throws(() => validatePlan({ steps: [step('ia')] }, ws), /no existe: ia/);
	});

	test('rechaza dos pasos para el mismo repo', () => {
		assert.throws(() => validatePlan({ steps: [step('back'), step('back')] }, ws), /mismo repo: back/);
	});
});
