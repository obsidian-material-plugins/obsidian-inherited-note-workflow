import { enhanceSetting } from '@obsidian-material-plugins/obsidian-ui';
import type { RowHandle } from '@obsidian-material-plugins/obsidian-ui';
import { PluginSettingTab, TFile } from 'obsidian';
import type {
	App,
	Setting,
	SettingDefinition,
	SettingDefinitionItem,
} from 'obsidian';
import type InheritedNoteWorkflowPlugin from './main';
import { isCompanionEnabled, openOwnSettings } from './companion-settings';
import { effectiveFolderRules } from './note-rules';
import type { ResolvedNoteRules } from './note-rules';
import { FilenameTimeDraft } from './filename-time-draft';
import { nextUniqueNotePath } from './unique-note-plan';
import { unfinishedFilenameDates } from './filename-date-batch';

export class InheritedWorkflowSettingTab extends PluginSettingTab {
	private readonly views = new Set<() => void>();
	private readonly cleanups = new Set<() => void>();
	private resolved: ResolvedNoteRules | null = null;
	private contextIssue = '';
	private contextTask: Promise<void> | null = null;
	private contextRevision = 0;
	private readonly timeDraft: FilenameTimeDraft;
	constructor(
		app: App,
		private readonly host: InheritedNoteWorkflowPlugin,
	) {
		super(app, host);
		this.timeDraft = new FilenameTimeDraft(
			host.settings.optionalFilenameTimeFormat,
		);
	}
	/** Status refresh changes owned text/actions only, retaining native control identity and drafts. */
	refreshMetadata(): void {
		for (const refresh of this.views) refresh();
	}
	refreshContext(): Promise<void> {
		this.contextRevision++;
		if (!this.views.size) return Promise.resolve();
		if (this.contextTask) return this.contextTask;
		const run = async () => {
			let revision: number;
			do {
				revision = this.contextRevision;
				try {
					await this.host.folderNoteConvention.refreshAppliedConvention(
						true,
					);
					this.resolved = effectiveFolderRules(
						this.app,
						this.app.workspace.getActiveFile()?.parent ?? null,
						this.host.folderNoteConvention,
					);
					this.contextIssue = '';
				} catch (error) {
					this.resolved = null;
					this.contextIssue =
						error instanceof Error ? error.message : String(error);
				}
				this.refreshMetadata();
			} while (this.views.size && revision !== this.contextRevision);
		};
		this.contextTask = run().finally(() => {
			this.contextTask = null;
		});
		return this.contextTask;
	}
	dispose(): void {
		this.contextRevision++;
		for (const cleanup of [...this.cleanups]) cleanup();
	}
	hide(): void {
		this.dispose();
		super.hide();
	}
	private present(
		setting: Setting,
		setup: (
			row: RowHandle<Setting>,
			value: HTMLElement,
		) => (() => void) | void,
	): () => void {
		const row = enhanceSetting(setting);
		const value = setting.descEl.createDiv({
			cls: 'inherited-workflow-effective',
		});
		row.onDispose(() => value.remove());
		// Domain metadata refresh must not erase an action failure on an unchanged row.
		let lastIssue: string | undefined;
		const presentation = {
			...row,
			setError(message = '') {
				if (lastIssue === message) return;
				lastIssue = message;
				row.setError(message);
			},
		};
		const refresh = setup(presentation, value);
		if (refresh) {
			this.views.add(refresh);
			refresh();
		}
		const cleanup = () => {
			if (refresh) this.views.delete(refresh);
			this.cleanups.delete(cleanup);
			row.dispose();
		};
		this.cleanups.add(cleanup);
		void this.refreshContext();
		return cleanup;
	}
	private async openNote(path: string | null | undefined): Promise<void> {
		if (!path)
			throw new Error(
				'No authored source is selected. Open the global note or a local override note to add a setting.',
			);
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile))
			throw new Error(
				`Missing ${path}. Create this note when you want to add shared settings; opening settings never creates it.`,
			);
		await this.app.workspace.getLeaf(false).openFile(file);
	}
	private effectiveRow(
		name: string,
		key: keyof ResolvedNoteRules['sources'],
		desc: string,
	): SettingDefinition {
		return {
			name,
			desc,
			aliases: [
				key === 'dateFormat'
					? 'template-date-format'
					: key === 'prefixDates'
						? 'add-date-to-new-notes'
						: 'new-note-template',
				'effective value',
				'inherited source',
			],
			render: (setting) =>
				this.present(setting, (row, value) => {
					const source = row.addAction({
						label: 'Open source note',
						run: async () => {
							await this.refreshContext();
							await this.openNote(
								this.resolved?.sources[key].path,
							);
						},
					});
					return () => {
						const rule = this.resolved?.sources[key];
						const label = rule
							? key === 'prefixDates'
								? rule.value
									? 'On'
									: 'Off'
								: String(rule.value || 'None')
							: '';
						value.textContent = rule
							? `${label} · ${rule.state}`
							: 'Unavailable';
						row.setContext({
							source:
								rule?.path ??
								(rule
									? 'Built-in default; no authored value'
									: 'Waiting for settings-note selection'),
						});
						row.setError(this.contextIssue || rule?.issue);
						source.setDisabled(
							!rule?.path ||
								!(
									this.app.vault.getAbstractFileByPath(
										rule.path,
									) instanceof TFile
								),
						);
						source.button.setButtonText(
							rule?.state === 'inherited'
								? 'Open inherited source'
								: 'Open source note',
						);
					};
				}),
		};
	}
	private noteRow(local: boolean): SettingDefinition {
		return {
			name: local ? 'Local override note' : 'Global workflow note',
			desc: local
				? 'Open this folder’s own note to add an override. Missing properties inherit. This is separate from the inherited source above.'
				: 'The global note supplies defaults for the vault. Loading this page adds no note or properties.',
			render: (setting) =>
				this.present(setting, (row, value) => {
					const action = row.addAction({
						label: local
							? 'Open local override note'
							: 'Open global note',
						run: async () => {
							await this.refreshContext();
							await this.openNote(
								local
									? this.resolved?.localNotePath
									: this.resolved?.globalNotePath,
							);
						},
					});
					return () => {
						const path = local
							? this.resolved?.localNotePath
							: this.resolved?.globalNotePath;
						const exists = local
							? this.resolved?.localNoteExists
							: this.resolved?.globalNoteExists;
						value.textContent = path
							? exists
								? path
								: `Missing ${path}. Create it when you want to add shared settings.`
							: 'Note locations unavailable. Open Book Settings to check the filename selection.';
						action.setDisabled(!exists);
					};
				}),
		};
	}
	private helperRow(
		id: string,
		name: string,
		desc: string,
	): SettingDefinition {
		return {
			name,
			desc,
			render: (setting) =>
				this.present(setting, (row, value) => {
					const action = row.addAction({
						label: `${name} settings`,
						run: () => openOwnSettings(this.app, id),
					});
					return () => {
						const enabled = isCompanionEnabled(this.app, id);
						action.setDisabled(!enabled);
						value.textContent = enabled
							? `${name} is enabled.`
							: `${name} is not enabled. Workflow remains useful without it; find optional helpers in Community plugins.`;
					};
				}),
		};
	}
	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				name: 'Inherited Note Workflow',
				desc: 'Create notes with inherited templates, date prefixes and initial timestamps. Part of Material Plugins; Quartz Workspace Sync is optional.',
				searchable: false,
				render: (setting) =>
					this.present(setting, () => {
						setting.setHeading();
					}),
			},
			{
				name: 'Workflow activity',
				desc: 'Inherited Note Workflow owns note creation. Reading effective settings and opening source notes remain available while writes are paused.',
				aliases: ['owner', 'running', 'paused', 'service ownership'],
				render: (setting) =>
					this.present(setting, (row, value) => {
						row.addAction({
							label: 'Recheck ownership',
							run: async () => {
								await this.host.runtime.reconcile();
								this.refreshMetadata();
							},
						});
						row.addAction({
							label: 'Community plugins',
							run: () =>
								openOwnSettings(this.app, 'community-plugins'),
						});
						const coordinator = row.addAction({
							label: 'Quartz Workspace Sync settings',
							run: () =>
								openOwnSettings(
									this.app,
									'root-books-workspace',
								),
						});
						return () => {
							const active =
								this.host.runtime.api.getStatus().state ===
								'active';
							value.textContent = active
								? 'Running · Inherited Note Workflow'
								: `Paused · ${this.host.runtime.message}`;
							row.setContext({
								owner: this.host.runtime.message,
							});
							coordinator.setDisabled(
								!isCompanionEnabled(
									this.app,
									'root-books-workspace',
								),
							);
						};
					}),
			},
			{
				type: 'group',
				heading: 'For this folder',
				items: [
					{
						name: 'Current folder',
						desc: 'Uses the active note’s folder. With no active note, new unique notes go in the vault root.',
						render: (setting) =>
							this.present(setting, (row, value) => () => {
								value.textContent = this.resolved
									? this.resolved.folderPath || 'Vault root'
									: 'Unavailable';
								row.setError(this.contextIssue);
							}),
					},
					this.effectiveRow(
						'Template for new notes',
						'templateLink',
						'Missing local values inherit. An explicit empty string selects no template and stops inheritance.',
					),
					this.effectiveRow(
						'Date prefix for new notes',
						'prefixDates',
						'The nearest local boolean overrides its ancestors and the global value. Invalid values pause prefixing.',
					),
					this.effectiveRow(
						'Global date format',
						'dateFormat',
						'Always global. A valid change to an established format automatically renames existing matching dated filenames; collisions and failures are reported. Authored timestamps stay intact.',
					),
					{
						name: 'Automatic filename changes',
						desc: 'Ordinary Markdown notes with dates matching the established format are renamed automatically, including after an offline format edit. Settings notes and templates are excluded. Occupied destinations are kept. Retry changes only unfinished paths; it never repairs authored timestamps.',
						aliases: [
							'filename batch',
							'retry',
							'collision',
							'date format',
						],
						render: (setting) =>
							this.present(setting, (row, value) => {
								const details =
									setting.descEl.createEl('details');
								details.createEl('summary', {
									text: 'Paths and outcomes',
								});
								const paths = details.createDiv({
									cls: 'inherited-workflow-effective',
								});
								row.onDispose(() => details.remove());
								const retry = row.addAction({
									label: 'Retry unfinished filenames',
									run: () => this.host.retryFilenameDates(),
								});
								return () => {
									const batch =
										this.host.settings.filenameDateBatch;
									value.textContent = batch
										? batch.from +
											' → ' +
											batch.to +
											'\n' +
											[
												'renamed',
												'blocked',
												'failed',
												'skipped',
												'pending',
											]
												.map(
													(state) =>
														state +
														': ' +
														batch.changes.filter(
															(change) =>
																change.state ===
																state,
														).length,
												)
												.join(' · ')
										: 'No filename batch has run. The first valid format establishes a baseline; missing or invalid values do not start a batch.';
									details.hidden = !batch?.changes.length;
									paths.textContent =
										batch?.changes
											.map(
												(change) =>
													change.state +
													': ' +
													change.source +
													' → ' +
													change.target +
													(change.issue
														? ' · ' + change.issue
														: ''),
											)
											.join('\n') ?? '';

									retry.setDisabled(
										this.host.runtime.api.getStatus()
											.state !== 'active' ||
											!unfinishedFilenameDates(batch),
									);
								};
							}),
					},
				],
			},
			{
				type: 'group',
				heading: 'Settings notes',
				items: [
					this.noteRow(false),
					this.noteRow(true),
					{
						name: 'Settings-note filenames',
						desc: 'Book Settings owns the shared filename selection; Workflow reads it.',
						render: (setting) =>
							this.present(setting, (row, value) => {
								const action = row.addAction({
									label: 'Book Settings',
									run: () =>
										openOwnSettings(
											this.app,
											'book-workspace',
										),
								});
								return () => {
									const enabled = isCompanionEnabled(
										this.app,
										'book-workspace',
									);
									action.setDisabled(!enabled);
									value.textContent = enabled
										? 'Open Book Settings to change note locations.'
										: 'Book Settings is optional. Enable it in Community plugins to edit filenames; absent filename records use index.md.';
								};
							}),
					},
				],
			},
			{
				type: 'group',
				heading: 'Unique notes',
				items: [
					{
						name: 'Optional filename time format',
						desc: 'Valid edits save immediately. Use HH-mm-ss, or leave empty for a date-only name. Existing names use collision suffixes such as -2.',
						aliases: [
							'time suffix',
							'date-only',
							'filename preview',
						],
						render: (setting) =>
							this.present(setting, (row, value) => {
								let disposed = false;
								row.onDispose(() => {
									disposed = true;
								});
								setting.addText((text) =>
									text
										.setPlaceholder('HH-mm-ss')
										.setValue(this.timeDraft.value)
										.onChange(async (draft) => {
											const task = this.timeDraft.edit(
												draft,
												(value) =>
													this.host.setFilenameTimeFormat(
														value,
													),
											);
											row.setError(this.timeDraft.issue);
											text.inputEl.setAttribute(
												'aria-invalid',
												String(
													Boolean(
														this.timeDraft.issue,
													),
												),
											);
											await task;
											if (disposed) return;
											row.setError(this.timeDraft.issue);
											text.inputEl.setAttribute(
												'aria-invalid',
												String(
													Boolean(
														this.timeDraft.issue,
													),
												),
											);
											this.refreshMetadata();
										}),
								);
								return () => {
									value.textContent = this.timeDraft.saved
										? `Saved time suffix: ${this.timeDraft.saved}`
										: 'Saved: no time suffix · date-only name';
									row.setError(this.timeDraft.issue);
								};
							}),
					},
					{
						name: 'Create a unique note',
						desc: 'Create one note with this folder’s effective template and initial timestamps. The date-based name uses the saved time suffix, then opens the native filename editor.',
						render: (setting) =>
							this.present(setting, (row, value) => {
								const action = row.addAction({
									label: 'Create note',
									run: () =>
										this.host.createUniqueNote(
											this.resolved?.folderPath,
										),
								});
								return () => {
									let issue = this.contextIssue;
									try {
										value.textContent = this.resolved
											? `Next filename: ${nextUniqueNotePath(this.app, this.resolved.folderPath, this.resolved.dateFormat, this.timeDraft.saved)}`
											: 'Next filename unavailable';
									} catch (error) {
										issue =
											error instanceof Error
												? error.message
												: String(error);
										value.textContent =
											'Next filename unavailable';
									}
									const active =
										this.host.runtime.api.getStatus()
											.state === 'active';
									row.setContext({
										owner: active
											? 'Inherited Note Workflow · running'
											: this.host.runtime.message,
									});
									row.setError(issue);
									action.setDisabled(
										!active ||
											!this.resolved ||
											Boolean(issue),
									);
								};
							}),
					},
				],
			},
			{
				type: 'group',
				heading: 'Optional helpers',
				items: [
					this.helperRow(
						'folder-notes',
						'Folder Notes',
						'Creates folder notes. Workflow initializes an absent title on creation and runs its new-note transaction.',
					),
					this.helperRow(
						'obsidian-front-matter-title-plugin',
						'Front Matter Title',
						'Displays frontmatter titles. Authored titles stay separate from actual filenames.',
					),
					this.helperRow(
						'frontmatter-date-manager',
						'Frontmatter Date Manager',
						'Owns ongoing timestamps. Workflow seeds missing initial timestamps using its configured keys, timezone and format.',
					),
					this.helperRow(
						'custom-sort',
						'Custom Sort',
						'Performs ordering. Workflow requests a refresh after qualifying changes.',
					),
				],
			},
		];
	}
}
