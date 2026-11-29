import { MarkdownView } from 'obsidian';
import type { App, Plugin, TFile } from 'obsidian';
import { extractDateFromFilename } from './date-format';

/**
 * Obsidian can open its filename dialog before the creation pipeline renames
 * the placeholder. Update that already-open draft so Save keeps the prefix.
 */
export function prefixOpenFilenamePrompt(
	app: App,
	file: TFile,
	prefixedName: string,
	prefixLength: number,
	dateFormat: string,
): boolean {
	const view = app.workspace.getActiveViewOfType(MarkdownView);
	if (view?.file !== file) return false;
	const document = view.contentEl.ownerDocument;
	const input = document.querySelector<HTMLTextAreaElement>(
		'.modal.mod-file-rename textarea.rename-textarea',
	);
	if (
		!input ||
		input !== document.activeElement ||
		input.defaultValue !== file.basename
	)
		return false;

	const draft = input.value;
	if (draft === file.basename) {
		input.value = prefixedName;
		input.setSelectionRange(prefixLength, prefixedName.length);
	} else if (
		draft.trim() &&
		!extractDateFromFilename(draft.trim(), dateFormat)
	) {
		input.setRangeText(
			prefixedName.slice(0, prefixLength),
			0,
			0,
			'preserve',
		);
	} else {
		return true;
	}
	input.dispatchEvent(new Event('input', { bubbles: true }));
	return true;
}

/** Prefer a real filename field. Leave frontmatter display titles alone. */
export function focusNativeFilename(
	plugin: Plugin,
	file: TFile,
	prefixLength: number,
	isActive: () => boolean,
	openHostEditor = false,
): void {
	window.setTimeout(() => {
		if (!isActive()) return;
		const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
		if (view?.file !== file) return;
		const document = view.contentEl.ownerDocument;
		if (document.querySelector('.modal.mod-file-rename')) return;
		const title =
			view.contentEl.querySelector<HTMLElement>('.inline-title');
		if (
			!title?.isContentEditable ||
			!title.getClientRects().length ||
			title.textContent !== file.basename
		) {
			if (!openHostEditor) return;
			const header = view.containerEl.querySelector('.view-header-title');
			if (
				header &&
				(!header.getClientRects().length ||
					header.textContent === file.basename)
			)
				view.setEphemeralState({ rename: 'all' });
			return;
		}
		const text = title.firstChild;
		if (!text || text.nodeType !== 3) return;
		const selection = document.defaultView?.getSelection();
		if (!selection) return;
		title.focus();
		const range = document.createRange();
		range.setStart(
			text,
			Math.min(prefixLength, text.textContent?.length ?? 0),
		);
		range.setEnd(text, text.textContent?.length ?? 0);
		selection.removeAllRanges();
		selection.addRange(range);
	}, 50);
}
