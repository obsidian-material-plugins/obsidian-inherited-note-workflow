import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { App, TFolder as HostFolder } from 'obsidian';
import { TFile } from './obsidian-runtime-stub';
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
const { FolderNoteConventionResolver } =
	await import('../src/folder-note-convention');
const { effectiveFolderRules, effectiveNoteRules } =
	await import('../src/note-rules');
const { nextUniqueNotePath } = await import('../src/unique-note-plan');
function fixture(input: Record<string, Record<string, unknown>> = {}) {
	const root = { path: '', name: '', parent: null, isRoot: () => true };
	const book = {
		path: 'book',
		name: 'book',
		parent: root,
		isRoot: () => false,
	};
	const child = {
		path: 'book/child',
		name: 'child',
		parent: book,
		isRoot: () => false,
	};
	const files = new Map(
		Object.keys(input).map((path) => [path, new TFile(path)]),
	);
	const metadata = new Map(Object.entries(input));
	const disk = new Map<string, string>();
	const writes: string[] = [];
	const app = {
		vault: {
			configDir: 'custom-config',
			getAbstractFileByPath: (path: string) => files.get(path),
			adapter: {
				exists: (path: string) => Promise.resolve(disk.has(path)),
				read: (path: string) => Promise.resolve(disk.get(path)),
				write: (path: string) => {
					writes.push(path);
					return Promise.resolve();
				},
			},
		},
		metadataCache: {
			getFileCache: (file: TFile) =>
				metadata.has(file.path)
					? { frontmatter: metadata.get(file.path) }
					: null,
			getFirstLinkpathDest: (path: string) =>
				files.get(path.endsWith('.md') ? path : `${path}.md`),
		},
	} as unknown as App;
	const convention = new FolderNoteConventionResolver(app);
	return {
		app,
		convention,
		child: child as unknown as HostFolder,
		book: book as unknown as HostFolder,
		files,
		metadata,
		disk,
		writes,
	};
}

