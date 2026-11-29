import { Notice, Plugin, TFile } from 'obsidian';
import { CompanionRuntime } from './companion-runtime';
import { openOwnSettings } from './companion-settings';
import { FolderNoteConventionResolver } from './folder-note-convention';
import { CreatedFromFilenameSync } from './created-from-filename';
import { NewNotePipeline } from './new-note-pipeline';
import { FolderNoteTitleSync } from './folder-note-titles';
import { SortingCoordinator } from './sorting';
import { registerUniqueNoteAction } from './unique-note';
import { PluginServiceScope } from './service-scope';
import { settingsNoteWriteGate } from './settings-note-write-gate';
import { normalizeWorkflowSettings, validTimeFormat } from './settings-model';
import { InheritedWorkflowSettingTab } from './settings';
import { DEFAULT_SETTINGS } from './types';
import type { InheritedNoteWorkflowSettings } from './types';

export default class InheritedNoteWorkflowPlugin extends Plugin {
	settings: InheritedNoteWorkflowSettings = structuredClone(DEFAULT_SETTINGS);
	readonly folderNoteConvention = new FolderNoteConventionResolver(this.app);
	private scope: Plugin | null = null;
	private sorting: SortingCoordinator | null = null;
	private dates: CreatedFromFilenameSync | null = null;
	private pipeline: NewNotePipeline | null = null;
	private titles: FolderNoteTitleSync | null = null;
	private unique: ReturnType<typeof registerUniqueNoteAction> | null = null;
	private saved: Promise<void> = Promise.resolve();
	private ready = false;
	readonly runtime = new CompanionRuntime(
		this.app,
		'inherited-note-workflow',
		['note-workflow'],
		[
			{ id: 'companion-integration', version: 1 },
			{ id: 'note-workflow', version: 1 },
			{ id: 'settings-note-convention', version: 1 },
		],
		() => this.startServices(),
		() => this.stopServices(),
		() => openOwnSettings(this.app, 'inherited-note-workflow'),
	);
	readonly compatiblePluginApi = this.runtime.api;
	async onload(): Promise<void> {
		Object.assign(
			this.settings,
			normalizeWorkflowSettings(await this.loadData()),
		);
		const tab = new InheritedWorkflowSettingTab(this.app, this);
		this.addSettingTab(tab);
		this.register(() => tab.dispose());
		this.register(this.runtime.subscribe(() => tab.refreshMetadata()));
		this.registerEvent(
			this.app.workspace.on('file-open', () => void tab.refreshContext()),
		);
		this.registerEvent(
			this.app.workspace.on(
				'active-leaf-change',
				() => void tab.refreshContext(),
			),
		);
		this.registerEvent(
			this.app.metadataCache.on(
				'changed',
				() => void tab.refreshContext(),
			),
		);
		this.registerEvent(
			this.app.vault.on('create', () => void tab.refreshContext()),
		);
		this.registerEvent(
			this.app.vault.on('delete', () => void tab.refreshContext()),
		);
		this.registerEvent(
			this.app.vault.on('rename', () => void tab.refreshContext()),
		);
		this.addCommand({
			id: 'create-unique-note',
			name: 'Create unique note',
			callback: () => {
				void this.createUniqueNote().catch(
					(error) => new Notice(String(error)),
				);
			},
		});
		this.addCommand({
			id: 'open-global-settings',
			name: 'Open global workflow settings note',
			callback: () => {
				void this.openSettingsNote(false);
			},
		});
		this.addCommand({
			id: 'open-local-settings',
			name: 'Open local workflow settings note',
			callback: () => {
				void this.openSettingsNote(true);
			},
		});
		this.app.workspace.onLayoutReady(() => {
			this.ready = true;
			void this.runtime.reconcile();
		});
		this.registerInterval(
			window.setInterval(() => {
				if (this.ready) {
					void this.runtime.reconcile();
					tab.refreshMetadata();
				}
			}, 1000),
		);
	}
	private async startServices(): Promise<void> {
		if (!this.ready) throw new Error('Waiting for the workspace.');
		if (this.scope) return;
		await settingsNoteWriteGate().write(async () => {
			await this.folderNoteConvention.refreshAppliedConvention(true);
			const scope = this.addChild(
				new PluginServiceScope(this.app, this.manifest),
			);
			this.scope = scope;
			this.sorting = new SortingCoordinator(scope);
			this.dates = new CreatedFromFilenameSync(
				scope,
				this.settings,
				() => this.saveSettings(),
				this.sorting,
				this.folderNoteConvention,
			);
			this.pipeline = new NewNotePipeline(
				scope,
				this.sorting,
				this.folderNoteConvention,
				(file, manager) => this.dates!.seedNewNote(file, manager),
			);
			this.titles = new FolderNoteTitleSync(
				scope,
				this.folderNoteConvention,
			);
			this.unique = registerUniqueNoteAction(
				scope,
				this.settings,
				this.pipeline,
				this.folderNoteConvention,
				false,
			);
			this.pipeline.start();
			// Initialization obtains its own shared write permit after this setup permit ends.
		});
		await this.dates!.start();
		this.titles!.start();
	}
	private async stopServices(): Promise<void> {
		if (this.scope) this.removeChild(this.scope);
		this.scope = null;
		await this.unique?.dispose();
		await this.pipeline?.dispose();
		await this.dates?.dispose();
		await this.titles?.dispose();
		this.sorting?.dispose();
		this.unique = null;
		this.pipeline = null;
		this.dates = null;
		this.titles = null;
		this.sorting = null;
		await this.saved;
	}
	async createUniqueNote(expectedFolder?: string): Promise<void> {
		if (this.runtime.api.getStatus().state !== 'active' || !this.unique)
			throw new Error(this.runtime.message);
		await this.unique.create(expectedFolder);
	}
	async retryFilenameDates(): Promise<void> {
		if (this.runtime.api.getStatus().state !== 'active' || !this.dates)
			throw new Error(this.runtime.message);
		await this.dates.retryFilenameBatch();
	}
	async openSettingsNote(local: boolean): Promise<void> {
		try {
			await this.folderNoteConvention.refreshAppliedConvention(true);
			const parent = this.app.workspace.getActiveFile()?.parent;
			const path =
				local && parent && !parent.isRoot()
					? this.folderNoteConvention.folderPath(parent)
					: this.folderNoteConvention.rootPath();
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) {
				new Notice(
					`The settings note ${path} is missing. Create it when you want to add shared settings.`,
				);
				return;
			}
			await this.app.workspace.getLeaf(false).openFile(file);
		} catch (error) {
			new Notice(`Could not open workflow settings: ${String(error)}`);
		}
	}
	async saveSettings(): Promise<void> {
		const task = this.saved
			.catch(() => undefined)
			.then(() => this.saveData(structuredClone(this.settings)));
		this.saved = task;
		await task;
	}
	async setFilenameTimeFormat(value: string): Promise<void> {
		if (!validTimeFormat(value))
			throw new Error('Invalid filename time format.');
		const task = this.saved
			.catch(() => undefined)
			.then(async () => {
				await this.saveData({
					...structuredClone(this.settings),
					optionalFilenameTimeFormat: value.trim(),
				});
				this.settings.optionalFilenameTimeFormat = value.trim();
			});
		this.saved = task;
		await task;
	}
	onunload(): void {
		this.ready = false;
		void this.runtime
			.dispose()
			.catch((error) =>
				console.warn('Workflow shutdown needs attention', error),
			);
	}
}
