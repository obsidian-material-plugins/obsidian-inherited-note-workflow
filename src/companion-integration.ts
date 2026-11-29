export type CompanionService =
	'book-appearance' | 'book-naming' | 'note-workflow';
export const COMPANION_SERVICES: readonly CompanionService[] = [
	'book-appearance',
	'book-naming',
	'note-workflow',
];
export interface CompanionStatus {
	apiVersion: 1;
	pluginId: string;
	state: 'active' | 'suspended' | 'conflict';
	services: readonly CompanionService[];
}
export interface CompanionApi {
	apiVersion: 1;
	pluginId: string;
	contracts: readonly { id: string; version: number }[];
	services: readonly CompanionService[];
	getStatus(): CompanionStatus;
	startServices(): Promise<void>;
	stopServices(): Promise<void>;
	openSettings(): void;
	capabilities?: { bookHealth?: 1 };
	readBookHealth?(): {
		id: string;
		label: string;
		detail: string;
		status: 'ok' | 'warning' | 'error';
	}[];
}
export interface HandoffResult {
	state: 'companion' | 'missing' | 'disabled' | 'incompatible' | 'conflict';
	message: string;
}
export interface CoordinatorApi {
	apiVersion: 1;
	adopt(
		api: unknown,
		pluginId: string,
		services: readonly CompanionService[],
	): Promise<HandoffResult>;
	release(api: CompanionApi): Promise<boolean>;
}

const COORDINATOR_SLOT = Symbol.for(
	'obsidian-material-plugins:companion-integration:v1',
);
export interface CoordinatorFence {
	apiVersion: 1;
	api: CoordinatorApi;
	draining?: Promise<void>;
}
export function readCoordinatorFence(): CoordinatorFence | undefined {
	try {
		if (typeof window === 'undefined') return undefined;
		const slot = (window as unknown as Record<symbol, unknown>)[
			COORDINATOR_SLOT
		];
		const api = data(slot, 'api');
		if (
			data(slot, 'apiVersion') !== 1 ||
			data(api, 'apiVersion') !== 1 ||
			typeof data(api, 'adopt') !== 'function' ||
			typeof data(api, 'release') !== 'function'
		)
			return undefined;
		return slot as CoordinatorFence;
	} catch {
		return undefined;
	}
}
export function publishCoordinator(
	api: CoordinatorApi,
): (draining: Promise<void>) => void {
	if (typeof window === 'undefined') return () => undefined;
	const globals = window as unknown as Record<symbol, unknown>;
	const slot: CoordinatorFence = { apiVersion: 1, api };
	globals[COORDINATOR_SLOT] = slot;
	return (draining) => {
		slot.draining = draining;
		const clear = (): void => {
			if (globals[COORDINATOR_SLOT] === slot)
				delete globals[COORDINATOR_SLOT];
		};
		void draining.then(clear, () => {
			/* Retain a failed drain fence; a second writer must not start. */
		});
	};
}

function data(value: unknown, key: string): unknown {
	if (!value || typeof value !== 'object') return undefined;
	const descriptor = Object.getOwnPropertyDescriptor(value, key);
	return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}
