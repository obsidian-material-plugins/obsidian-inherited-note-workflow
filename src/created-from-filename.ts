import { Notice, Plugin, TFile, normalizePath } from 'obsidian';
import {
	extractDateFromFilename,
	formatDateManagerValue,
	parseDateManagerValue,
	parsedToDate,
	rewriteFilenameDate,
	validateDateFormat,
} from './date-format';
import { cachedFrontmatter, frontmatterRecord } from './frontmatter';
import type { FolderNoteConventionResolver } from './folder-note-convention';
import {
	resolveDateManagerConfiguration,
	splitFrontmatter,
} from './note-rules';
import type { SortingCoordinator } from './sorting';
import type { InheritedNoteWorkflowSettings } from './types';
import type { DateManagerConfiguration } from './note-rules';
import { planCreationTimestamp } from './workflow-policy';
import { settingsNoteWriteGate } from './settings-note-write-gate';
import { unfinishedFilenameDates } from './filename-date-batch';
import type {
	FilenameDateBatch,
	FilenameDateChange,
} from './filename-date-batch';
import { validSettingsNoteName } from './settings-note-convention';
import { isExerciseProjectPath } from './content-scope';

export class CreatedFromFilenameSync {
	private get ownership(): Record<
		string,
		{ key: string; value: string | number }
	> {
		return (this.settings.filenameCreatedOwnership ??= {});
	}
	private suppress = new WeakSet<TFile>();
	private createdValues = new Map<string, unknown>();
	private bodyState = new Map<string, boolean>();
	private migrationRunning = false;
	private formatTail = Promise.resolve();
	private invalidFormatReported = false;
	private rootFormatIsExplicit = false;
	private pending = new Set<Promise<unknown>>();
	private stopped = false;
	private background(operation: () => Promise<void>): void {
		if (this.stopped) return;
		const task = settingsNoteWriteGate().write(async () => {
			if (this.stopped) return;
			await this.convention.refreshAppliedConvention();
			await operation();
		});
		this.pending.add(task);
		void task.then(
			() => this.pending.delete(task),
			(error) => {
				this.pending.delete(task);
				new Notice(`Date workflow paused: ${String(error)}`);
			},
		);
	}
	async dispose(): Promise<void> {
		this.stopped = true;
		await Promise.allSettled(this.pending);
	}

	constructor(
		private readonly plugin: Plugin,
		private readonly settings: InheritedNoteWorkflowSettings,
		private readonly saveSettings: () => Promise<void>,
		private readonly sorting: SortingCoordinator,
		private readonly convention: FolderNoteConventionResolver,
	) {}

	start(): Promise<void> {
		const task = settingsNoteWriteGate().write(async () => {
			if (this.stopped) return;
			await this.convention.refreshAppliedConvention();
			await this.initialize();
		});
		this.pending.add(task);
		void task.then(
			() => this.pending.delete(task),
			() => this.pending.delete(task),
		);
		return task;
	}
	private async initialize(): Promise<void> {
		const format = this.rootFormat();
		await this.onRootChanged();
		if (this.stopped) return;
		await this.scan(format);
		if (this.stopped) return;

		this.plugin.registerEvent(
			this.plugin.app.vault.on('delete', (file) => {
				if (this.stopped) return;
				if (Object.hasOwn(this.ownership, file.path)) {
					delete this.ownership[file.path];
					void this.saveSettings().catch(
						(error) =>
							new Notice(
								'Could not save timestamp provenance: ' +
									String(error),
							),
					);
				}
				this.createdValues.delete(file.path);
				this.bodyState.delete(file.path);
			}),
		);
		this.plugin.registerEvent(
			this.plugin.app.vault.on('rename', (item, oldPath) => {
				if (this.stopped) return;
				if (item instanceof TFile)
					this.moveOwnership(item.path, oldPath);
				if (
					item instanceof TFile &&
					item.extension === 'md' &&
					!this.migrationRunning
				) {
					this.background(() => this.onRename(item, oldPath));
				}
			}),
		);
		this.plugin.registerEvent(
			this.plugin.app.vault.on('modify', (item) => {
				if (this.stopped) return;
				if (item instanceof TFile && item.extension === 'md')
					this.background(() => this.onModify(item));
			}),
		);
		this.plugin.registerEvent(
			this.plugin.app.metadataCache.on('changed', (file) => {
				if (this.stopped) return;
				if (file.extension === 'md')
					this.background(async () => {
						if (this.convention.isRootWorkflowNote(file))
							await this.onRootChanged();
						else this.onMetadataChanged(file);
					});
			}),
		);
	}

