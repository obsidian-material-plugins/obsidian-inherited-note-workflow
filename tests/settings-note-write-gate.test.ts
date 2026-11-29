import assert from 'node:assert/strict';
import test from 'node:test';
import { settingsNoteWriteGate } from '../src/settings-note-write-gate';
function deferred() {
	let finish: () => void = () => undefined;
	const promise = new Promise<void>((resolve) => {
		finish = resolve;
	});
	return { promise, finish };
}
test('filename migration drains current writes, permits their nested work, then releases queued writers', async () => {
	const gate = settingsNoteWriteGate();
	const calls: string[] = [];
	const started = deferred();
	const continueWriter = deferred();
	const continueMigration = deferred();
	const old = gate.write(async (token) => {
		calls.push('old-start');
		started.finish();
		await continueWriter.promise;
		await gate.write(() => {
			calls.push('nested-write');
			return Promise.resolve();
		}, token);
		calls.push('old-end');
	});
	await started.promise;
	const migration = gate.migrate(async () => {
		calls.push('migration-start');
		await continueMigration.promise;
		calls.push('migration-end');
	});
	const queued = gate.write(() => {
		calls.push('new-write');
		return Promise.resolve();
	});
	continueWriter.finish();
	await old;
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(calls, [
		'old-start',
		'nested-write',
		'old-end',
		'migration-start',
	]);
	continueMigration.finish();
	await Promise.all([migration, queued]);
	assert.deepEqual(calls.slice(-2), ['migration-end', 'new-write']);
});
test('queued migrations are exclusive and failed operations release the gate with a new reader epoch', async () => {
	const gate = settingsNoteWriteGate();
	const before = gate.epoch;
	const calls: string[] = [];
	const first = gate.migrate(() => {
		calls.push('first');
		return Promise.reject(new Error('rollback required'));
	});
	const second = gate.migrate(() => {
		calls.push('second');
		return Promise.resolve();
	});
	const writer = gate.write(() => {
		calls.push('writer');
		return Promise.resolve();
	});
	await assert.rejects(first, /rollback required/);
	await Promise.all([second, writer]);
	assert.deepEqual(calls, ['first', 'second', 'writer']);
	assert.equal(gate.epoch, before + 2);
});