export function compatibleCompanion(
	value: unknown,
	pluginId: string,
	services: readonly CompanionService[],
): value is CompanionApi {
	try {
		if (
			data(value, 'apiVersion') !== 1 ||
			data(value, 'pluginId') !== pluginId
		)
			return false;
		const offered = data(value, 'services');
		const contracts = data(value, 'contracts');
		if (
			!Array.isArray(offered) ||
			!Array.isArray(contracts) ||
			offered.length !== services.length ||
			new Set(offered).size !== offered.length ||
			!offered.length ||
			!offered.every((service) =>
				COMPANION_SERVICES.includes(service as CompanionService),
			) ||
			!services.every((service) => offered.includes(service))
		)
			return false;
		if (
			!contracts.every(
				(contract) =>
					typeof data(contract, 'id') === 'string' &&
					/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(
						data(contract, 'id') as string,
					) &&
					Number.isInteger(data(contract, 'version')) &&
					Number(data(contract, 'version')) > 0,
			)
		)
			return false;
		if (
			!contracts.some(
				(contract) =>
					data(contract, 'id') === 'companion-integration' &&
					data(contract, 'version') === 1,
			)
		)
			return false;
		const required: Record<
			CompanionService,
			{ id: string; version: number }
		> = {
			'book-appearance': { id: 'book-appearance', version: 2 },
			'book-naming': { id: 'settings-note-convention', version: 1 },
			'note-workflow': { id: 'note-workflow', version: 1 },
		};
		if (
			!services.every((service) =>
				contracts.some(
					(contract) =>
						data(contract, 'id') === required[service].id &&
						data(contract, 'version') === required[service].version,
				),
			)
		)
			return false;
		return [
			'getStatus',
			'startServices',
			'stopServices',
			'openSettings',
		].every((method) => typeof data(value, method) === 'function');
	} catch {
		return false;
	}
}
function confirms(
	api: CompanionApi,
	state: 'active' | 'suspended',
	services: readonly CompanionService[],
): boolean {
	try {
		const status = api.getStatus();
		return (
			status.apiVersion === 1 &&
			status.pluginId === api.pluginId &&
			status.state === state &&
			Array.isArray(status.services) &&
			status.services.length === services.length &&
			new Set(status.services).size === services.length &&
			services.every((service) => status.services.includes(service))
		);
	} catch {
		return false;
	}
}

/** Local service orchestration. No package-version inference or private-settings writes. */
export class CompanionHandoff implements CoordinatorApi {
	readonly apiVersion = 1;
	private tail: Promise<unknown> = Promise.resolve();
	private owners = new Map<CompanionService, CompanionApi>();
	private conflicts = new Set<CompanionService>();
	private invalidClaims = new Map<CompanionService, Set<string>>();
	private contenders = new Map<CompanionService, Set<CompanionApi>>();
	private selected = new Map<CompanionService, string>();
	private closed = false;

	private serialize<T>(operation: () => Promise<T>): Promise<T> {
		const task = this.tail.catch(() => undefined).then(operation);
		this.tail = task;
		return task;
	}
	owner(service: CompanionService): string | null {
		return this.owners.get(service)?.pluginId ?? null;
	}
	provider(service: CompanionService): CompanionApi | undefined {
		return this.owners.get(service);
	}
	candidates(service: CompanionService): readonly CompanionApi[] {
		return [
			...new Set([
				...(this.contenders.get(service) ?? []),
				...[this.owners.get(service)].filter(
					(api): api is CompanionApi => Boolean(api),
				),
			]),
		];
	}
	runOwner<T>(
		api: CompanionApi,
		service: CompanionService,
		operation: () => Promise<T>,
	): Promise<T> {
		return this.serialize(async () => {
			if (
				this.closed ||
				this.owners.get(service) !== api ||
				this.conflicts.has(service)
			)
				throw new Error(
					'The selected companion is not the active service owner.',
				);
			return operation();
		});
	}

