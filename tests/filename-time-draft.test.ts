import assert from 'node:assert/strict';
import test from 'node:test';
import { FilenameTimeDraft } from '../src/filename-time-draft';

test('an invalid draft survives an earlier save completing without replacing the saved suffix', async () => {
	const draft = new FilenameTimeDraft('');
	let finish: () => void = () => assert.fail('Save did not start');
	const writes: string[] = [];
	const pending = draft.edit('HH-mm', (value) => {
		writes.push(value);
		return new Promise((resolve) => {
			finish = resolve;
		});
	});
	await Promise.resolve();
	await draft.edit('HH:mm', () => assert.fail('Invalid draft must not save'));
	finish();
	await pending;
	assert.equal(draft.value, 'HH:mm');
	assert.equal(draft.saved, 'HH-mm');
	assert.match(draft.issue, /Not saved/);
	assert.deepEqual(writes, ['HH-mm']);
});
test('valid edits serialize, failed saves retain the effective value and a later edit can retry', async () => {
	const draft = new FilenameTimeDraft('HH-mm');
	const writes: string[] = [];
	await draft.edit('HH-mm-ss', () => Promise.reject(new Error('Disk full')));
	assert.equal(draft.saved, 'HH-mm');
	assert.match(draft.issue, /Disk full/);
	await Promise.all([
		draft.edit(' HH ', (value) => {
			writes.push(value);
			return Promise.resolve();
		}),
		draft.edit('', (value) => {
			writes.push(value);
			return Promise.resolve();
		}),
	]);
	assert.deepEqual(writes, ['HH', '']);
	assert.equal(draft.saved, '');
	assert.equal(draft.issue, '');
});
