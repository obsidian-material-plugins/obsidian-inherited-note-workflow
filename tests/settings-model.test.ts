import assert from 'node:assert/strict';
import test from 'node:test';
import {
	normalizeWorkflowSettings,
	validTimeFormat,
} from '../src/settings-model';
test('current workflow load retains only safe timestamp provenance', () => {
	const settings = normalizeWorkflowSettings({
		optionalFilenameTimeFormat: 'HH-mm',
		filenameCreatedOwnership: {
			'Book/note.md': { key: 'created', value: '2026-01-01' },
			'../outside.md': { key: 'created', value: 'excluded' },
		},
	});
	assert.equal(settings.dateFormatInitialized, false);
	assert.deepEqual(Object.keys(settings.filenameCreatedOwnership!), [
		'Book/note.md',
	]);
});
test('time formats use filename-safe tokens', () => {
	for (const value of ['', 'HH-mm-ss', 'HHmmss', 'H-m', 'HH.mm'])
		assert.equal(validTimeFormat(value), true, value);
	for (const value of ['HH:mm', '../HH', 'YYYY', 'HH-HH', 'HH?mm'])
		assert.equal(validTimeFormat(value), false, value);
});

test('unknown private schema versions fail instead of being saved as current', () => {
	assert.throws(
		() => normalizeWorkflowSettings({ schemaVersion: 99 }),
		/Unsupported/,
	);
});

// The current operation journal must survive reload without silently replanning.
test('filename batches validate current formats, status and same-folder portable paths', async () => {
	const { normalizeFilenameDateBatch } =
		await import('../src/filename-date-batch');
	const batch = {
		from: 'DD.MM.YYYY',
		to: 'YYYY-MM-DD',
		changes: [
			{
				source: '28.10.2026.md',
				sourceCreatedAt: 0,
				target: '2026-10-28.md',
				state: 'pending',
			},
		],
	};
	assert.deepEqual(normalizeFilenameDateBatch(batch), batch);
	for (const bad of [
		null,
		{ ...batch, to: 'DD/MM/YYYY' },
		{
			...batch,
			changes: [{ ...batch.changes[0], source: '../secret.md' }],
		},
		{
			...batch,
			changes: [{ ...batch.changes[0], target: 'other/2026-10-28.md' }],
		},
		{ ...batch, changes: [{ ...batch.changes[0], state: 'complete' }] },
	])
		assert.throws(
			() => normalizeFilenameDateBatch(bad),
			/Invalid filename date batch/,
		);
});
