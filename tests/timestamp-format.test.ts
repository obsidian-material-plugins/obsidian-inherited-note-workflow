import assert from 'node:assert/strict';
import test from 'node:test';
import {
	extractDateFromFilename,
	formatDateManagerValue,
	parseDateManagerValue,
	parsedToDate,
} from '../src/date-format';
import {
	normalizeTimestampOwnership,
	planCreationTimestamp,
} from '../src/workflow-policy';

const instant = new Date('2026-10-31T00:30:00.123Z');
test('Date Manager formats retain timezone, offset, literal tokens and numeric epoch semantics', () => {
	assert.equal(
		formatDateManagerValue(instant, 't', { numberProperties: true }),
		Math.floor(instant.getTime() / 1000),
	);
	assert.equal(
		formatDateManagerValue(instant, 'T', { numberProperties: true }),
		instant.getTime(),
	);
	assert.equal(
		formatDateManagerValue(instant, 't'),
		String(Math.floor(instant.getTime() / 1000)),
	);
	assert.equal(
		formatDateManagerValue(instant, "yyyy-MM-dd'T'HH:mm:ss XXX", {
			timezone: 'America/Los_Angeles',
		}),
		'2026-10-30T17:30:00 -07:00',
	);
	assert.equal(
		formatDateManagerValue(instant, "yyyy 'literal'", {
			timezone: 'Pacific/Auckland',
		}),
		'2026 literal',
	);
	assert.throws(() =>
		formatDateManagerValue(instant, 'yyyy-MM-dd', {
			timezone: 'Invalid/Zone',
		}),
	);
	assert.equal(
		parseDateManagerValue(instant.getTime(), {
			outputFormat: 'T',
		})?.getTime(),
		instant.getTime(),
	);
	const parsed = extractDateFromFilename('01.11.2026 note', 'DD.MM.YYYY')!;
	assert.equal(
		parsedToDate(parsed, instant, 'Pacific/Auckland').getTime(),
		new Date('2026-11-01T00:30:00.123Z').getTime(),
	);
});

test('numeric provenance survives loading and never claims an authored value of a different type', () => {
	const record = {
		'note.md': { key: 'created', value: 1793406600 },
		'legacy.md': { key: 'created', value: 'Authored' },
	};
	assert.deepEqual(normalizeTimestampOwnership(record), record);
	assert.equal(
		planCreationTimestamp({
			currentPresent: true,
			currentValue: 1793406600,
			ownedValue: 1793406600,
			requested: 1793493000,
			newNote: false,
		}).write,
		true,
	);
	assert.equal(
		planCreationTimestamp({
			currentPresent: true,
			currentValue: '1793406600',
			ownedValue: 1793406600,
			requested: 1793493000,
			newNote: false,
		}).retainOwnership,
		false,
	);
});