	private moveOwnership(path: string, oldPath: string): void {
		const owned = this.ownership[oldPath];
		if (!owned || path === oldPath) return;
		delete this.ownership[oldPath];
		if (!isExerciseProjectPath(path)) this.ownership[path] = owned;
		void this.saveSettings();
	}

	async seedNewNote(
		file: TFile,
		manager: DateManagerConfiguration,
		now = new Date(),
	): Promise<void> {
		if (isExerciseProjectPath(file.path)) return;
		const parsed = extractDateFromFilename(
			file.basename,
			this.rootFormat(),
			this.settings.optionalFilenameTimeFormat,
		);
		const created = formatDateManagerValue(
			parsed ? parsedToDate(parsed, now, manager.timezone) : now,
			manager.outputFormat,
			manager,
		);
		const updated = formatDateManagerValue(
			now,
			manager.outputFormat,
			manager,
		);
		let ownCreated = false;
		this.suppress.add(file);
		try {
			await this.plugin.app.fileManager.processFrontMatter(
				file,
				(value: unknown) => {
					const metadata = frontmatterRecord(value);
					const plan = planCreationTimestamp({
						currentPresent: Object.hasOwn(
							metadata,
							manager.createdKey,
						),
						currentValue: metadata[manager.createdKey],
						requested: created,
						newNote: true,
					});
					if (plan.write) {
						metadata[manager.createdKey] = created;
						ownCreated = true;
					}
					if (!Object.hasOwn(metadata, manager.updatedKey))
						metadata[manager.updatedKey] = updated;
				},
			);
			if (ownCreated)
				this.ownership[file.path] = {
					key: manager.createdKey,
					value: created,
				};
			else delete this.ownership[file.path];
			await this.saveSettings();
		} finally {
			this.suppress.delete(file);
		}
	}

	async refreshConvention(): Promise<void> {
		if (!this.rootFile()) return;
		await this.onRootChanged();
	}

	private rootFile(): TFile | null {
		const root = this.plugin.app.vault.getAbstractFileByPath(
			this.convention.rootPath(),
		);
		return root instanceof TFile ? root : null;
	}

	private rootFormat(): string {
		const root = this.rootFile();
		const fallback = 'DD.MM.YYYY';
		this.rootFormatIsExplicit = false;
		if (!root) return fallback;
		const raw = cachedFrontmatter(this.plugin.app, root)[
			'template-date-format'
		];
		const valid = typeof raw === 'string' ? validateDateFormat(raw) : null;
		if (valid) {
			this.rootFormatIsExplicit = true;
			this.invalidFormatReported = false;
			return valid;
		}
		if (raw !== undefined && !this.invalidFormatReported) {
			this.invalidFormatReported = true;
			new Notice(
				`Invalid template-date-format was left unchanged. Using ${fallback} until it is corrected.`,
			);
		}
		return fallback;
	}

