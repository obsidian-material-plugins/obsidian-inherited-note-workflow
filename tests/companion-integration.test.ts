import assert from 'node:assert/strict';
import test from 'node:test';
import {
	CompanionHandoff,
	compatibleCompanion,
	publishCoordinator,
	readCoordinatorFence,
} from '../src/companion-integration';
import type {
	CompanionApi,
	CompanionStatus,
} from '../src/companion-integration';
const services = ['note-workflow'] as const;
function fixture(pluginId = 'inherited-note-workflow') {
	const calls: string[] = [];
	let state: CompanionStatus['state'] = 'suspended';
	let failStart = false;
	let failStop = false;
	const api: CompanionApi = {
		apiVersion: 1,
		pluginId,
		services,
		contracts: [
			{ id: 'companion-integration', version: 1 },
			{ id: 'note-workflow', version: 1 },
		],
		getStatus: () => ({ apiVersion: 1, pluginId, state, services }),
		startServices: async () => {
			calls.push('start');
			if (failStart) {
				state = 'conflict';
				throw new Error('start failed');
			}
			state = 'active';
		},
		stopServices: async () => {
			calls.push('stop');
			if (failStop) throw new Error('stop failed');
			state = 'suspended';
		},
		openSettings: () => {},
	};
	return {
		api,
		calls,
		broker: new CompanionHandoff(),
		setState: (value: CompanionStatus['state']) => {
			state = value;
		},
		failStart: () => {
			failStart = true;
		},
		failStop: () => {
			failStop = true;
		},
	};
}
test('API validation rejects incompatible identity, contracts, methods, getters and hostile proxies without calling them', () => {
	const f = fixture();
	assert.equal(compatibleCompanion(f.api, f.api.pluginId, services), true);
	const getter = { ...f.api };
	Object.defineProperty(getter, 'getStatus', {
		get: () => assert.fail('Getter must not run'),
	});
	for (const api of [
		undefined,
		{ ...f.api, apiVersion: 2 },
		{ ...f.api, pluginId: 'wrong' },
		{ ...f.api, contracts: [] },
		{ ...f.api, services: ['unknown'] },
		getter,
		new Proxy(
			{},
			{
				getOwnPropertyDescriptor: () => {
					throw new Error('hostile');
				},
			},
		),
	])
		assert.equal(compatibleCompanion(api, f.api.pluginId, services), false);
	assert.deepEqual(f.calls, []);
});
test('one owner starts once and repeated adoption is idempotent', async () => {
	const f = fixture();
	assert.equal(
		(await f.broker.adopt(f.api, f.api.pluginId, services)).state,
		'companion',
	);
	await f.broker.adopt(f.api, f.api.pluginId, services);
	assert.deepEqual(f.calls, ['start']);
	assert.equal(f.broker.owner('note-workflow'), f.api.pluginId);
});
test('confirmed failed startup leaves the feature unavailable without a replacement', async () => {
	const f = fixture();
	f.failStart();
	const result = await f.broker.adopt(f.api, f.api.pluginId, services);
	assert.equal(result.state, 'conflict');
	assert.deepEqual(f.calls, ['start', 'stop']);
	assert.equal(f.broker.provider('note-workflow'), undefined);
});
test('unconfirmed failed startup retains a conflict and a rejected shutdown fence', async () => {
	const f = fixture();
	f.failStart();
	f.failStop();
	assert.equal(
		(await f.broker.adopt(f.api, f.api.pluginId, services)).state,
		'conflict',
	);
	assert.equal(f.broker.isConflicted('note-workflow'), true);
	await assert.rejects(f.broker.shutdown(), /shutdown fence/);
});
test('incompatible enabled providers report incompatible without invoking their methods', async () => {
	const f = fixture();
	assert.equal(
		(
			await f.broker.adopt(
				{ ...f.api, apiVersion: 2 },
				f.api.pluginId,
				services,
			)
		).state,
		'incompatible',
	);
	assert.deepEqual(f.calls, []);
});
test('an incompatible replacement suspends the previous accepted instance', async () => {
	const f = fixture();
	await f.broker.adopt(f.api, f.api.pluginId, services);
	assert.equal(
		(await f.broker.adopt({}, f.api.pluginId, services)).state,
		'incompatible',
	);
	assert.equal(f.api.getStatus().state, 'suspended');
	assert.equal(f.broker.provider('note-workflow'), undefined);
});
test('startup adopts an already-active owner without restarting it', async () => {
	const f = fixture();
	f.setState('active');
	await f.broker.adopt(f.api, f.api.pluginId, services);
	assert.deepEqual(f.calls, []);
});
test('release drains only its exact instance and leaves no substitute', async () => {
	const f = fixture();
	await f.broker.adopt(f.api, f.api.pluginId, services);
	assert.equal(await f.broker.release({ ...f.api }), false);
	assert.equal(await f.broker.release(f.api), true);
	assert.deepEqual(f.calls, ['start', 'stop']);
	assert.equal(f.broker.provider('note-workflow'), undefined);
});
test('competing providers are suspended until explicit selection', async () => {
	const f = fixture();
	const other = fixture('other-workflow');
	await f.broker.adopt(f.api, f.api.pluginId, services);
	assert.equal(
		(await f.broker.adopt(other.api, other.api.pluginId, services)).state,
		'conflict',
	);
	assert.equal(f.api.getStatus().state, 'suspended');
	assert.equal(other.api.getStatus().state, 'suspended');
	assert.equal(
		(await f.broker.adopt(f.api, f.api.pluginId, services)).state,
		'conflict',
	);
	assert.equal(
		(await f.broker.chooseProvider(other.api, services)).state,
		'companion',
	);
	assert.equal(
		(await f.broker.adopt(f.api, f.api.pluginId, services)).state,
		'conflict',
	);
	assert.equal(other.api.getStatus().state, 'active');
	assert.equal(f.broker.isConflicted('note-workflow'), false);
});
test('reloaded instances drain the predecessor before becoming active', async () => {
	const f = fixture();
	const next = fixture();
	await f.broker.adopt(f.api, f.api.pluginId, services);
	let finish: () => void = () => assert.fail('missing drain');
	const stopped = new Promise<void>((resolve) => {
		finish = resolve;
	});
	f.api.stopServices = async () => {
		await stopped;
		f.setState('suspended');
	};
	const attempt = f.broker.adopt(next.api, next.api.pluginId, services);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(next.calls, []);
	finish();
	assert.equal((await attempt).state, 'companion');
	assert.equal(await f.broker.release(f.api), false);
});
test('missing and disabled owners remain named unavailable states after draining', async () => {
	const f = fixture();
	assert.equal(
		(await f.broker.markAbsent(f.api.pluginId, services, 'missing')).state,
		'missing',
	);
	assert.deepEqual(f.calls, []);
	await f.broker.adopt(f.api, f.api.pluginId, services);
	assert.equal(
		(await f.broker.markAbsent(f.api.pluginId, services, 'disabled')).state,
		'disabled',
	);
	assert.deepEqual(f.calls, ['start', 'stop']);
	assert.equal(f.broker.owner('note-workflow'), null);
});
test('absence of the default provider cannot stop an alternative selected owner', async () => {
	const f = fixture('other-workflow');
	await f.broker.adopt(f.api, f.api.pluginId, services);
	await f.broker.markAbsent('inherited-note-workflow', services, 'missing');
	assert.equal(f.api.getStatus().state, 'active');
	assert.equal(f.broker.owner('note-workflow'), 'other-workflow');
});
test('failed owner suspension retains its claim and prevents another writer', async () => {
	const f = fixture();
	await f.broker.adopt(f.api, f.api.pluginId, services);
	f.failStop();
	assert.equal(
		(await f.broker.markAbsent(f.api.pluginId, services, 'disabled')).state,
		'conflict',
	);
	assert.equal(await f.broker.release(f.api), false);
	assert.equal(f.broker.owner('note-workflow'), f.api.pluginId);
	await assert.rejects(f.broker.shutdown());
});
test('partial or extra service bundles cannot be adopted', () => {
	const f = fixture();
	assert.equal(
		compatibleCompanion(
			{ ...f.api, services: ['note-workflow', 'book-appearance'] },
			f.api.pluginId,
			services,
		),
		false,
	);
});
test('shutdown drains pending owner operations and leaves a confirmed companion active standalone', async () => {
	const f = fixture();
	await f.broker.adopt(f.api, f.api.pluginId, services);
	let finish: () => void = () => assert.fail('missing operation');
	const pending = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const writing = f.broker.runOwner(f.api, 'note-workflow', () => pending);
	await new Promise((resolve) => setImmediate(resolve));
	let drained = false;
	const shutdown = f.broker.shutdown().then(() => {
		drained = true;
	});
	await Promise.resolve();
	assert.equal(drained, false);
	finish();
	await writing;
	await shutdown;
	assert.equal(f.api.getStatus().state, 'active');
	await assert.rejects(
		f.broker.runOwner(f.api, 'note-workflow', async () => {}),
	);
});
test('a rejected public drain remains visible and an old completion cannot clear a replacement fence', async () => {
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
	const globals = {} as Window;
	Object.defineProperty(globalThis, 'window', {
		value: globals,
		configurable: true,
	});
	try {
		const f = fixture();
		const publicApi = {
			apiVersion: 1 as const,
			adopt: (
				api: unknown,
				id: string,
				offered: readonly import('../src/companion-integration').CompanionService[],
			) => f.broker.adopt(api, id, offered),
			release: (api: CompanionApi) => f.broker.release(api),
		};
		const close = publishCoordinator(publicApi);
		const failed = Promise.reject(new Error('unconfirmed'));
		close(failed);
		await failed.catch(() => {});
		await Promise.resolve();
		assert.equal(readCoordinatorFence()?.draining, failed);
		const next = fixture();
		const nextApi = {
			apiVersion: 1 as const,
			adopt: (
				api: unknown,
				id: string,
				offered: readonly import('../src/companion-integration').CompanionService[],
			) => next.broker.adopt(api, id, offered),
			release: (api: CompanionApi) => next.broker.release(api),
		};
		publishCoordinator(nextApi);
		close(Promise.resolve());
		await Promise.resolve();
		assert.equal(readCoordinatorFence()?.api, nextApi);
	} finally {
		if (previous) Object.defineProperty(globalThis, 'window', previous);
		else Reflect.deleteProperty(globalThis, 'window');
	}
});

test('absence of an unrelated provider cannot clear an incompatible writer claim', async () => {
	const f = fixture();
	await f.broker.adopt({}, 'other-workflow', services);
	await f.broker.markAbsent(f.api.pluginId, services, 'missing');
	assert.equal(f.broker.isConflicted('note-workflow'), true);
	assert.equal(
		(await f.broker.adopt(f.api, f.api.pluginId, services)).state,
		'conflict',
	);
	assert.equal(f.api.getStatus().state, 'suspended');
	await f.broker.markAbsent('other-workflow', services, 'disabled');
	assert.equal(
		(await f.broker.adopt(f.api, f.api.pluginId, services)).state,
		'companion',
	);
});
