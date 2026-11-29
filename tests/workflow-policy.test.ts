import assert from 'node:assert/strict';
import test from 'node:test';
import cases from './fixtures/note-workflow-v1.json';
import {
	inheritedPrefixChoice,
	planCreationTimestamp,
	readPrefixChoice,
} from '../src/workflow-policy';

test('same-key local date prefixes and invalid values follow portable fixtures', () => {
	for (const fixture of cases.cases) {
		if (
			!fixture.input ||
			fixture.validation === 'timestamp' ||
			!Object.keys(fixture.input).some((key) => key.includes('date'))
		)
			continue;
		const choice = readPrefixChoice(fixture.input);
		if (fixture.id === 'local-format-wrong-scope') continue; // Format validation is a separate property.
		assert.equal(Boolean(choice.issue), !fixture.valid, fixture.id);
	}
	assert.equal(
		inheritedPrefixChoice({ 'add-date-to-new-notes': true }, [
			{
				path: 'book/index.md',
				metadata: { 'add-date-to-new-notes': false },
			},
		]).enabled,
		false,
	);
	assert.equal(
		inheritedPrefixChoice({ 'add-date-to-new-notes': true }, [
			{ path: 'book/index.md', metadata: {} },
		]).enabled,
		true,
	);
	const canonical = inheritedPrefixChoice({}, [
		{
			path: 'book/index.md',
			metadata: {
				'add-date-to-new-notes': true,
				'prefix-new-dates': false,
			},
		},
	]);
	assert.equal(canonical.enabled, true);
	assert.equal(canonical.issue, undefined);
});

test('creation dates preserve authored/external values and change only provable workflow-owned values', () => {
	for (const fixture of cases.cases) {
		if (fixture.validation !== 'timestamp') continue;
		const plan = planCreationTimestamp({
			currentPresent: fixture.current !== null,
			currentValue: fixture.current,
			ownedValue:
				typeof fixture.owned === 'string' ||
				typeof fixture.owned === 'number'
					? fixture.owned
					: undefined,
			requested: fixture.requested,
			newNote: fixture.newNote === true,
		});
		assert.equal(plan.value, fixture.expected, fixture.id);
	}
	for (const value of [null, '', false, 'authored', 'external']) {
		assert.deepEqual(
			planCreationTimestamp({
				currentPresent: true,
				currentValue: value,
				ownedValue: 'old',
				requested: 'new',
				newNote: true,
			}),
			{ write: false, value, retainOwnership: false },
		);
	}
	assert.equal(
		planCreationTimestamp({
			currentPresent: false,
			currentValue: undefined,
			ownedValue: 'old',
			requested: 'new',
			newNote: false,
		}).write,
		false,
	);
});