	private onRootChanged(): Promise<void> {
		const task = this.formatTail.then(() => this.applyRootFormat());
		this.formatTail = task.catch(() => undefined);
		return task;
	}
	async retryFilenameBatch(): Promise<void> {
		const task = settingsNoteWriteGate().write(async () => {
			if (this.stopped)
				throw new Error(
					'Workflow writes are paused. Recheck ownership before retrying.',
				);
			await this.convention.refreshAppliedConvention(true);
			await this.onRootChanged();
		});
		this.pending.add(task);
		try {
			await task;
		} finally {
			this.pending.delete(task);
		}
	}
	private async applyRootFormat(): Promise<void> {
		if (this.stopped) return;
		const format = this.rootFormat();
		if (!this.rootFormatIsExplicit) return;
		const batch = this.settings.filenameDateBatch;
		if (unfinishedFilenameDates(batch)) {
			if (batch!.to !== format)
				throw new Error(
					'An unfinished filename batch targets ' +
						batch!.to +
						'. Restore that global date format and retry the unfinished filenames before starting another format change.',
				);
			await this.migrateFilenames(batch!.from, batch!.to);
			return;
		}
		if (this.settings.dateFormatInitialized !== true) {
			this.settings.lastValidDateFormat = format;
			this.settings.dateFormatInitialized = true;
			await this.saveSettings();
			return;
		}
		if (format !== this.settings.lastValidDateFormat)
			await this.migrateFilenames(
				this.settings.lastValidDateFormat,
				format,
			);
	}
	private excludedFromDateBatch(file: TFile): boolean {
		return (
			isExerciseProjectPath(file.path) ||
			file.extension !== 'md' ||
			this.convention.isRootWorkflowNote(file) ||
			this.convention.isFolderNote(file) ||
			file.path.startsWith('templates/')
		);
	}
	private async migrateFilenames(
		oldFormat: string,
		newFormat: string,
	): Promise<void> {
		if (
			!validateDateFormat(oldFormat) ||
			!validateDateFormat(newFormat) ||
			oldFormat === newFormat
		)
			return;
		let batch = this.settings.filenameDateBatch;
		if (!unfinishedFilenameDates(batch)) {
			const changes: FilenameDateChange[] = [];
			for (const file of this.plugin.app.vault.getMarkdownFiles()) {
				if (this.excludedFromDateBatch(file)) continue;
				const rewritten = rewriteFilenameDate(
					file.basename,
					oldFormat,
					newFormat,
				);
				if (!rewritten || rewritten === file.basename) continue;
				if (!validSettingsNoteName(rewritten + '.md'))
					throw new Error(
						'The date format produces an unsafe filename: ' +
							rewritten,
					);
				const parent = file.parent?.isRoot()
					? ''
					: (file.parent?.path ?? '');
				changes.push({
					source: file.path,
					sourceCreatedAt: file.stat.ctime,
					target: normalizePath(
						(parent ? parent + '/' : '') + rewritten + '.md',
					),
					state: 'pending',
				});
			}
			batch = { from: oldFormat, to: newFormat, changes };
			this.settings.filenameDateBatch = batch;
			// Persist the exact plan before the first rename, including formats with overlapping grammars.
			await this.saveSettings();
		}
		await this.runFilenameBatch(batch!);
	}
	private async runFilenameBatch(batch: FilenameDateBatch): Promise<void> {
		this.migrationRunning = true;
		let changed = 0;
		try {
			const candidates = batch.changes.filter(
				(change) => !['renamed', 'skipped'].includes(change.state),
			);
			const targets = new Map<string, number>();
			for (const change of candidates) {
				const file = this.plugin.app.vault.getAbstractFileByPath(
					change.source,
				);
				if (file instanceof TFile && !this.excludedFromDateBatch(file))
					targets.set(
						change.target,
						(targets.get(change.target) ?? 0) + 1,
					);
			}
			// Preflight every destination before changing any file. Never overwrite an occupied path.
			for (const change of candidates) {
				change.state = 'pending';
				delete change.issue;
				const file = this.plugin.app.vault.getAbstractFileByPath(
					change.source,
				);
				if (
					!(file instanceof TFile) ||
					this.excludedFromDateBatch(file) ||
					file.stat.ctime !== change.sourceCreatedAt
				) {
					change.state = 'skipped';
					change.issue =
						'Source moved, removed, replaced or became a settings/template note; no rename confirmed by this attempt.';
				} else if (
					(targets.get(change.target) ?? 0) > 1 ||
					this.plugin.app.vault.getAbstractFileByPath(change.target)
				) {
					change.state = 'blocked';
					change.issue =
						'Destination is occupied or requested by another source. Move the conflicting file before retrying.';
				}
			}
			await this.saveSettings();
			for (const change of candidates) {
				if (this.stopped) break;
				if (change.state !== 'pending') continue;
				const file = this.plugin.app.vault.getAbstractFileByPath(
					change.source,
				);
				if (
					!(file instanceof TFile) ||
					this.excludedFromDateBatch(file) ||
					file.stat.ctime !== change.sourceCreatedAt
				) {
					change.state = 'skipped';
					change.issue =
						'Source changed after preflight; no rename confirmed.';
				} else if (
					this.plugin.app.vault.getAbstractFileByPath(change.target)
				) {
					change.state = 'blocked';
					change.issue =
						'Destination became occupied after preflight. Move the conflicting file and retry.';
				} else {
					try {
						await this.plugin.app.fileManager.renameFile(
							file,
							change.target,
						);
						this.moveOwnership(file.path, change.source);
						change.state = 'renamed';
						changed++;
					} catch (error) {
						change.state = 'failed';
						change.issue =
							error instanceof Error
								? error.message
								: String(error);
					}
				}
				// A failed journal save stops the attempt; reload never re-plans completed paths.
				await this.saveSettings();
			}
			if (!unfinishedFilenameDates(batch)) {
				this.settings.lastValidDateFormat = batch.to;
				this.settings.dateFormatInitialized = true;
				await this.saveSettings();
			}
			const counts = [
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
						batch.changes.filter((change) => change.state === state)
							.length,
				)
				.join(', ');
			new Notice(
				'Filename format ' +
					batch.from +
					' → ' +
					batch.to +
					': ' +
					counts +
					'. Open Workflow settings for paths and retry.',
				10000,
			);
		} finally {
			this.migrationRunning = false;
			if (changed) this.sorting.request('filename date-format batch');
		}
	}

