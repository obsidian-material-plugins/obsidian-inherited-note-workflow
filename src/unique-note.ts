import { Notice, Plugin } from 'obsidian';
import type { FolderNoteConventionResolver } from './folder-note-convention';
import { effectiveFolderRules } from './note-rules';
import { nextUniqueNotePath } from './unique-note-plan';
import type { NewNotePipeline } from './new-note-pipeline';
import type { InheritedNoteWorkflowSettings } from './types';
import { settingsNoteWriteGate } from './settings-note-write-gate';
import type { NoteWriteToken } from './settings-note-write-gate';
import { focusNativeFilename } from './native-filename-focus';

export function registerUniqueNoteAction(
	plugin: Plugin,
	settings: InheritedNoteWorkflowSettings,
	pipeline: NewNotePipeline,
	convention: FolderNoteConventionResolver,
	registerCommand = true,
): {
	create(expectedFolder?: string): Promise<void>;
	dispose(): Promise<void>;
} {
	let stopped = false;
	let pending: Promise<void> | null = null;
	const run = async (
		writeToken: NoteWriteToken,
		expectedFolder?: string,
	): Promise<void> => {
		await convention.refreshAppliedConvention(true);
		const folder = plugin.app.workspace.getActiveFile()?.parent ?? null;
		const rules = effectiveFolderRules(plugin.app, folder, convention);
		if (expectedFolder !== undefined && expectedFolder !== rules.folderPath)
			throw new Error(
				'The active folder changed. Review the current destination in Workflow settings before creating the note.',
			);
		const path = nextUniqueNotePath(
			plugin.app,
			rules.folderPath,
			rules.dateFormat,
			settings.optionalFilenameTimeFormat,
		);
		let createdPath = '';
		try {
			const file = await pipeline.withManualCreation(path, async () => {
				const file = await plugin.app.vault.create(path, '');
				createdPath = file.path;
				await plugin.app.workspace.getLeaf(false).openFile(file);
				await pipeline.process(file, {
					skipPrefix: true,
					openRenameEditor: false,
					writeToken,
				});
				return file;
			});
			focusNativeFilename(plugin, file, 0, () => !stopped, true);
		} catch (error) {
			if (createdPath)
				throw new Error(
					`Created ${createdPath}, but setup did not finish: ${String(error)}. Open that note to finish it; creating again makes another file.`,
					{ cause: error },
				);
			throw error;
		}
	};

	const create = (expectedFolder?: string): Promise<void> => {
		if (stopped)
			return Promise.reject(
				new Error(
					'Note creation is paused. Recheck Workflow ownership.',
				),
			);
		if (pending) return pending;
		const task = settingsNoteWriteGate().write((token) => {
			if (stopped)
				throw new Error('Workflow stopped before note creation began.');
			return run(token, expectedFolder);
		});
		pending = task;
		void task.then(
			() => {
				if (pending === task) pending = null;
			},
			() => {
				if (pending === task) pending = null;
			},
		);
		return task;
	};
	const directCreate = () => {
		void create().catch(
			(error) =>
				new Notice(
					'Could not create the unique note: ' + String(error),
					8000,
				),
		);
	};

	plugin.addRibbonIcon('file-plus-2', 'Create new unique note', directCreate);
	if (registerCommand)
		plugin.addCommand({
			id: 'create-unique-note',
			name: 'Create new unique note',
			callback: directCreate,
		});
	return {
		create,
		dispose: async () => {
			stopped = true;
			await pending?.catch(() => undefined);
		},
	};
}
