import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { App } from 'obsidian';
import { TFile } from './obsidian-runtime-stub';
import { DEFAULT_SETTINGS } from '../src/types';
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
const { Plugin } = await import('obsidian');
const { FolderNoteConventionResolver } =
	await import('../src/folder-note-convention');
const { CreatedFromFilenameSync } =
	await import('../src/created-from-filename');
const { NewNotePipeline } = await import('../src/new-note-pipeline');
class FixturePlugin extends Plugin {
	settings = structuredClone(DEFAULT_SETTINGS);
	readonly folderNoteConvention = new FolderNoteConventionResolver(this.app);
	async onload(): Promise<void> {
		await this.folderNoteConvention.refreshAppliedConvention(true);
	}
}
function runtime(metadata: Record<string, unknown> = {}) {
	const root = new TFile('index.md');
	const files = new Map([[root.path, root]]);
	const disk = new Map<string, string>([
		[root.path, '---\ntitle: Authored\n---\nBody\n'],
	]);
	const changes: string[] = [];
	const events = new Map<
		string,
		Array<(file: TFile, oldPath?: string) => void>
	>();
	const on = (
		name: string,
		callback: (file: TFile, oldPath?: string) => void,
	) => {
		events.set(name, [...(events.get(name) ?? []), callback]);
		return {};
	};
	let failRecord = '';
	const app = {
		vault: {
			configDir: 'vault-config',
			getName: () => 'Fixture',
			getRoot: () => ({ children: [] }),
			getMarkdownFiles: () => [...files.values()],
			getAllLoadedFiles: () => [...files.values()],
			getAbstractFileByPath: (path: string) => files.get(path),
			on,
			cachedRead: (file: TFile) =>
				Promise.resolve(disk.get(file.path) ?? ''),
			read: (file: TFile) => Promise.resolve(disk.get(file.path) ?? ''),
			process: (file: TFile, update: (raw: string) => string) => {
				disk.set(file.path, update(disk.get(file.path) ?? ''));
				return Promise.resolve();
			},
			adapter: {
				exists: (path: string) =>
					Promise.resolve(disk.has(path) || path === 'vault-config'),
				read: (path: string) => Promise.resolve(disk.get(path) ?? ''),
				write: (path: string, raw: string) => {
					if (path === failRecord)
						return Promise.reject(new Error('Record write failed'));
					disk.set(path, raw);
					changes.push(path);
					return Promise.resolve();
				},
				mkdir: () => Promise.resolve(),
				remove: (path: string) => {
					disk.delete(path);
					return Promise.resolve();
				},
			},
		},
		workspace: { onLayoutReady: () => undefined },
		metadataCache: {
			getFileCache: () => ({ frontmatter: metadata }),
			getFirstLinkpathDest: (path: string) =>
				files.get(path.endsWith('.md') ? path : `${path}.md`),
			on,
		},
		fileManager: {
			processFrontMatter: (
				_file: TFile,
				callback: (value: unknown) => void,
			) => {
				changes.push('frontmatter');
				callback(metadata);
				return Promise.resolve();
			},
			renameFile: (file: TFile, destination: string) => {
				const old = file.path;
				if (files.has(destination))
					return Promise.reject(new Error('Collision'));
				files.delete(old);
				file.path = destination;
				file.basename = destination.replace(/\.md$/, '');
				files.set(destination, file);
				disk.set(destination, disk.get(old) ?? '');
				disk.delete(old);
				changes.push(`${old} -> ${destination}`);
				for (const callback of events.get('rename') ?? [])
					callback(file, old);
				return Promise.resolve();
			},
		},
	};
	const plugin = new FixturePlugin(
		app as unknown as App,
		{ id: 'inherited-note-workflow' } as never,
	);
	return {
		app,
		plugin,
		root,
		files,
		disk,
		changes,
		events,
		metadata,
		fail: (path: string) => {
			failRecord = path;
		},
	};
}