	private async scan(dateFormat: string): Promise<void> {
		let removed = false;
		for (const path of Object.keys(this.ownership)) {
			const file = this.plugin.app.vault.getAbstractFileByPath(path);
			if (
				!(file instanceof TFile) ||
				file.extension !== 'md' ||
				isExerciseProjectPath(path)
			) {
				delete this.ownership[path];
				removed = true;
			}
		}
		if (removed) await this.saveSettings();
		let changed = false;
		for (const file of this.plugin.app.vault.getMarkdownFiles()) {
			if (this.stopped) break;
			if (isExerciseProjectPath(file.path)) continue;
			const content = await this.plugin.app.vault.cachedRead(file);
			this.bodyState.set(
				file.path,
				splitFrontmatter(content).body.trim().length > 0,
			);
			const manager = resolveDateManagerConfiguration(this.plugin.app);
			this.createdValues.set(
				file.path,
				cachedFrontmatter(this.plugin.app, file)[manager.createdKey],
			);
			changed =
				(await this.updateCreatedFromFilename(file, dateFormat)) ||
				changed;
		}
		if (changed)
			this.sorting.request('initial filename-date synchronization');
	}

	private async updateCreatedFromFilename(
		file: TFile,
		dateFormat?: string,
	): Promise<boolean> {
		if (
			isExerciseProjectPath(file.path) ||
			this.convention.isRootWorkflowNote(file) ||
			this.convention.isFolderNote(file) ||
			file.path.startsWith('templates/')
		)
			return false;
		const unfinished = this.settings.filenameDateBatch?.changes.find(
			(change) =>
				change.source === file.path &&
				change.sourceCreatedAt === file.stat.ctime &&
				!['renamed', 'skipped'].includes(change.state),
		);
		const format = unfinished
			? this.settings.filenameDateBatch!.from
			: (dateFormat ?? this.rootFormat());
		const parsed = extractDateFromFilename(
			file.basename,
			format,
			this.settings.optionalFilenameTimeFormat,
		);
		if (!parsed) return false;
		const manager = resolveDateManagerConfiguration(this.plugin.app);
		const metadata = cachedFrontmatter(this.plugin.app, file);
		const currentRaw = metadata[manager.createdKey];
		const currentDate =
			parseDateManagerValue(currentRaw, manager) ??
			new Date(file.stat.ctime);
		const fallback = Number.isNaN(currentDate.valueOf())
			? new Date(file.stat.ctime)
			: currentDate;
		const next = formatDateManagerValue(
			parsedToDate(parsed, fallback, manager.timezone),
			manager.outputFormat,
			manager,
		);
		const owner = this.ownership[file.path];
		const preview = planCreationTimestamp({
			currentPresent: Object.hasOwn(metadata, manager.createdKey),
			currentValue: currentRaw,
			ownedValue:
				owner?.key === manager.createdKey ? owner.value : undefined,
			requested: next,
			newNote: false,
		});
		if (!preview.retainOwnership && owner) {
			delete this.ownership[file.path];
			await this.saveSettings();
		}
		if (!preview.write) return false;
		this.suppress.add(file);
		let wrote = false;
		try {
			await this.plugin.app.fileManager.processFrontMatter(
				file,
				(value: unknown) => {
					const frontmatter = frontmatterRecord(value);
					const plan = planCreationTimestamp({
						currentPresent: Object.hasOwn(
							frontmatter,
							manager.createdKey,
						),
						currentValue: frontmatter[manager.createdKey],
						ownedValue:
							owner?.key === manager.createdKey
								? owner.value
								: undefined,
						requested: next,
						newNote: false,
					});
					if (plan.write) {
						frontmatter[manager.createdKey] = next;
						wrote = true;
					} else if (!plan.retainOwnership)
						delete this.ownership[file.path];
				},
			);
			if (wrote) {
				this.createdValues.set(file.path, next);
				this.ownership[file.path] = {
					key: manager.createdKey,
					value: next,
				};
			}
			await this.saveSettings();
			return wrote;
		} finally {
			this.suppress.delete(file);
		}
	}

