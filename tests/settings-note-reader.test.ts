import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { App } from 'obsidian';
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

import { readFileSync } from 'node:fs';
const { FolderNoteConventionResolver } =
	await import('../src/folder-note-convention');
const { settingsNoteWriteGate } =
	await import('../src/settings-note-write-gate');
const { parseSettingsNoteConvention, validSettingsNoteName } =
	await import('../src/settings-note-convention');
interface Corpus {
	cases: { id: string; valid: boolean; input: unknown }[];
	pathCases: {
		id: string;
		pattern: string;
		folder: string;
		expected: string | null;
	}[];
	resolutionCases: {
		id: string;
		records: { new?: unknown };
		readErrors?: string[];
		expected: {
			status: string;
			globalNote?: string;
			localNotePattern?: string;
		};
	}[];
}
const corpus = JSON.parse(
	readFileSync(
		new URL('./fixtures/settings-note-convention-v1.json', import.meta.url),
		'utf8',
	),
) as Corpus;
function fixture() {
	const disk = new Map<string, string>();
	const probes: string[] = [];
	const app = {
		vault: {
			configDir: 'vault-config',
			adapter: {
				exists: async (file: string) => {
					probes.push(file);
					return disk.has(file);
				},
				read: async (file: string) => disk.get(file)!,
				write: () => assert.fail('Reader cannot write'),
			},
		},
	} as unknown as App;
	return { disk, probes, resolver: new FolderNoteConventionResolver(app) };
}
for (const f of corpus.resolutionCases)
	test('read-only selection: ' + f.id, async () => {
		const value = fixture();
		if (Object.hasOwn(f.records, 'new'))
			value.disk.set(
				'vault-config/plugin-settings.json',
				JSON.stringify(f.records.new),
			);
		if (f.readErrors?.length)
			value.disk.set('vault-config/plugin-settings.json', '{');
		const before = new Map(value.disk);
		if (f.expected.status === 'resolved') {
			await value.resolver.refreshAppliedConvention();
			assert.equal(value.resolver.rootPath(), f.expected.globalNote);
			assert.equal(
				value.resolver.snapshot().pattern + '.md',
				f.expected.localNotePattern,
			);
		} else await assert.rejects(value.resolver.refreshAppliedConvention());
		assert.deepEqual(value.disk, before);
	});
test('old root records are inert and current names refresh after a filename transaction', async () => {
	const f = fixture();
	f.disk.set('.obsidian-to-quartz-workspace.json', 'not parsed');
	await f.resolver.refreshAppliedConvention();
	assert.equal(f.resolver.rootPath(), 'index.md');
	await settingsNoteWriteGate().migrate(async () => {
		f.disk.set(
			'vault-config/plugin-settings.json',
			JSON.stringify({
				contract: 'settings-note-convention/v1',
				globalNote: 'Overview.md',
				localNotePattern: '{{folder_name}}.md',
			}),
		);
	});
	await f.resolver.refreshAppliedConvention();
	assert.equal(f.resolver.rootPath(), 'Overview.md');
	assert.equal(
		f.resolver.folderPath({ path: 'Book', name: 'Book' }),
		'Book/Book.md',
	);
	assert.throws(() => f.resolver.folderPath({ path: 'CON', name: 'CON' }));
	assert.equal(
		f.probes.includes('.obsidian-to-quartz-workspace.json'),
		false,
	);
});

for (const f of corpus.cases)
	test('current convention grammar: ' + f.id, () => {
		if (f.valid) parseSettingsNoteConvention(f.input);
		else assert.throws(() => parseSettingsNoteConvention(f.input));
	});
for (const f of corpus.pathCases)
	test('current expanded path: ' + f.id, () => {
		const name = f.pattern.replace(
			'{{folder_name}}',
			f.folder.split('/').at(-1)!,
		);
		assert.equal(
			validSettingsNoteName(name) ? f.folder + '/' + name : null,
			f.expected,
		);
	});