test('optional unique-note time does not block ordinary date seeds or owned timestamp changes', async () => {
	for (const [suffix, expectedTime] of [
		['', '12:13:14'],
		[' 07-08', '07:08:14'],
	]) {
		const value = runtime({ 'template-date-format': 'DD.MM.YYYY' });
		value.plugin.settings.optionalFilenameTimeFormat = 'HH-mm';
		await value.plugin.onload();
		const note = new TFile(`28.10.2026${suffix}_topic.md`);
		value.files.set(note.path, note);
		value.disk.set(note.path, 'Authored body\n');
		const dates = new CreatedFromFilenameSync(
			value.plugin,
			value.plugin.settings,
			async () => undefined,
			{ request: () => undefined } as never,
			value.plugin.folderNoteConvention,
		);
		await dates.start();
		await dates.seedNewNote(
			note as never,
			{
				createdKey: 'created',
				updatedKey: 'updated',
				outputFormat: "yyyy-MM-dd'T'HH:mm:ss",
			},
			new Date(2026, 10, 14, 12, 13, 14),
		);
		assert.equal(value.metadata.created, `2026-10-28T${expectedTime}`);
		await value.app.fileManager.renameFile(
			note,
			`29.10.2026${suffix}_topic.md`,
		);
		await dates.dispose();
		assert.equal(value.metadata.created, `2026-10-29T${expectedTime}`);
		assert.equal(value.disk.get(note.path), 'Authored body\n');
		assert.deepEqual(
			value.plugin.settings.filenameCreatedOwnership?.[note.path],
			{ key: 'created', value: value.metadata.created },
		);
	}
});

test('exercise Markdown is outside creation, date seeding and automatic filename batches', async () => {
	const value = runtime({
		'add-date-to-new-notes': true,
		'template-date-format': 'YYYY-MM-DD',
	});
	value.plugin.settings.dateFormatInitialized = true;
	value.plugin.settings.lastValidDateFormat = 'DD.MM.YYYY';
	await value.plugin.onload();
	const note = new TFile('assets/exercises/demo/28.10.2026-readme.md');
	value.files.set(note.path, note);
	const raw = '# Program documentation\n';
	value.disk.set(note.path, raw);
	const initialized: string[] = [];
	const sorted: string[] = [];
	const pipeline = new NewNotePipeline(
		value.plugin,
		{ request: (reason: string) => sorted.push(reason) } as never,
		value.plugin.folderNoteConvention,
		async (file) => {
			initialized.push(file.path);
		},
	);
	await pipeline.process(note as never);
	assert.deepEqual(initialized, []);
	const dates = new CreatedFromFilenameSync(
		value.plugin,
		value.plugin.settings,
		async () => undefined,
		{ request: (reason: string) => sorted.push(reason) } as never,
		value.plugin.folderNoteConvention,
	);
	await dates.seedNewNote(note as never, {
		createdKey: 'created',
		updatedKey: 'updated',
		outputFormat: 'yyyy-MM-dd',
	});
	await dates.start();
	for (const event of ['modify', 'changed'])
		for (const callback of value.events.get(event) ?? []) callback(note);
	await dates.dispose();
	await pipeline.dispose();
	assert.deepEqual(value.changes, []);
	assert.deepEqual(sorted, []);
	assert.equal(value.disk.get(note.path), raw);
	assert.equal(note.path, 'assets/exercises/demo/28.10.2026-readme.md');
	assert.equal(
		value.plugin.settings.filenameCreatedOwnership?.[note.path],
		undefined,
	);
});

test('exercise exclusions do not capture similarly named ordinary-note folders', async () => {
	const value = runtime();
	await value.plugin.onload();
	const note = new TFile('assets/exercises-notes/readme.md');
	value.files.set(note.path, note);
	value.disk.set(note.path, 'Ordinary note\n');
	const initialized: string[] = [];
	const pipeline = new NewNotePipeline(
		value.plugin,
		{ request: () => undefined } as never,
		value.plugin.folderNoteConvention,
		async (file) => {
			initialized.push(file.path);
		},
	);
	await pipeline.process(note as never);
	await pipeline.dispose();
	assert.deepEqual(initialized, [note.path]);
});