	private async onRename(file: TFile, oldPath: string): Promise<void> {
		if (isExerciseProjectPath(file.path)) return;
		const oldName = oldPath.split('/').at(-1)?.replace(/\.md$/i, '') ?? '';
		const format = this.rootFormat();
		const time = this.settings.optionalFilenameTimeFormat;
		const oldParsed = extractDateFromFilename(oldName, format, time);
		const newParsed = extractDateFromFilename(file.basename, format, time);
		if (!newParsed || oldParsed?.text === newParsed.text) return;
		await this.updateCreatedFromFilename(file, format);
		this.sorting.request(`filename date changed: ${file.path}`);
	}

	private onMetadataChanged(file: TFile): void {
		if (this.suppress.has(file) || isExerciseProjectPath(file.path)) return;
		const manager = resolveDateManagerConfiguration(this.plugin.app);
		const current = cachedFrontmatter(this.plugin.app, file)[
			manager.createdKey
		];
		const previous = this.createdValues.get(file.path);
		const owned = this.ownership[file.path];
		if (
			owned &&
			(owned.key !== manager.createdKey || current !== owned.value)
		) {
			delete this.ownership[file.path];
			void this.saveSettings();
		}
		this.createdValues.set(file.path, current);
		if (
			previous !== undefined &&
			JSON.stringify(previous) !== JSON.stringify(current)
		) {
			this.sorting.request(`created changed: ${file.path}`);
		}
	}

	private async onModify(file: TFile): Promise<void> {
		if (this.suppress.has(file) || isExerciseProjectPath(file.path)) return;
		const content = await this.plugin.app.vault.cachedRead(file);
		const hasBody = splitFrontmatter(content).body.trim().length > 0;
		const previous = this.bodyState.get(file.path);
		this.bodyState.set(file.path, hasBody);
		if (previous === false && hasBody)
			this.sorting.request(`first body text: ${file.path}`);
	}
}
