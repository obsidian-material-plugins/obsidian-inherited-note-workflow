import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import type { Plugin } from 'obsidian';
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
const { TFile } = await import('obsidian');
const { focusNativeFilename } = await import('../src/native-filename-focus');
test('filename focus cannot select a display-title alias, another note, or an unrelated input', () => {
	const original = Object.getOwnPropertyDescriptor(global, 'window');
	const scheduled: (() => void)[] = [];
	Object.defineProperty(global, 'window', {
		configurable: true,
		value: {
			setTimeout: (callback: () => void) => {
				scheduled.push(callback);
				return scheduled.length;
			},
		},
	});
	try {
		const file = new TFile();
		file.basename = '28.10.2026_note';
		let focused = 0;
		let renamePromptOpen = false;
		let headerVisible = false;
		const hostRequests: unknown[] = [];
		const ranges: number[] = [];
		const title = {
			isContentEditable: true,
			textContent: 'Authored display title',
			getClientRects: () => [{}],
			firstChild: { nodeType: 3, textContent: '28.10.2026_note' },
			focus: () => {
				focused++;
			},
			ownerDocument: {
				querySelector: () => (renamePromptOpen ? {} : null),
				defaultView: {
					getSelection: () => ({
						removeAllRanges: () => undefined,
						addRange: () => undefined,
					}),
				},
				createRange: () => ({
					setStart: (_text: unknown, index: number) =>
						ranges.push(index),
					setEnd: (_text: unknown, index: number) =>
						ranges.push(index),
				}),
			},
		};
		const view = {
			file,
			contentEl: {
				querySelector: () => title,
				ownerDocument: title.ownerDocument,
			},
			containerEl: {
				querySelector: () => ({
					textContent: 'Authored display title',
					getClientRects: () => (headerVisible ? [{}] : []),
				}),
			},
			setEphemeralState: (state: unknown) => hostRequests.push(state),
		};
		const plugin = {
			app: { workspace: { getActiveViewOfType: () => view } },
		} as unknown as Plugin;
		focusNativeFilename(plugin, file, 11, () => true);
		scheduled.pop()!();
		assert.equal(focused, 0);
		headerVisible = true;
		focusNativeFilename(plugin, file, 0, () => true, true);
		scheduled.pop()!();
		assert.deepEqual(hostRequests, []);
		headerVisible = false;
		focusNativeFilename(plugin, file, 0, () => true, true);
		scheduled.pop()!();
		assert.deepEqual(hostRequests, [{ rename: 'all' }]);
		renamePromptOpen = true;
		focusNativeFilename(plugin, file, 0, () => true, true);
		scheduled.pop()!();
		assert.equal(hostRequests.length, 1);
		renamePromptOpen = false;
		title.textContent = file.basename;
		view.file = new TFile();
		view.file.basename = 'Another note';
		focusNativeFilename(plugin, file, 11, () => true);
		scheduled.pop()!();
		assert.equal(focused, 0);
		view.file = file;
		focusNativeFilename(plugin, file, 11, () => false);
		scheduled.pop()!();
		assert.equal(focused, 0);
		focusNativeFilename(plugin, file, 11, () => true);
		scheduled.pop()!();
		assert.equal(focused, 1);
		assert.deepEqual(ranges, [11, file.basename.length]);
	} finally {
		if (original) Object.defineProperty(global, 'window', original);
		else Reflect.deleteProperty(global, 'window');
	}
});