	isConflicted(service: CompanionService): boolean {
		return this.conflicts.has(service);
	}
	adopt(
		candidate: unknown,
		pluginId: string,
		services: readonly CompanionService[],
	): Promise<HandoffResult> {
		return this.serialize(() =>
			this.adoptOnce(candidate, pluginId, services),
		);
	}
	private async adoptOnce(
		candidate: unknown,
		pluginId: string,
		services: readonly CompanionService[],
	): Promise<HandoffResult> {
		if (this.closed)
			return {
				state: 'conflict',
				message: 'The coordinator is stopping.',
			};
		if (
			!services.length ||
			!services.every((service) => COMPANION_SERVICES.includes(service))
		)
			return {
				state: 'conflict',
				message: 'Unsupported service claim.',
			};
		if (services.some((service) => this.contenders.has(service)))
			return {
				state: 'conflict',
				message: 'Choose one active provider before writes resume.',
			};
		if (!compatibleCompanion(candidate, pluginId, services)) {
			for (const service of services) {
				const claims =
					this.invalidClaims.get(service) ?? new Set<string>();
				claims.add(pluginId);
				this.invalidClaims.set(service, claims);
			}
			for (const owner of new Set(
				services.map((service) => this.owners.get(service)),
			))
				if (owner) {
					try {
						await owner.stopServices();
					} catch {
						/* Keep the conflict. */
					}
					if (!confirms(owner, 'suspended', owner.services)) {
						for (const service of services)
							this.conflicts.add(service);
						return {
							state: 'conflict',
							message:
								'An existing owner has not confirmed suspension.',
						};
					}
					for (const service of services)
						if (this.owners.get(service) === owner)
							this.owners.delete(service);
				}
			for (const service of services) this.conflicts.add(service);
			return {
				state: 'incompatible',
				message:
					'The enabled companion has an incompatible API. Open its settings to update or disable it.',
			};
		}
		const api = candidate;
		for (const service of services) {
			const claims = this.invalidClaims.get(service);
			claims?.delete(pluginId);
			if (claims && !claims.size) this.invalidClaims.delete(service);
		}
		const blockers = [
			...new Set(
				services.flatMap((service) => [
					...(this.invalidClaims.get(service) ?? []),
				]),
			),
		];
		if (blockers.length) {
			try {
				await api.stopServices();
			} catch {
				/* No second writer may start. */
			}
			for (const service of services) this.conflicts.add(service);
			return {
				state: 'conflict',
				message:
					'Update or disable incompatible providers before writes resume: ' +
					blockers.join(', '),
			};
		}
		if (
			services.some(
				(service) =>
					this.selected.has(service) &&
					this.selected.get(service) !== api.pluginId,
			)
		) {
			try {
				await api.stopServices();
			} catch {
				/* Confirm suspension before retaining the selected writer. */
			}
			if (!confirms(api, 'suspended', services)) {
				for (const owner of new Set(
					services.map((service) => this.owners.get(service)),
				))
					try {
						await owner?.stopServices();
					} catch {
						/* Remain conflicted. */
					}
				for (const service of services) this.conflicts.add(service);
				return {
					state: 'conflict',
					message:
						'A nonselected provider has not confirmed suspension. Writers are paused.',
				};
			}
			return {
				state: 'conflict',
				message:
					'Another provider was explicitly selected. This provider remains suspended.',
			};
		}
		const competitors = [
			...new Set(
				services.flatMap((service) => {
					const owner = this.owners.get(service);
					return owner && owner !== api ? [owner] : [];
				}),
			),
		];
		if (competitors.length) {
			for (const contender of [...competitors, api]) {
				try {
					await contender.stopServices();
				} catch {
					/* No second writer on ambiguous shutdown. */
				}
			}
			if (
				competitors.every(
					(owner) =>
						owner.pluginId === api.pluginId &&
						confirms(owner, 'suspended', services),
				)
			) {
				for (const service of services) this.owners.delete(service);
			} else {
				for (const service of services)
					this.contenders.set(
						service,
						new Set([...competitors, api]),
					);
				for (const service of services) this.conflicts.add(service);
				return {
					state: 'conflict',
					message:
						'Multiple providers claim this service. Choose one provider before writes resume.',
				};
			}
		}
		if (
			services.every((service) => this.owners.get(service) === api) &&
			confirms(api, 'active', services)
		)
			return {
				state: 'companion',
				message: 'Companion service is active.',
			};
		try {
			if (!confirms(api, 'active', services)) await api.startServices();
			if (!confirms(api, 'active', services))
				throw new Error(
					'The companion did not confirm active services.',
				);
			for (const service of services) {
				this.owners.set(service, api);
				this.conflicts.delete(service);
			}
			return {
				state: 'companion',
				message: 'Companion service is active.',
			};
		} catch {
			try {
				await api.stopServices();
			} catch {
				/* Status below must confirm suspension. */
			}
			if (!confirms(api, 'suspended', services)) {
				for (const service of services) this.conflicts.add(service);
				return {
					state: 'conflict',
					message:
						'Companion shutdown could not be confirmed. No other writer will start.',
				};
			}
			for (const service of services) {
				this.owners.delete(service);
				this.conflicts.delete(service);
			}

			return {
				state: 'conflict',
				message:
					'Companion startup failed and its suspension was confirmed. Open the owner settings and retry.',
			};
		}
	}
	/** Called only by an explicit provider-selection action. */
	chooseProvider(
		api: CompanionApi,
		services: readonly CompanionService[],
	): Promise<HandoffResult> {
		return this.serialize(async () => {
			if (
				this.closed ||
				!compatibleCompanion(api, api.pluginId, services)
			)
				return {
					state: 'conflict',
					message: 'Unsupported provider selection.',
				};
			const candidates = new Set(
				services.flatMap((service) => [
					...(this.contenders.get(service) ?? []),
				]),
			);
			for (const candidate of candidates) {
				try {
					await candidate.stopServices();
				} catch {
					/* Confirm every stopped provider below. */
				}
				if (!confirms(candidate, 'suspended', services))
					return {
						state: 'conflict',
						message:
							'A competing provider has not confirmed suspension.',
					};
			}
			for (const service of services) {
				this.contenders.delete(service);
				this.owners.delete(service);
				this.conflicts.delete(service);
				this.selected.set(service, api.pluginId);
			}
			return this.adoptOnce(api, api.pluginId, services);
		});
	}
	markAbsent(
		pluginId: string,
		services: readonly CompanionService[],
		state: 'missing' | 'disabled',
	): Promise<HandoffResult> {
		return this.serialize(async () => {
			if (this.closed)
				return {
					state: 'conflict',
					message: 'The coordinator is stopping.',
				};
			for (const service of services) {
				const claims = this.invalidClaims.get(service);
				claims?.delete(pluginId);
				if (claims && !claims.size) this.invalidClaims.delete(service);
			}
			const providers = new Set(
				services
					.flatMap((service) => this.candidates(service))
					.filter((api) => api.pluginId === pluginId),
			);
			for (const api of providers) {
				try {
					await api.stopServices();
				} catch {
					/* Keep the claim unless suspension is confirmed. */
				}
				if (!confirms(api, 'suspended', api.services)) {
					for (const service of services) this.conflicts.add(service);
					return {
						state: 'conflict',
						message:
							'The previous owner has not confirmed suspension. No replacement will start.',
					};
				}
			}
			for (const service of services) {
				const owner = this.owners.get(service);
				if (owner?.pluginId === pluginId) this.owners.delete(service);
				const contenders = this.contenders.get(service);
				for (const api of contenders ?? [])
					if (api.pluginId === pluginId) contenders?.delete(api);
				if (contenders && !contenders.size)
					this.contenders.delete(service);
				if (
					!this.owners.has(service) &&
					!this.contenders.has(service) &&
					!this.invalidClaims.has(service)
				)
					this.conflicts.delete(service);
				if (this.selected.get(service) === pluginId)
					this.selected.delete(service);
			}
			return {
				state,
				message:
					state === 'disabled'
						? 'The feature owner is installed but disabled. Open its settings to enable it.'
						: 'The feature owner is missing. Open its install page to use this feature.',
			};
		});
	}
	release(api: CompanionApi): Promise<boolean> {
		return this.serialize(async () => {
			if (this.closed) return false;
			const services = COMPANION_SERVICES.filter(
				(service) =>
					this.owners.get(service) === api ||
					this.contenders.get(service)?.has(api),
			);
			if (!services.length) return false;
			try {
				await api.stopServices();
			} catch {
				/* Confirm complete suspension below. */
			}
			if (!confirms(api, 'suspended', api.services)) {
				for (const service of services) this.conflicts.add(service);
				return false;
			}
			for (const service of services) {
				if (this.owners.get(service) === api)
					this.owners.delete(service);
				const contenders = this.contenders.get(service);
				contenders?.delete(api);
				if (contenders && !contenders.size)
					this.contenders.delete(service);
				if (
					!this.owners.has(service) &&
					!this.contenders.has(service) &&
					!this.invalidClaims.has(service)
				)
					this.conflicts.delete(service);
				if (this.selected.get(service) === api.pluginId)
					this.selected.delete(service);
			}
			return true;
		});
	}
	shutdown(): Promise<void> {
		this.closed = true;
		return this.serialize(async () => {
			if (this.conflicts.size)
				throw new Error(
					'Unconfirmed or conflicting owners remain. The shutdown fence is retained.',
				);
			this.owners.clear();
		});
	}
}