test('vault create initializes an initially empty note and leaves a populated arrival untouched', async (t) => {
	const value = runtime();
	await value.plugin.onload();
	const callbacks: Array<() => void> = [];
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: {
			setTimeout: (callback: () => void) => callbacks.push(callback),
		},
	});
	t.after(() => {
		Reflect.deleteProperty(globalThis, 'window');
	});
	const initialized: string[] = [];
	const sorted: string[] = [];
	const pipeline = new NewNotePipeline(
		value.plugin,
		{ request: (reason: string) => sorted.push(reason) } as never,
		value.plugin.folderNoteConvention,
		async (file) => {
			initialized.push(file.path);
		},
	);
	const process = t.mock.method(pipeline, 'process');
	pipeline.start();
	const imported = new TFile('Imported.md');
	const original = '---\ncreated: 2001-02-03\n---\nAuthored text\n';
	imported.stat.size = Buffer.byteLength(original);
	const blank = new TFile('Untitled.md');
	for (const [file, contents] of [
		[imported, original],
		[blank, ''],
	] as const) {
		value.files.set(file.path, file);
		value.disk.set(file.path, contents);
		for (const callback of value.events.get('create') ?? []) callback(file);
	}
	const typed = 'Text entered before initialization';
	blank.stat.size = Buffer.byteLength(typed);
	value.disk.set(blank.path, typed);
	assert.equal(callbacks.length, 1);
	const [run] = callbacks;
	assert.ok(run);
	run();
	assert.equal(process.mock.callCount(), 1);
	await process.mock.calls[0]?.result;
	await pipeline.dispose();
	assert.deepEqual(initialized, [blank.path]);
	assert.deepEqual(sorted, ['new note: Untitled.md']);
	assert.equal(value.disk.get(imported.path), original);
	assert.equal(value.disk.get(blank.path), typed);
});

test('startup and later filename renames preserve unowned authored creation dates', async () => {
	const value = runtime({ created: 'Authored', updated: 'Authored update' });
	await value.plugin.onload();
	const note = new TFile('28.10.2026 note.md');
	value.files.set(note.path, note);
	value.disk.set(note.path, '---\ncreated: Authored\n---\nBody\n');
	const dates = new CreatedFromFilenameSync(
		value.plugin,
		value.plugin.settings,
		() => Promise.resolve(),
		{ request: () => undefined } as never,
		value.plugin.folderNoteConvention,
	);
	await dates.start();
	assert.deepEqual(value.changes, []);
	await value.app.fileManager.renameFile(note, '29.10.2026 note.md');
	await dates.dispose();
	assert.equal(value.metadata.created, 'Authored');
	assert.equal(value.metadata.updated, 'Authored update');
	assert.equal(
		Array.from<string>(value.changes).includes('frontmatter'),
		false,
	);
});

test('new-note seeding claims only its own value, follows renames, and relinquishes after external edits', async () => {
	const value = runtime();
	await value.plugin.onload();
	const note = new TFile('28.10.2026 note.md');
	value.files.set(note.path, note);
	value.disk.set(note.path, 'Body\n');
	const dates = new CreatedFromFilenameSync(
		value.plugin,
		value.plugin.settings,
		() => Promise.resolve(),
		{ request: () => undefined } as never,
		value.plugin.folderNoteConvention,
	);
	await dates.start();
	assert.deepEqual(value.changes, []);
	await dates.seedNewNote(
		note as never,
		{
			createdKey: 'created',
			updatedKey: 'updated',
			outputFormat: 'yyyy-MM-dd',
		},
		new Date('2026-10-28T12:00:00Z'),
	);
	assert.equal(value.metadata.created, '2026-10-28');
	assert.equal(
		value.plugin.settings.filenameCreatedOwnership?.[note.path]?.value,
		'2026-10-28',
	);
	await value.app.fileManager.renameFile(note, '29.10.2026 note.md');
	// Drain the tracked rename before inspecting its committed provenance.
	await new Promise((resolve) => setImmediate(resolve));
	assert.match(String(value.metadata.created), /^2026-10-29/);
	value.metadata.created = 'External value';
	for (const callback of value.events.get('changed') ?? []) callback(note);
	await value.app.fileManager.renameFile(note, '30.10.2026 note.md');
	await dates.dispose();
	assert.equal(value.metadata.created, 'External value');
	assert.equal(
		value.plugin.settings.filenameCreatedOwnership?.[note.path],
		undefined,
	);
});

