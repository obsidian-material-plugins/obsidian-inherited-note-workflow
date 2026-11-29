import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { App } from 'obsidian';
import { CompanionHandoff } from '../src/companion-integration';
import type { CoordinatorFence } from '../src/companion-integration';
registerHooks({
	resolve(specifier, context, next) {
		return specifier === 'obsidian'
			? {
					url: new URL('./obsidian-runtime-stub.ts', import.meta.url)
						.href,
					shortCircuit: true,
				}
			: next(specifier, context);
	},
});
const { CompanionRuntime } = await import('../src/companion-runtime');
test('status subscribers update only when the ownership message changes', async () => {
	const value = fixture();
	let changes = 0;
	const unsubscribe = value.runtime.subscribe(() => {
		changes++;
	});
	await value.runtime.reconcile();
	assert.equal(changes, 1);
	await value.runtime.reconcile();
	assert.equal(changes, 1);
	unsubscribe();
	value.runtime.message = 'Another status';
	assert.equal(changes, 1);
});
function fixture() {
	const calls: string[] = [];
	const enabled = new Set<string>();
	const app = { plugins: { enabledPlugins: enabled } } as unknown as App;
	let fence: CoordinatorFence | undefined;
	const broker = new CompanionHandoff();
	const runtime = new CompanionRuntime(
		app,
		'inherited-note-workflow',
		['note-workflow'],
		[
			{ id: 'companion-integration', version: 1 },
			{ id: 'note-workflow', version: 1 },
		],
		() => {
			calls.push('start-companion');
			return Promise.resolve();
		},
		() => {
			calls.push('stop-companion');
			return Promise.resolve();
		},
		() => undefined,
		() => fence,
	);
	return {
		runtime,
		calls,
		enabled,
		broker,
		connect: () => {
			fence = { apiVersion: 1, api: broker };
		},
		fence: (value: CoordinatorFence | undefined) => {
			fence = value;
		},
	};
}
test('a companion starts and stops independently without coordinator calls', async () => {
	const value = fixture();
	await value.runtime.reconcile();
	assert.equal(value.runtime.api.getStatus().state, 'active');
	assert.deepEqual(value.calls, ['start-companion']);
	await value.runtime.dispose();
	assert.deepEqual(value.calls, ['start-companion', 'stop-companion']);
});
test('coordinated startup and disable affect only the actual companion', async () => {
	const value = fixture();
	value.connect();
	await value.runtime.reconcile();
	assert.deepEqual(value.calls, ['start-companion']);
	await value.runtime.dispose();
	assert.deepEqual(value.calls.slice(-1), ['stop-companion']);
});
test('an enabled coordinator without the negotiated API prevents duplicate listeners', async () => {
	const value = fixture();
	value.enabled.add('root-books-workspace');
	await value.runtime.reconcile();
	assert.deepEqual(value.calls, []);
	assert.match(value.runtime.message, /Update or disable/);
	value.enabled.clear();
	await value.runtime.reconcile();
	assert.equal(value.runtime.api.getStatus().state, 'active');
	await value.runtime.dispose();
});
test('a later coordinator adopts an already-active companion without restarting it', async () => {
	const value = fixture();
	await value.runtime.reconcile();
	value.connect();
	await value.runtime.reconcile();
	assert.deepEqual(value.calls, ['start-companion']);
	await value.runtime.dispose();
});
test('a shutdown fence blocks standalone startup until old writes have drained', async () => {
	const value = fixture();
	let finish: () => void = () => assert.fail('not initialized');
	const draining = new Promise<void>((resolve) => {
		finish = resolve;
	});
	value.fence({ apiVersion: 1, api: value.broker, draining });
	const attempt = value.runtime.reconcile();
	await Promise.resolve();
	assert.deepEqual(value.calls, []);
	value.fence(undefined);
	finish();
	await attempt;
	assert.deepEqual(value.calls, ['start-companion']);
	await value.runtime.dispose();
});

test('disabling the coordinator leaves the actual companion active independently', async () => {
	const value = fixture();
	value.connect();
	value.enabled.add('root-books-workspace');
	await value.runtime.reconcile();
	await value.broker.shutdown();
	value.fence(undefined);
	value.enabled.clear();
	await value.runtime.reconcile();
	assert.equal(value.runtime.api.getStatus().state, 'active');
	assert.deepEqual(value.calls, ['start-companion']);
	await value.runtime.dispose();
});
