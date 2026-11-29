import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { App, Plugin } from 'obsidian';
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
const { FolderNoteTitleSync } = await import('../src/folder-note-titles');
const { settingsNoteWriteGate } =
	await import('../src/settings-note-write-gate');
test('a new folder note refreshes its filename record after a standalone naming migration', async () => {
	const original = Object.getOwnPropertyDescriptor(global, 'window');
	const scheduled: (() => void)[] = [];
	Object.defineProperty(global, 'window', {
		configurable: true,
		value: {
			setTimeout: (callback: () => void) => {
				scheduled.push(callback);
				return scheduled.length;
			},
			clearTimeout: () => undefined,
		},
	});
	try {
		let record: string | undefined;
		let create: (file: TFile) => void = () =>
			assert.fail('Missing create listener');
		const metadata: Record<string, unknown> = {};
		const file = new TFile('Book/preferences.md');
		file.parent = { path: 'Book', name: 'Book', isRoot: () => false };
		const app = {
			vault: {
				configDir: 'config',
				getName: () => 'Fixture',
				adapter: {
					exists: async (path: string) =>
						path === 'config/plugin-settings.json' &&
						record !== undefined,
					read: async () => record ?? '',
				},
				on: (_name: string, callback: typeof create) => {
					create = callback;
					return {};
				},
			},
			metadataCache: { getFileCache: () => ({ frontmatter: metadata }) },
			fileManager: {
				processFrontMatter: async (
					_file: TFile,
					callback: (data: unknown) => void,
				) => callback(metadata),
			},
		} as unknown as App;
		const resolver = new FolderNoteConventionResolver(app);
		resolver.adopt({
			contract: 'settings-note-convention/v1',
			globalNote: 'index.md',
			localNotePattern: 'index.md',
		});
		const sync = new FolderNoteTitleSync(
			{ app, registerEvent: () => undefined } as unknown as Plugin,
			resolver,
		);
		sync.start();
		create(new TFile('assets/exercises/demo/index.md'));
		assert.equal(
			scheduled.length,
			0,
			'Exercise folder notes must not receive a title job',
		);
		await settingsNoteWriteGate().migrate(async () => {
			record = JSON.stringify({
				contract: 'settings-note-convention/v1',
				globalNote: 'index.md',
				localNotePattern: 'preferences.md',
			});
		});
		create(file);
		assert.equal(scheduled.length, 1);
		scheduled[0]!();
		await new Promise((resolve) => setImmediate(resolve));
		await sync.dispose();
		assert.equal(metadata.title, 'Book');
	} finally {
		if (original) Object.defineProperty(global, 'window', original);
		else Reflect.deleteProperty(global, 'window');
	}
});