test('atomic creation-date revalidation preserves a concurrent authored edit', async () => {
	const value = runtime({ created: '2026-10-28' });
	await value.plugin.onload();
	const note = new TFile('28.10.2026 note.md');
	value.files.set(note.path, note);
	value.disk.set(note.path, 'Body\n');
	value.plugin.settings.filenameCreatedOwnership = {
		[note.path]: { key: 'created', value: '2026-10-28' },
	};
	const dates = new CreatedFromFilenameSync(
		value.plugin,
		value.plugin.settings,
		() => Promise.resolve(),
		{ request: () => undefined } as never,
		value.plugin.folderNoteConvention,
	);
	await dates.start();
	value.app.fileManager.processFrontMatter = (_file, callback) => {
		value.metadata.created = 'Concurrent edit';
		callback(value.metadata);
		return Promise.resolve();
	};
	await value.app.fileManager.renameFile(note, '29.10.2026 note.md');
	await dates.dispose();
	assert.equal(value.metadata.created, 'Concurrent edit');
	assert.equal(
		value.plugin.settings.filenameCreatedOwnership?.[note.path],
		undefined,
	);
});

test('a local settings note retains its filename and body when it enables a prefix and template', async () => {
	const value = runtime({
		'add-date-to-new-notes': true,
		'new-note-template': '[[templates/authored]]',
	});
	await value.plugin.onload();
	const note = new TFile('Book/index.md');
	note.parent = { isRoot: () => false, path: 'Book', name: 'Book' };
	value.files.set(note.path, note);
	value.disk.set(note.path, '# Authored settings body\n');
	let seeds = 0;
	const pipeline = new NewNotePipeline(
		value.plugin,
		{ request: () => undefined } as never,
		value.plugin.folderNoteConvention,
		() => {
			seeds++;
			return Promise.resolve();
		},
	);
	await pipeline.process(note as never, { openRenameEditor: false });
	assert.equal(note.path, 'Book/index.md');
	assert.equal(value.disk.get(note.path), '# Authored settings body\n');
	assert.equal(seeds, 1);
	assert.deepEqual(value.changes, []);
	await pipeline.dispose();
});

test('startup drops orphaned private provenance without changing note timestamps', async () => {
	const value = runtime({ created: 'Authored' });
	await value.plugin.onload();
	value.plugin.settings.filenameCreatedOwnership = {
		'missing.md': { key: 'created', value: 'Old value' },
	};
	let saves = 0;
	const dates = new CreatedFromFilenameSync(
		value.plugin,
		value.plugin.settings,
		() => {
			saves++;
			return Promise.resolve();
		},
		{ request: () => undefined } as never,
		value.plugin.folderNoteConvention,
	);
	await dates.start();
	assert.deepEqual(value.plugin.settings.filenameCreatedOwnership, {});
	assert.equal(value.metadata.created, 'Authored');
	assert.deepEqual(value.changes, []);
	assert.equal(saves, 1);
	await dates.dispose();
});

test('numeric Date Manager seeds retain typed provenance across renames and external edits', async () => {
	const value = runtime({});
	await value.plugin.onload();
	const note = new TFile('31.10.2026 note.md');
	value.files.set(note.path, note);
	value.disk.set(note.path, 'Body\n');
	const manager = {
		createdKey: 'created',
		updatedKey: 'updated',
		outputFormat: 't',
		timezone: 'Pacific/Auckland',
		numberProperties: true,
	};
	Object.assign(value.app, {
		plugins: {
			plugins: {
				'frontmatter-date-manager': {
					settings: {
						headerCreated: 'created',
						headerUpdated: 'updated',
						dateFormat: 't',
						timezone: manager.timezone,
						enableNumberProperties: true,
					},
				},
			},
		},
	});
	const dates = new CreatedFromFilenameSync(
		value.plugin,
		value.plugin.settings,
		() => Promise.resolve(),
		{ request: () => undefined } as never,
		value.plugin.folderNoteConvention,
	);
	await dates.start();
	await dates.seedNewNote(
		note as never,
		manager,
		new Date('2026-10-31T00:30:00Z'),
	);
	assert.equal(typeof value.metadata.created, 'number');
	const seeded = value.metadata.created as number;
	assert.equal(
		value.plugin.settings.filenameCreatedOwnership?.[note.path]?.value,
		seeded,
	);
	await value.app.fileManager.renameFile(note, '01.11.2026 note.md');
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(value.metadata.created, seeded + 86400);
	value.metadata.created = 'External edit';
	await value.app.fileManager.renameFile(note, '02.11.2026 note.md');
	await dates.dispose();
	assert.equal(value.metadata.created, 'External edit');
});

