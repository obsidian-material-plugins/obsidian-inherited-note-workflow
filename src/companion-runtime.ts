import type { App } from 'obsidian';
import { readCoordinatorFence } from './companion-integration';
import type {
	CompanionApi,
	CompanionService,
	CompanionStatus,
} from './companion-integration';
import { isCompanionEnabled } from './companion-settings';

/** One implementation's adapter; consumers ship their own independent copy. */
export class CompanionRuntime {
	readonly api: CompanionApi;
	private currentMessage = 'Waiting for the workspace.';
	private readonly listeners = new Set<() => void>();
	get message(): string {
		return this.currentMessage;
	}
	set message(value: string) {
		if (this.currentMessage === value) return;
		this.currentMessage = value;
		for (const listener of this.listeners) {
			try {
				listener();
			} catch (error) {
				console.warn('Companion status view is unavailable', error);
			}
		}
	}
	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}
	private state: CompanionStatus['state'] = 'suspended';
	private tail: Promise<unknown> = Promise.resolve();
	private reconciling: Promise<void> | undefined;
	private closed = false;
	constructor(
		private readonly app: App,
		pluginId: string,
		services: readonly CompanionService[],
		contracts: readonly { id: string; version: number }[],
		private readonly start: () => Promise<void>,
		private readonly stop: () => Promise<void>,
		openSettings: () => void,
		private readonly coordinator = readCoordinatorFence,
	) {
		this.api = {
			apiVersion: 1,
			pluginId,
			services,
			contracts,
			getStatus: () => ({
				apiVersion: 1,
				pluginId,
				services,
				state: this.state,
			}),
			startServices: () => this.startDirect(),
			stopServices: () => this.stopDirect(),
			openSettings,
		};
	}
	private serialize(operation: () => Promise<void>): Promise<void> {
		const task = this.tail.catch(() => undefined).then(operation);
		this.tail = task;
		return task;
	}
	private startDirect(): Promise<void> {
		return this.serialize(async () => {
			if (this.closed) throw new Error('The companion is stopping.');
			if (this.state === 'active') return;
			this.state = 'conflict';
			try {
				await this.start();
				this.state = 'active';
			} catch (error) {
				try {
					await this.stop();
					this.state = 'suspended';
				} catch {
					this.state = 'conflict';
				}
				throw error;
			}
		});
	}
	private stopDirect(): Promise<void> {
		return this.serialize(async () => {
			if (this.state === 'suspended') return;
			this.state = 'conflict';
			await this.stop();
			this.state = 'suspended';
		});
	}
	reconcile(): Promise<void> {
		if (!this.reconciling)
			this.reconciling = this.reconcileOnce().finally(() => {
				this.reconciling = undefined;
			});
		return this.reconciling;
	}
	private async reconcileOnce(): Promise<void> {
		if (this.closed) return;
		try {
			await this.coordinator()?.draining;
			if (this.closed) return;
			const coordinator = this.coordinator();
			if (coordinator) {
				const result = await coordinator.api.adopt(
					this.api,
					this.api.pluginId,
					this.api.services,
				);
				this.message = result.message;
			} else if (isCompanionEnabled(this.app, 'root-books-workspace')) {
				await this.stopDirect();
				this.message =
					'Update or disable Quartz Workspace Sync before enabling this workflow. Its ownership API is unavailable.';
			} else {
				await this.startDirect();
				this.message =
					'Active independently. Quartz Workspace Sync is optional.';
			}
		} catch (error) {
			try {
				await this.stopDirect();
			} catch {
				this.state = 'conflict';
			}
			this.message = `Service ownership needs attention: ${error instanceof Error ? error.message : String(error)}`;
		}
	}
	async dispose(): Promise<void> {
		this.closed = true;
		await this.stopDirect();
		const coordinator = this.coordinator();
		if (coordinator && !coordinator.draining)
			await coordinator.api.release(this.api);
	}
}
