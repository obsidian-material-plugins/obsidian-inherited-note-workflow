import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { App, Plugin } from 'obsidian';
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
const { registerUniqueNoteAction } = await import('../src/unique-note');
const { FolderNoteConventionResolver } =
	await import('../src/folder-note-convention');
function fixture() {
	globalThis.window = { setTimeout: () => 0 } as unknown as Window &
		typeof globalThis;
	const files = new Map<string, TFile>([['index.md', new TFile('index.md')]]);
	const created: string[] = [];
	let finish: () => void = () => assert.fail('Create not pending');
	let entered: () => void = () => assert.fail('Create not requested');
	const started = new Promise<void>((resolve) => {
		entered = resolve;
	});
	let fail = false;
	const app = {
		vault: {
			configDir: 'custom-config',
			getAbstractFileByPath: (path: string) => files.get(path),
			adapter: { exists: () => Promise.resolve(false) },
			create: async (path: string) => {
				entered();
				await new Promise<void>((resolve) => {
					finish = resolve;
				});
				const file = new TFile(path);
				files.set(path, file);
				created.push(path);
				return file;
			},
		},
		workspace: {
			getActiveFile: () => null,
			getLeaf: () => ({ openFile: () => Promise.resolve() }),
		},
		metadataCache: {
			getFileCache: () => ({
				frontmatter: { 'template-date-format': 'YYYY-MM-DD' },
			}),
		},
	} as unknown as App;
	const plugin = {
		app,
		addRibbonIcon: () => undefined,
		addCommand: () => undefined,
	} as unknown as Plugin;
	const pipeline = {
		withManualCreation: (_path: string, operation: () => Promise<TFile>) =>
			operation(),
		process: () =>
			fail
				? Promise.reject(new Error('Invalid timestamp setup'))
				: Promise.resolve(),
	};
	const action = registerUniqueNoteAction(
		plugin,
		structuredClone(DEFAULT_SETTINGS),
		pipeline as never,
		new FolderNoteConventionResolver(app),
		false,
	);
	return {
		action,
		created,
		started,
		finish: () => finish(),
		fail: () => {
			fail = true;
		},
	};
}
test('repeated unique-note submissions share one pending creation and retain partial files with an actionable error', async () => {
	const value = fixture();
	value.fail();
	const first = value.action.create('');
	const second = value.action.create('');
	assert.equal(first, second);
	await value.started;
	const failure = assert.rejects(
		first,
		/Created .*setup did not finish.*creating again makes another file/,
	);
	value.finish();
	await failure;
	assert.equal(value.created.length, 1);
	await value.action.dispose();
});
test('a stale settings destination is rejected before any file is created', async () => {
	const value = fixture();
	await assert.rejects(value.action.create('book'), /active folder changed/);
	assert.deepEqual(value.created, []);
	await value.action.dispose();
});
test('dispose drains a started creation and rejects later requests', async () => {
	const value = fixture();
	const pending = value.action.create('');
	await value.started;
	let closed = false;
	const closing = value.action.dispose().then(() => {
		closed = true;
	});
	await Promise.resolve();
	assert.equal(closed, false);
	value.finish();
	await Promise.all([pending, closing]);
	assert.equal(value.created.length, 1);
	await assert.rejects(value.action.create(), /paused/);
});