test('partial automatic batches persist exact paths, keep unresolved baseline and resume after reload without renaming completed files again', async () => {
	const value = runtime({
		'template-date-format': 'MM.DD.YYYY',
		created: 'Authored',
		updated: 'Authored update',
	});
	await value.plugin.onload();
	Object.assign(value.plugin.settings, {
		dateFormatInitialized: true,
		lastValidDateFormat: 'DD.MM.YYYY',
	});
	for (const name of [
		'05.06.2026 a.md',
		'06.07.2026 b.md',
		'07.08.2026 c.md',
		'06.05.2026 a.md',
	]) {
		const file = new TFile(name);
		value.files.set(name, file);
		value.disk.set(name, 'Authored body');
	}
	// a is blocked, b fails once, c succeeds. The two date grammars deliberately overlap.
	const original = value.app.fileManager.renameFile;
	let fail = true;
	value.app.fileManager.renameFile = (file, destination) =>
		file.path === '06.07.2026 b.md' && fail
			? Promise.reject(new Error('Disk temporarily unavailable'))
			: original(file, destination);
	const snapshots: string[] = [];
	let sorts = 0;
	const create = () =>
		new CreatedFromFilenameSync(
			value.plugin,
			value.plugin.settings,
			() => {
				snapshots.push(JSON.stringify(value.plugin.settings));
				return Promise.resolve();
			},
			{
				request: () => {
					sorts++;
				},
			} as never,
			value.plugin.folderNoteConvention,
		);
	const dates = create();
	await dates.start();
	const batch = value.plugin.settings.filenameDateBatch!;
	assert.equal(value.plugin.settings.lastValidDateFormat, 'DD.MM.YYYY');
	assert.equal(
		batch.changes.find((change) => change.source === '05.06.2026 a.md')
			?.state,
		'blocked',
	);
	assert.equal(
		batch.changes.find((change) => change.source === '06.07.2026 b.md')
			?.state,
		'failed',
	);
	assert.equal(
		batch.changes.find((change) => change.source === '07.08.2026 c.md')
			?.state,
		'renamed',
	);
	assert.ok(value.files.has('08.07.2026 c.md'));
	assert.equal(sorts, 1);
	assert.ok(
		snapshots.some((raw) => {
			const snapshot = JSON.parse(raw) as {
				filenameDateBatch?: { changes: { state: string }[] };
			};
			return snapshot.filenameDateBatch?.changes.every(
				(change) => change.state === 'pending',
			);
		}),
	);
	await dates.dispose();
	const { normalizeWorkflowSettings } = await import('../src/settings-model');
	Object.assign(
		value.plugin.settings,
		normalizeWorkflowSettings(JSON.parse(snapshots.at(-1)!)),
	);
	fail = false;
	value.files.delete('06.05.2026 a.md');
	const reloaded = create();
	await reloaded.start();
	await reloaded.dispose();
	assert.equal(value.plugin.settings.lastValidDateFormat, 'MM.DD.YYYY');
	assert.ok(value.files.has('08.07.2026 c.md'));
	assert.equal(value.files.has('07.08.2026 c.md'), false);
	assert.ok(value.files.has('06.05.2026 a.md'));
	assert.ok(value.files.has('07.06.2026 b.md'));
	assert.equal(value.metadata.created, 'Authored');
	assert.equal(value.metadata.updated, 'Authored update');
	assert.equal(sorts, 2);
});

