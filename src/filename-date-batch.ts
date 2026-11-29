import { validateDateFormat, rewriteFilenameDate } from './date-format';
import { validSettingsNoteName } from './settings-note-convention';

export interface FilenameDateChange {
	source: string;
	sourceCreatedAt: number;
	target: string;
	state: 'pending' | 'renamed' | 'skipped' | 'blocked' | 'failed';
	issue?: string;
}
export interface FilenameDateBatch {
	from: string;
	to: string;
	changes: FilenameDateChange[];
}
export function unfinishedFilenameDates(batch?: FilenameDateBatch): boolean {
	return (
		batch?.changes.some(
			(change) => !['renamed', 'skipped'].includes(change.state),
		) ?? false
	);
}
function safePath(path: string): boolean {
	const segments = path.split('/');
	return (
		!path.includes('\\') &&
		segments.every(
			(segment) =>
				segment !== '.' && segment !== '..' && Boolean(segment),
		) &&
		validSettingsNoteName(segments.at(-1)) &&
		!segments
			.slice(0, -1)
			.some(
				(segment) =>
					/[:*?"<>|]/.test(segment) ||
					[...segment].some((c) => c.charCodeAt(0) < 32),
			)
	);
}
/** A current private operation journal, not a legacy settings converter. */
export function normalizeFilenameDateBatch(
	value: unknown,
): FilenameDateBatch | undefined {
	if (value === undefined) return undefined;
	const invalid = () =>
		new Error(
			'Invalid filename date batch. Preserve this plugin’s data and review the unfinished operation before creating another batch.',
		);
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw invalid();
	const batch = value as Record<string, unknown>;
	if (
		typeof batch.from !== 'string' ||
		!validateDateFormat(batch.from) ||
		typeof batch.to !== 'string' ||
		!validateDateFormat(batch.to) ||
		batch.from === batch.to ||
		!Array.isArray(batch.changes)
	)
		throw invalid();
	const sources = new Set<string>();
	const changes = batch.changes.map((raw: unknown): FilenameDateChange => {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw))
			throw invalid();
		const entry = raw as Record<string, unknown>;
		if (
			typeof entry.source !== 'string' ||
			typeof entry.sourceCreatedAt !== 'number' ||
			!Number.isFinite(entry.sourceCreatedAt) ||
			entry.sourceCreatedAt < 0 ||
			typeof entry.target !== 'string' ||
			!safePath(entry.source) ||
			!safePath(entry.target) ||
			entry.source === entry.target ||
			entry.source.split('/').slice(0, -1).join('/') !==
				entry.target.split('/').slice(0, -1).join('/') ||
			typeof entry.state !== 'string' ||
			!['pending', 'renamed', 'skipped', 'blocked', 'failed'].includes(
				entry.state,
			) ||
			sources.has(entry.source) ||
			(entry.issue !== undefined && typeof entry.issue !== 'string')
		)
			throw invalid();
		sources.add(entry.source);
		const sourceName = entry.source.split('/').at(-1)!.slice(0, -3);
		if (
			rewriteFilenameDate(
				sourceName,
				batch.from as string,
				batch.to as string,
			) +
				'.md' !==
			entry.target.split('/').at(-1)
		)
			throw invalid();
		return {
			source: entry.source,
			sourceCreatedAt: entry.sourceCreatedAt,
			target: entry.target,
			state: entry.state as FilenameDateChange['state'],
			...(typeof entry.issue === 'string' ? { issue: entry.issue } : {}),
		};
	});
	return { from: batch.from, to: batch.to, changes };
}
