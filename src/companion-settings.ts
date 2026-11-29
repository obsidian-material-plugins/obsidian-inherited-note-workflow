import { normalizePath } from 'obsidian';
import type { App } from 'obsidian';

interface Manager {
	enabledPlugins?: Set<string>;
	plugins?: Record<string, { settings?: unknown }>;
}
function manager(app: App): Manager | undefined {
	return (app as App & { plugins?: Manager }).plugins;
}
function record(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}
export function isCompanionEnabled(app: App, id: string): boolean {
	const plugins = manager(app);
	return plugins?.enabledPlugins
		? plugins.enabledPlugins.has(id)
		: Boolean(plugins?.plugins?.[id]);
}
/** Read-only adapter. Never writes another plugin's private settings. */
export async function readPluginSettings(
	app: App,
	id: string,
): Promise<Record<string, unknown>> {
	if (!/^[a-z0-9][a-z0-9_-]*$/i.test(id)) return {};
	try {
		const loaded = record(manager(app)?.plugins?.[id]?.settings);
		if (loaded) return structuredClone(loaded);
		const path = normalizePath(
			`${app.vault.configDir}/plugins/${id}/data.json`,
		);
		if (!(await app.vault.adapter.exists(path))) return {};
		const raw = await app.vault.adapter.read(path);
		if (raw.length > 1024 * 1024) return {};
		return record(JSON.parse(raw)) ?? {};
	} catch {
		return {};
	}
}

export function openOwnSettings(app: App, id: string): void {
	const settings = (
		app as App & {
			setting?: { open?(): void; openTabById?(id: string): void };
		}
	).setting;
	settings?.open?.();
	settings?.openTabById?.(id);
}
