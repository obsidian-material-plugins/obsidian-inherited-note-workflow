import { DEFAULT_SETTINGS } from './types';
import type { InheritedNoteWorkflowSettings } from './types';
import { validateDateFormat } from './date-format';
import { normalizeTimestampOwnership } from './workflow-policy';
import { normalizeFilenameDateBatch } from './filename-date-batch';

export function validTimeFormat(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		(value.trim() === '' ||
			/^(?:HH|H)(?:[-_. ]?(?:mm|m))?(?:[-_. ]?(?:ss|s))?$/.test(
				value.trim(),
			))
	);
}
export function normalizeWorkflowSettings(
	value: unknown,
): InheritedNoteWorkflowSettings {
	if (
		value &&
		typeof value === 'object' &&
		'schemaVersion' in value &&
		value.schemaVersion !== 1
	)
		throw new Error('Unsupported Workflow settings schema.');
	const input =
		value && typeof value === 'object' && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {};
	return {
		...structuredClone(DEFAULT_SETTINGS),
		lastValidDateFormat:
			typeof input.lastValidDateFormat === 'string'
				? (validateDateFormat(input.lastValidDateFormat) ??
					DEFAULT_SETTINGS.lastValidDateFormat)
				: DEFAULT_SETTINGS.lastValidDateFormat,
		optionalFilenameTimeFormat: validTimeFormat(
			input.optionalFilenameTimeFormat,
		)
			? input.optionalFilenameTimeFormat.trim()
			: '',
		dateFormatInitialized: input.dateFormatInitialized === true,
		filenameDateBatch: normalizeFilenameDateBatch(input.filenameDateBatch),
		filenameCreatedOwnership: normalizeTimestampOwnership(
			input.filenameCreatedOwnership,
		),
	};
}