test('first valid format establishes a baseline; invalid or missing formats never create a batch', async () => {
	for (const raw of [undefined, 'invalid', 'DD/MM/YYYY']) {
		const value = runtime(
			raw === undefined ? {} : { 'template-date-format': raw },
		);
		await value.plugin.onload();
		const note = new TFile('2026-10-28.md');
		value.files.set(note.path, note);
		const dates = new CreatedFromFilenameSync(
			value.plugin,
			value.plugin.settings,
			() => Promise.resolve(),
			{ request: () => undefined } as never,
			value.plugin.folderNoteConvention,
		);
		await dates.start();
		assert.equal(value.plugin.settings.dateFormatInitialized, false);
		value.metadata['template-date-format'] = 'YYYY-MM-DD';
		await dates.retryFilenameBatch();
		assert.equal(value.plugin.settings.lastValidDateFormat, 'YYYY-MM-DD');
		assert.equal(value.plugin.settings.filenameDateBatch, undefined);
		assert.ok(value.files.has('2026-10-28.md'));
		value.metadata['template-date-format'] = 'YYYY.MM.DD';
		await dates.retryFilenameBatch();
		await dates.dispose();
		assert.ok(value.files.has('2026.10.28.md'));
	}
});

test('an unfinished batch refuses a different target format until its original target is restored', async () => {
	const value = runtime({ 'template-date-format': 'YYYY-MM-DD' });
	await value.plugin.onload();
	Object.assign(value.plugin.settings, {
		dateFormatInitialized: true,
		lastValidDateFormat: 'DD.MM.YYYY',
	});
	for (const name of ['28.10.2026.md', '2026-10-28.md'])
		value.files.set(name, new TFile(name));
	const dates = new CreatedFromFilenameSync(
		value.plugin,
		value.plugin.settings,
		() => Promise.resolve(),
		{ request: () => undefined } as never,
		value.plugin.folderNoteConvention,
	);
	await dates.start();
	value.metadata['template-date-format'] = 'YYYY.MM.DD';
	await assert.rejects(
		dates.retryFilenameBatch(),
		/Restore that global date format/,
	);
	assert.ok(value.files.has('28.10.2026.md'));
	assert.equal(value.plugin.settings.lastValidDateFormat, 'DD.MM.YYYY');
	await dates.dispose();
});

test('filename changes drain before a naming migration, and unload waits for an active rename while leaving later paths pending', async () => {
	const value = runtime({ 'template-date-format': 'YYYY-MM-DD' });
	await value.plugin.onload();
	Object.assign(value.plugin.settings, {
		dateFormatInitialized: true,
		lastValidDateFormat: 'DD.MM.YYYY',
	});
	for (const name of ['28.10.2026.md', '29.10.2026.md'])
		value.files.set(name, new TFile(name));
	const original = value.app.fileManager.renameFile;
	let entered: () => void = () => assert.fail('Rename not initialized');
	const started = new Promise<void>((resolve) => {
		entered = resolve;
	});
	let finish: () => void = () => assert.fail('Rename not started');
	value.app.fileManager.renameFile = async (file, target) => {
		entered();
		await new Promise<void>((resolve) => {
			finish = resolve;
		});
		await original(file, target);
	};
	const dates = new CreatedFromFilenameSync(
		value.plugin,
		value.plugin.settings,
		() => Promise.resolve(),
		{ request: () => undefined } as never,
		value.plugin.folderNoteConvention,
	);
	const running = dates.start();
	await started;
	const { settingsNoteWriteGate } =
		await import('../src/settings-note-write-gate');
	let named = false;
	const naming = settingsNoteWriteGate().migrate(() => {
		named = true;
		return Promise.resolve();
	});
	let closed = false;
	const closing = dates.dispose().then(() => {
		closed = true;
	});
	await Promise.resolve();
	assert.equal(named, false);
	assert.equal(closed, false);
	finish();
	await Promise.all([running, naming, closing]);
	assert.equal(named, true);
	assert.equal(closed, true);
	assert.ok(value.files.has('2026-10-28.md'));
	assert.ok(value.files.has('29.10.2026.md'));
	assert.equal(
		value.plugin.settings.filenameDateBatch?.changes.find(
			(change) => change.source === '29.10.2026.md',
		)?.state,
		'pending',
	);
	assert.equal(value.plugin.settings.lastValidDateFormat, 'DD.MM.YYYY');
});

