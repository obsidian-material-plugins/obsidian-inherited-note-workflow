import { Notice, Plugin, TFile, normalizePath } from 'obsidian';
import { cachedFrontmatter, frontmatterRecord } from './frontmatter';
import type { FolderNoteConventionResolver } from './folder-note-convention';
import {
	applyMarkdownTemplate,
	canonicalTemplateLink,
	effectiveNoteRules,
	ensureDateFields,
	prefixedBasename,
	resolveDateManagerConfiguration,
} from './note-rules';
import type { SortingCoordinator } from './sorting';
import type { DateManagerConfiguration } from './note-rules';
import { settingsNoteWriteGate } from './settings-note-write-gate';
import type { NoteWriteToken } from './settings-note-write-gate';
import {
	focusNativeFilename,
	prefixOpenFilenamePrompt,
} from './native-filename-focus';
import { isExerciseProjectPath } from './content-scope';

interface ProcessOptions {
	skipPrefix?: boolean;
	openRenameEditor?: boolean;
	writeToken?: NoteWriteToken;
}

function uniquePath(plugin: Plugin, file: TFile, basename: string): string {
	const folder = file.parent?.isRoot() ? '' : (file.parent?.path ?? '');
	for (let suffix = 0; suffix < 10_000; suffix += 1) {
		const candidateName =
			suffix === 0 ? basename : `${basename}-${suffix + 1}`;
		const path = normalizePath(
			`${folder ? `${folder}/` : ''}${candidateName}.${file.extension}`,
		);
		const existing = plugin.app.vault.getAbstractFileByPath(path);
		if (!existing || existing === file) return path;
	}
	throw new Error('Could not find an unused filename');
}

export class NewNotePipeline {
	private jobs = new WeakMap<TFile, Promise<TFile>>();
	private pending = new Set<Promise<unknown>>();
	private stopped = false;
	private manualCreations = new Set<string>();
	async withManualCreation<T>(
		path: string,
		operation: () => Promise<T>,
	): Promise<T> {
		this.manualCreations.add(path);
		try {
			return await operation();
		} finally {
			this.manualCreations.delete(path);
		}
	}

	constructor(
		private readonly plugin: Plugin,
		private readonly sorting: SortingCoordinator,
		private readonly convention: FolderNoteConventionResolver,
		private readonly initializeDates: (
			file: TFile,
			manager: DateManagerConfiguration,
		) => Promise<void> = (file, manager) =>
			ensureDateFields(plugin.app, file, manager),
	) {}

	start(): void {
		this.plugin.registerEvent(
			this.plugin.app.vault.on('create', (item) => {
				if (
					item instanceof TFile &&
					item.extension === 'md' &&
					// Obsidian also reports populated files moved in by the filesystem.
					item.stat.size === 0 &&
					!this.manualCreations.has(item.path)
				) {
					window.setTimeout(() => {
						if (!this.stopped)
							void this.process(item).catch(
								(error) =>
									new Notice(
										`Could not initialize note: ${String(error)}`,
									),
							);
					}, 100);
				}
			}),
		);
		this.plugin.registerEvent(
			this.plugin.app.metadataCache.on('changed', (file) => {
				if (this.stopped) return;
				if (
					this.convention.isRootWorkflowNote(file) ||
					this.convention.isFolderNote(file)
				)
					this.background(() => this.normalizeTemplateLink(file));
			}),
		);
	}

	process(file: TFile, options: ProcessOptions = {}): Promise<TFile> {
		if (this.stopped || isExerciseProjectPath(file.path))
			return Promise.resolve(file);
		const existing = this.jobs.get(file);
		if (existing) return existing;
		const job = settingsNoteWriteGate()
			.write(async () => {
				if (this.stopped) return file;
				await this.convention.refreshAppliedConvention(true);
				return this.run(file, options);
			}, options.writeToken)
			.finally(() => this.jobs.delete(file));
		this.jobs.set(file, job);
		this.pending.add(job);
		void job.then(
			() => this.pending.delete(job),
			() => this.pending.delete(job),
		);
		return job;
	}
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
				new Notice(
					`Could not update workflow setting: ${String(error)}`,
				);
			},
		);
	}
	async dispose(): Promise<void> {
		this.stopped = true;
		await Promise.allSettled(this.pending);
	}

	private async run(file: TFile, options: ProcessOptions): Promise<TFile> {
		if (
			file.extension !== 'md' ||
			isExerciseProjectPath(file.path) ||
			this.convention.isRootWorkflowNote(file) ||
			file.path.startsWith('templates/')
		) {
			return file;
		}

		const rules = effectiveNoteRules(
			this.plugin.app,
			file,
			this.convention,
		);
		if (rules.prefixIssue)
			new Notice(`Date prefix paused: ${rules.prefixIssue}`, 10000);
		let current = file;
		const settingsNote = this.convention.isFolderNote(file);
		if (!options.skipPrefix && !settingsNote) {
			const basename = prefixedBasename(current, rules);
			if (basename) {
				const prefixLength = basename.length - current.basename.length;
				const target = uniquePath(this.plugin, current, basename);
				const targetBasename = target.slice(
					target.lastIndexOf('/') + 1,
					-(current.extension.length + 1),
				);
				const naming = options.openRenameEditor !== false;
				const promptUpdated =
					naming &&
					prefixOpenFilenamePrompt(
						this.plugin.app,
						current,
						targetBasename,
						prefixLength,
						rules.dateFormat,
					);
				await this.plugin.app.fileManager.renameFile(current, target);
				if (naming && !promptUpdated) {
					focusNativeFilename(
						this.plugin,
						current,
						prefixLength,
						() => !this.stopped,
					);
				}
			}
		}

		const dateManager = resolveDateManagerConfiguration(this.plugin.app);
		await this.initializeDates(current, dateManager);
		if (rules.templateLink && !settingsNote) {
			await applyMarkdownTemplate(
				this.plugin.app,
				current,
				rules.templateLink,
				dateManager,
			);
		}
		this.sorting.request(`new note: ${current.path}`);
		return current;
	}

	private async normalizeTemplateLink(file: TFile): Promise<void> {
		if (isExerciseProjectPath(file.path)) return;
		const value = cachedFrontmatter(this.plugin.app, file)[
			'new-note-template'
		];
		if (typeof value !== 'string' || !value.trim()) return;
		const canonical = canonicalTemplateLink(value);
		if (!canonical || canonical === value) return;
		await this.plugin.app.fileManager.processFrontMatter(
			file,
			(current: unknown) => {
				const metadata = frontmatterRecord(current);
				if (metadata['new-note-template'] === value)
					metadata['new-note-template'] = canonical;
			},
		);
	}
}
