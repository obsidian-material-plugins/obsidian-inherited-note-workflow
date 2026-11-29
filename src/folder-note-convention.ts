import { normalizePath } from 'obsidian';
import type { App, TFile, TFolder } from 'obsidian';
import {
	resolveSettingsNoteConvention,
	parseSettingsNoteConvention,
	validSettingsNoteName,
} from './settings-note-convention';
import { settingsNoteWriteGate } from './settings-note-write-gate';
export interface FolderNoteConventionSnapshot {
	pattern: string;
	extension: '.md';
	rootPath: string;
}
/** Read-only current filename selection for inherited note workflow. */
export class FolderNoteConventionResolver {
	issue: string | null = null;
	private recordEpoch = -1;
	private applied = resolveSettingsNoteConvention({});
	constructor(private readonly app: App) {}
	async refreshAppliedConvention(force = false): Promise<void> {
		const epoch = settingsNoteWriteGate().epoch;
		if (!force && !this.issue && this.recordEpoch === epoch) return;
		const config = this.app.vault.configDir;
		if (
			!config ||
			config.includes(':') ||
			config
				.split(/[\\/]/)
				.some((part) => !part || part === '.' || part === '..') ||
			[...config].some(
				(c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
			)
		) {
			this.issue = 'Invalid vault configuration directory';
			throw new Error(this.issue);
		}
		const recordPath = normalizePath(config + '/plugin-settings.json');
		try {
			const records: { new?: unknown } = {};
			if (await this.app.vault.adapter.exists(recordPath))
				records.new = JSON.parse(
					await this.app.vault.adapter.read(recordPath),
				) as unknown;
			this.applied = resolveSettingsNoteConvention(records);
			this.issue = null;
			this.recordEpoch = epoch;
		} catch (error) {
			this.issue = 'Check ' + recordPath + ': ' + String(error);
			throw new Error(this.issue);
		}
	}
	snapshot(): FolderNoteConventionSnapshot {
		return {
			pattern: this.applied.localNotePattern.slice(0, -3),
			extension: '.md',
			rootPath: this.applied.globalNote,
		};
	}
	rootPath(): string {
		return this.applied.globalNote;
	}
	folderPath(folder: Pick<TFolder, 'path' | 'name'>): string {
		const name = this.applied.localNotePattern.replace(
			'{{folder_name}}',
			folder.name,
		);
		if (!validSettingsNoteName(name))
			throw new Error('Unsafe settings-note filename in ' + folder.path);
		return normalizePath(folder.path + '/' + name);
	}
	isFolderNote(file: TFile): boolean {
		if (file.extension !== 'md' || !file.parent || file.parent.isRoot())
			return false;
		try {
			return file.path === this.folderPath(file.parent);
		} catch {
			return false;
		}
	}
	adopt(record: unknown): void {
		this.applied = {
			...parseSettingsNoteConvention(record),
			source: 'new',
		};
		this.issue = null;
		this.recordEpoch = settingsNoteWriteGate().epoch;
	}
	isRootWorkflowNote(file: TFile): boolean {
		return file.path === this.rootPath();
	}
}