test('a journal save failure stops before file writes and preserves a retryable exact plan', async () => {
	const value = runtime({ 'template-date-format': 'YYYY-MM-DD' });
	await value.plugin.onload();
	Object.assign(value.plugin.settings, {
		dateFormatInitialized: true,
		lastValidDateFormat: 'DD.MM.YYYY',
	});
	const note = new TFile('28.10.2026.md');
	value.files.set(note.path, note);
	let fail = true;
	let sorts = 0;
	const dates = new CreatedFromFilenameSync(
		value.plugin,
		value.plugin.settings,
		() =>
			fail
				? Promise.reject(new Error('Cannot save operation journal'))
				: Promise.resolve(),
		{
			request: () => {
				sorts++;
			},
		} as never,
		value.plugin.folderNoteConvention,
	);
	await assert.rejects(dates.start(), /Cannot save operation journal/);
	assert.ok(value.files.has('28.10.2026.md'));
	assert.equal(sorts, 0);
	assert.equal(value.plugin.settings.lastValidDateFormat, 'DD.MM.YYYY');
	fail = false;
	await dates.retryFilenameBatch();
	await dates.dispose();
	assert.ok(value.files.has('2026-10-28.md'));
	assert.equal(sorts, 1);
});

test('a blocked filename retains its established date interpretation and owned timestamp during a partial batch', async () => {
	const created = '2026-06-05T00:00:00';
	const value = runtime({ 'template-date-format': 'MM.DD.YYYY', created });
	await value.plugin.onload();
	Object.assign(value.plugin.settings, {
		dateFormatInitialized: true,
		lastValidDateFormat: 'DD.MM.YYYY',
		filenameCreatedOwnership: {
			'05.06.2026.md': { key: 'created', value: created },
		},
	});
	for (const name of ['05.06.2026.md', '06.05.2026.md'])
		value.files.set(name, new TFile(name));
	const dates = new CreatedFromFilenameSync(
		value.plugin,
		value.plugin.settings,
		() => Promise.resolve(),
		{ request: () => undefined } as never,
		value.plugin.folderNoteConvention,
	);
	await dates.start();
	await dates.dispose();
	assert.equal(
		value.plugin.settings.filenameDateBatch?.changes[0]?.state,
		'blocked',
	);
	assert.equal(value.metadata.created, created);
	assert.equal(
		value.plugin.settings.filenameCreatedOwnership?.['05.06.2026.md']
			?.value,
		created,
	);
});

test('retry does not rename a replacement file that happens to reuse an unfinished source path', async () => {
	const value = runtime({ 'template-date-format': 'YYYY-MM-DD' });
	await value.plugin.onload();
	Object.assign(value.plugin.settings, {
		dateFormatInitialized: true,
		lastValidDateFormat: 'DD.MM.YYYY',
	});
	for (const name of ['28.10.2026.md', '2026-10-28.md'])
		value.files.set(name, new TFile(name));
	const dates = new CreatedFromFilenameSync(
		value.plugin,
		value.plugin.settings,
		() => Promise.resolve(),
		{ request: () => undefined } as never,
		value.plugin.folderNoteConvention,
	);
	await dates.start();
	value.files.delete('2026-10-28.md');
	const replacement = new TFile('28.10.2026.md');
	replacement.stat.ctime = 1;
	value.files.set(replacement.path, replacement);
	await dates.retryFilenameBatch();
	await dates.dispose();
	assert.equal(
		value.plugin.settings.filenameDateBatch?.changes[0]?.state,
		'skipped',
	);
	assert.ok(value.files.has('28.10.2026.md'));
	assert.equal(value.files.has('2026-10-28.md'), false);
});
