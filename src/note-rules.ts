import { App, TFile, TFolder, normalizePath } from 'obsidian';
import {
	extractDateFromFilename,
	formatDateManagerValue,
	formatMomentDate,
	validateDateFormat,
} from './date-format';
import { cachedFrontmatter, frontmatterRecord } from './frontmatter';
import { inheritedPrefixChoice, inheritedSetting } from './workflow-policy';
import type { FolderNoteConventionResolver } from './folder-note-convention';

export interface EffectiveNoteRules {
	dateFormat: string;
	prefixDates: boolean;
	templateLink: string;
	prefixIssue?: string;
}

export interface EffectiveRule<T> {
	value: T;
	state:
		| 'global'
		| 'local'
		| 'inherited'
		| 'default'
		| 'invalid'
		| 'unavailable';
	path: string | null;
	issue?: string;
}
export interface ResolvedNoteRules extends EffectiveNoteRules {
	folderPath: string;
	globalNotePath: string;
	localNotePath: string;
	globalNoteExists: boolean;
	localNoteExists: boolean;
	sources: {
		dateFormat: EffectiveRule<string>;
		prefixDates: EffectiveRule<boolean>;
		templateLink: EffectiveRule<string>;
	};
}

export interface DateManagerConfiguration {
	createdKey: string;
	updatedKey: string;
	outputFormat: string;
	timezone?: string;
	numberProperties?: boolean;
}

function frontmatter(app: App, file: TFile): Record<string, unknown> {
	return cachedFrontmatter(app, file);
}

function ancestorFolders(folder: TFolder | null): TFolder[] {
	const folders: TFolder[] = [];
	let current = folder;
	while (current && !current.isRoot()) {
		folders.push(current);
		current = current.parent;
	}
	return folders;
}

export function effectiveNoteRules(
	app: App,
	file: TFile,
	convention: FolderNoteConventionResolver,
): ResolvedNoteRules {
	return effectiveFolderRules(app, file.parent, convention);
}

/** The settings home and actual note creation share this resolver. It never writes. */
export function effectiveFolderRules(
	app: App,
	folder: TFolder | null,
	convention: FolderNoteConventionResolver,
): ResolvedNoteRules {
	if (convention.issue) throw new Error(convention.issue);
	const globalNotePath = convention.rootPath();
	const localNotePath =
		folder && !folder.isRoot()
			? convention.folderPath(folder)
			: globalNotePath;
	const root = app.vault.getAbstractFileByPath(globalNotePath);
	const rootFrontmatter = root instanceof TFile ? frontmatter(app, root) : {};
	const localSettings: { path: string; metadata: Record<string, unknown> }[] =
		[];
	for (const ancestor of ancestorFolders(folder)) {
		const index = app.vault.getAbstractFileByPath(
			normalizePath(convention.folderPath(ancestor)),
		);
		if (!(index instanceof TFile)) continue;
		const metadata = frontmatter(app, index);
		localSettings.push({ path: index.path, metadata });
	}

	const rootFormat = rootFrontmatter['template-date-format'];
	const dateFormat =
		(typeof rootFormat === 'string' && validateDateFormat(rootFormat)) ||
		'DD.MM.YYYY';
	const prefix = inheritedPrefixChoice(rootFrontmatter, localSettings);
	const selectedPrefix = inheritedSetting(
		'add-date-to-new-notes',
		rootFrontmatter,
		localSettings,
	);
	const selectedTemplate = inheritedSetting(
		'new-note-template',
		rootFrontmatter,
		localSettings,
	);
	function source<T>(
		selected: ReturnType<typeof inheritedSetting>,
		value: T,
		issue?: string,
	): EffectiveRule<T> {
		const path =
			selected.scope === 'default'
				? null
				: (selected.path ?? globalNotePath);
		return {
			value,
			state: issue
				? 'invalid'
				: selected.scope === 'local' && path !== localNotePath
					? 'inherited'
					: selected.scope,
			path,
			...(issue ? { issue } : {}),
		};
	}
	const rawTemplate = selectedTemplate.metadata['new-note-template'];
	const templateIssue =
		selectedTemplate.scope !== 'default' &&
		(typeof rawTemplate !== 'string' ||
			!/^(?:|\[\[[^\]\r\n]+\]\])$/.test(rawTemplate))
			? 'Use an empty string or a template link such as [[templates/note]].'
			: undefined;
	const templateLink =
		!templateIssue && typeof rawTemplate === 'string' ? rawTemplate : '';
	const formatIssue =
		Object.hasOwn(rootFrontmatter, 'template-date-format') &&
		!(typeof rootFormat === 'string' && validateDateFormat(rootFormat))
			? 'Invalid global date format; using DD.MM.YYYY for reading. Automatic filename changes are paused. Use a format such as YYYY-MM-DD.'
			: undefined;
	const sources = {
		dateFormat: source(
			{
				metadata: rootFrontmatter,
				scope: Object.hasOwn(rootFrontmatter, 'template-date-format')
					? 'global'
					: 'default',
			},
			dateFormat,
			formatIssue,
		),
		prefixDates: source(selectedPrefix, prefix.enabled, prefix.issue),
		templateLink: source(selectedTemplate, templateLink, templateIssue),
	};
	if (templateLink) {
		const target = app.metadataCache.getFirstLinkpathDest(
			templatePathFromLink(templateLink),
			selectedTemplate.path ?? globalNotePath,
		);
		if (!(target instanceof TFile) || target.extension !== 'md') {
			sources.templateLink.state = 'unavailable';
			sources.templateLink.issue = `Template ${templateLink} is missing or is not a Markdown note. Fix the link in its source note.`;
		}
	}
	// A missing cache is not evidence that an authored setting is absent.
	for (const path of [
		globalNotePath,
		...localSettings.map((note) => note.path),
	]) {
		const note = app.vault.getAbstractFileByPath(path);
		if (note instanceof TFile && !app.metadataCache.getFileCache(note))
			throw new Error(
				`Settings unavailable while metadata loads: ${path}`,
			);
	}
	return {
		dateFormat,
		prefixDates: prefix.enabled,
		...(prefix.issue ? { prefixIssue: prefix.issue } : {}),
		templateLink,
		folderPath: folder?.isRoot() ? '' : (folder?.path ?? ''),
		globalNotePath,
		localNotePath,
		globalNoteExists: root instanceof TFile,
		localNoteExists:
			app.vault.getAbstractFileByPath(localNotePath) instanceof TFile,
		sources,
	};
}

