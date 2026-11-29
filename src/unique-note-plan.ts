import { normalizePath } from 'obsidian';
import type { App } from 'obsidian';
import { formatMomentDate, validateDateFormat } from './date-format';
import { validTimeFormat } from './settings-model';

/** Shared by the actual creation action and its settings-page preview. */
export function nextUniqueNotePath(
	app: App,
	folder: string,
	dateFormat: string,
	timeFormat: string,
	now = new Date(),
): string {
	if (!validTimeFormat(timeFormat))
		throw new Error('Use a filename-safe time such as HH-mm-ss.');
	const format = [dateFormat, timeFormat.trim()].filter(Boolean).join(' ');
	if (!validateDateFormat(format))
		throw new Error(
			'The global date format and optional time suffix repeat a field or produce an unsafe filename. Use one token for each date or time field.',
		);
	const basename = formatMomentDate(now, format);
	if (
		/[\\/:*?"<>|]/.test(basename) ||
		[...basename].some((character) => character.charCodeAt(0) < 32)
	)
		throw new Error(
			'The global date format produces an unsafe filename. Open the global settings note to fix it.',
		);
	for (let suffix = 0; suffix < 10_000; suffix++) {
		const name = suffix === 0 ? basename : `${basename}-${suffix + 1}`;
		const path = normalizePath(`${folder ? `${folder}/` : ''}${name}.md`);
		if (!app.vault.getAbstractFileByPath(path)) return path;
	}
	throw new Error('Could not find an unused unique-note filename.');
}
