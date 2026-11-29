import { Plugin } from 'obsidian';

/** A child Component with the owning plugin's command/ribbon namespace. */
export class PluginServiceScope extends Plugin {
	onload(): void {
		// The owner starts the selected services after this lifecycle scope loads.
	}
}