test('real resolver reports nearest local, inherited and global sources while ignoring local date formats', () => {
	const value = fixture({
		'index.md': {
			'template-date-format': 'YYYY-MM-DD',
			'add-date-to-new-notes': false,
			'new-note-template': '[[templates/global]]',
		},
		'book/index.md': {
			'add-date-to-new-notes': true,
			'new-note-template': '[[templates/book]]',
			'template-date-format': 'DD/MM/YYYY',
		},
		'book/child/index.md': {},
		'templates/book.md': {},
		'templates/global.md': {},
	});
	let rules = effectiveFolderRules(value.app, value.child, value.convention);
	assert.equal(rules.dateFormat, 'YYYY-MM-DD');
	assert.deepEqual(rules.sources.prefixDates, {
		value: true,
		state: 'inherited',
		path: 'book/index.md',
	});
	assert.deepEqual(rules.sources.templateLink, {
		value: '[[templates/book]]',
		state: 'inherited',
		path: 'book/index.md',
	});
	assert.equal(rules.sources.dateFormat.path, 'index.md');
	assert.equal(rules.localNotePath, 'book/child/index.md');
	value.metadata.set('book/child/index.md', {
		'add-date-to-new-notes': false,
		'new-note-template': '',
	});
	rules = effectiveFolderRules(value.app, value.child, value.convention);
	assert.deepEqual(rules.sources.prefixDates, {
		value: false,
		state: 'local',
		path: 'book/child/index.md',
	});
	assert.deepEqual(rules.sources.templateLink, {
		value: '',
		state: 'local',
		path: 'book/child/index.md',
	});
	assert.equal(rules.templateLink, '');
	const file = new TFile('book/child/note.md');
	file.parent = value.child;
	assert.deepEqual(
		effectiveNoteRules(value.app, file as never, value.convention),
		rules,
	);
	assert.deepEqual(value.writes, []);
});
test('invalid nearest values never inherit a hidden alternative and invalid global dates retain the read fallback', () => {
	const value = fixture({
		'index.md': {
			'template-date-format': 'HH:mm',
			'add-date-to-new-notes': true,
			'new-note-template': '[[template]]',
		},
		'book/index.md': {
			'add-date-to-new-notes': 'false',
			'new-note-template': null,
		},
	});
	const rules = effectiveFolderRules(
		value.app,
		value.child,
		value.convention,
	);
	assert.equal(rules.prefixDates, false);
	assert.equal(rules.templateLink, '');
	assert.equal(rules.dateFormat, 'DD.MM.YYYY');
	assert.equal(rules.sources.dateFormat.state, 'invalid');
	assert.equal(rules.sources.prefixDates.state, 'invalid');
	assert.equal(rules.sources.templateLink.state, 'invalid');
	assert.equal(rules.sources.prefixDates.path, 'book/index.md');
	assert.match(rules.prefixIssue ?? '', /book\/index.md/);
	assert.deepEqual(value.writes, []);
});
test('missing notes show built-in defaults and absent navigation destinations without creating anything', () => {
	const value = fixture();
	const rules = effectiveFolderRules(
		value.app,
		value.child,
		value.convention,
	);
	assert.equal(rules.globalNoteExists, false);
	assert.equal(rules.localNoteExists, false);
	assert.equal(rules.localNotePath, 'book/child/index.md');
	assert.deepEqual(rules.sources.dateFormat, {
		value: 'DD.MM.YYYY',
		state: 'default',
		path: null,
	});
	assert.deepEqual(rules.sources.prefixDates, {
		value: false,
		state: 'default',
		path: null,
	});
	assert.equal(
		effectiveFolderRules(value.app, null, value.convention).folderPath,
		'',
	);
	assert.deepEqual(value.writes, []);
});
test('missing template targets and missing metadata are unavailable rather than silently inheriting', () => {
	const value = fixture({
		'index.md': { 'new-note-template': '[[missing]]' },
		'book/index.md': {},
	});
	const rules = effectiveFolderRules(
		value.app,
		value.child,
		value.convention,
	);
	assert.equal(rules.sources.templateLink.state, 'unavailable');
	assert.equal(rules.sources.templateLink.path, 'index.md');
	assert.match(rules.sources.templateLink.issue ?? '', /missing/);
	value.metadata.delete('book/index.md');
	assert.throws(
		() => effectiveFolderRules(value.app, value.child, value.convention),
		/metadata loads: book\/index.md/,
	);
});
test('custom configuration and filename records select exact source paths, and invalid records prevent stale sources', async () => {
	const value = fixture({
		'shared.md': { 'template-date-format': 'YYYY-MM-DD' },
		'book/book settings.md': { 'add-date-to-new-notes': true },
	});
	value.disk.set(
		'custom-config/plugin-settings.json',
		JSON.stringify({
			contract: 'settings-note-convention/v1',
			globalNote: 'shared.md',
			localNotePattern: '{{folder_name}} settings.md',
		}),
	);
	await value.convention.refreshAppliedConvention(true);
	const rules = effectiveFolderRules(
		value.app,
		value.child,
		value.convention,
	);
	assert.equal(rules.globalNotePath, 'shared.md');
	assert.equal(rules.localNotePath, 'book/child/child settings.md');
	assert.equal(rules.sources.prefixDates.path, 'book/book settings.md');
	value.disk.set('custom-config/plugin-settings.json', 'null');
	await assert.rejects(value.convention.refreshAppliedConvention(true));
	assert.throws(
		() => effectiveFolderRules(value.app, value.child, value.convention),
		/custom-config\/plugin-settings.json/,
	);
	assert.deepEqual(value.writes, []);
});
test('the actual unique-note plan uses saved suffixes, real collision checks and rejects unsafe output', () => {
	const value = fixture({ 'book/2026-11-10 12-34-56.md': {} });
	const now = new Date(2026, 10, 10, 12, 34, 56);
	assert.equal(
		nextUniqueNotePath(value.app, 'book', 'YYYY-MM-DD', 'HH-mm-ss', now),
		'book/2026-11-10 12-34-56-2.md',
	);
	assert.equal(
		nextUniqueNotePath(value.app, '', 'YYYY-MM-DD', '', now),
		'2026-11-10.md',
	);
	assert.throws(
		() => nextUniqueNotePath(value.app, 'book', 'DD/MM/YYYY', '', now),
		/unsafe filename/,
	);
	assert.throws(
		() => nextUniqueNotePath(value.app, 'book', 'YYYY-MM-DD', 'HH:mm', now),
		/filename-safe time/,
	);
	assert.throws(
		() =>
			nextUniqueNotePath(
				value.app,
				'book',
				'YYYY-MM-DD HH-mm',
				'H-m',
				now,
			),
		/repeat a field/,
	);
	assert.deepEqual(value.writes, []);
});
