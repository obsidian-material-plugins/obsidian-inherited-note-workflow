export class TFile {
	path: string;
	extension = 'md';
	basename: string;
	stat = { ctime: 0, mtime: 0, size: 0 };
	parent = { isRoot: () => true, path: '', name: '' };
	constructor(path = '') {
		this.path = path;
		this.basename = path.replace(/\.md$/, '');
	}
}
export class TFolder {
	isRoot(): boolean {
		return true;
	}
}
export class App {}
export class Plugin {
	app: unknown;
	constructor(app: unknown) {
		this.app = app;
	}
	loadData(): Promise<null> {
		return Promise.resolve(null);
	}
	saveData(): Promise<void> {
		return Promise.resolve();
	}
	registerEvent(): void {
		/* Host registration is recorded by the fixture emitters. */
	}
	addSettingTab(): void {
		/* DOM rendering is covered by desktop verification. */
	}
	addCommand(): void {
		/* Command UI is covered in the native host. */
	}
}
export class Modal {}
export class FuzzySuggestModal {}
export class Setting {}
export class ButtonComponent {}
export class SearchComponent {}
export class DropdownComponent {}
export class PluginSettingTab {}
export class WorkspaceLeaf {}
export class MarkdownView {}
export const editorInfoField = undefined;
export class Notice {
	constructor(_message: string) {
		/* Capture-free notices for runtime fixtures. */
	}
}
export const normalizePath = (path: string): string => path.replace(/\\/g, '/');
export const getIconIds = (): string[] => [];
export function setIcon(): void {
	/* No DOM side effects in filesystem tests. */
}