export function canonicalTemplateLink(value: string): string {
	const trimmed = value.trim().replace(/^['"]|['"]$/g, '');
	const match = /^\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]$/.exec(
		trimmed,
	);
	const path = (match?.[1] ?? trimmed).trim();
	return path ? `[[${path}]]` : '';
}

export function templatePathFromLink(value: string): string {
	const canonical = canonicalTemplateLink(value);
	return canonical.slice(2, -2);
}

export function splitFrontmatter(content: string): {
	head: string;
	body: string;
} {
	if (!content.startsWith('---')) return { head: '', body: content };
	const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(content);
	return match
		? { head: match[0], body: content.slice(match[0].length) }
		: { head: '', body: content };
}

export function resolveDateManagerConfiguration(
	app: App,
): DateManagerConfiguration {
	const manager = (
		app as App & {
			plugins?: {
				plugins?: Record<
					string,
					{ settings?: Record<string, unknown> }
				>;
			};
		}
	).plugins?.plugins?.['frontmatter-date-manager']?.settings;
	return {
		timezone: typeof manager?.timezone === 'string' ? manager.timezone : '',
		numberProperties: manager?.enableNumberProperties === true,
		createdKey:
			typeof manager?.headerCreated === 'string'
				? manager.headerCreated
				: 'created',
		updatedKey:
			typeof manager?.headerUpdated === 'string'
				? manager.headerUpdated
				: 'updated',
		outputFormat:
			typeof manager?.dateFormat === 'string'
				? manager.dateFormat
				: "yyyy-MM-dd'T'HH:mm:ss",
	};
}

export async function ensureDateFields(
	app: App,
	file: TFile,
	configuration: DateManagerConfiguration,
	now = new Date(),
): Promise<void> {
	const value = formatDateManagerValue(
		now,
		configuration.outputFormat,
		configuration,
	);
	await app.fileManager.processFrontMatter(file, (frontmatter: unknown) => {
		const metadata = frontmatterRecord(frontmatter);
		if (!(configuration.createdKey in metadata))
			metadata[configuration.createdKey] = value;
		if (!(configuration.updatedKey in metadata))
			metadata[configuration.updatedKey] = value;
	});
}

export async function applyMarkdownTemplate(
	app: App,
	file: TFile,
	templateLink: string,
	configuration: DateManagerConfiguration,
): Promise<boolean> {
	const target = templatePathFromLink(templateLink);
	if (!target) return false;
	const template = app.metadataCache.getFirstLinkpathDest(target, file.path);
	if (
		!(template instanceof TFile) ||
		template.extension !== 'md' ||
		template.path === file.path
	)
		return false;

	const templateContent = await app.vault.cachedRead(template);
	const templateBody = splitFrontmatter(templateContent).body.trim();
	const templateMetadata = frontmatter(app, template);
	const excluded = new Set([
		'created',
		'updated',
		configuration.createdKey.toLowerCase(),
		configuration.updatedKey.toLowerCase(),
	]);
	await app.fileManager.processFrontMatter(file, (frontmatter: unknown) => {
		const metadata = frontmatterRecord(frontmatter);
		for (const [key, value] of Object.entries(templateMetadata)) {
			if (excluded.has(key.toLowerCase()) || key in metadata) continue;
			metadata[key] = structuredClone(value);
		}
	});

	if (!templateBody) return true;
	await app.vault.process(file, (current) => {
		const targetParts = splitFrontmatter(current);
		const body = targetParts.body.trim();
		if (body === templateBody || body.startsWith(`${templateBody}\n`))
			return current;
		const merged = body
			? `${templateBody}\n\n${body}\n`
			: `${templateBody}\n`;
		return targetParts.head + merged;
	});
	return true;
}

export function prefixedBasename(
	file: TFile,
	rules: EffectiveNoteRules,
	now = new Date(),
): string | null {
	if (
		!rules.prefixDates ||
		extractDateFromFilename(file.basename, rules.dateFormat)
	)
		return null;
	return `${formatMomentDate(now, rules.dateFormat)}_${file.basename}`;
}
