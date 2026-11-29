interface PrefixChoice {
	value?: boolean;
	issue?: string;
}
export function readPrefixChoice(
	metadata: Record<string, unknown>,
): PrefixChoice {
	const key = 'add-date-to-new-notes';
	if (!Object.hasOwn(metadata, key)) return {};
	if (typeof metadata[key] !== 'boolean')
		return { issue: 'Date-prefix settings must be booleans.' };
	return { value: metadata[key] };
}

export function inheritedPrefixChoice(
	global: Record<string, unknown>,
	locals: readonly { path: string; metadata: Record<string, unknown> }[],
): { enabled: boolean; issue?: string } {
	const selected = inheritedSetting('add-date-to-new-notes', global, locals);
	const choice = readPrefixChoice(selected.metadata);
	return {
		enabled: choice.value ?? false,
		...(choice.issue
			? {
					issue: selected.path
						? `${selected.path}: ${choice.issue}`
						: choice.issue,
				}
			: {}),
	};
}

/** One nearest-local selection rule for both runtime behavior and its source metadata. */
export function inheritedSetting(
	key: string,
	global: Record<string, unknown>,
	locals: readonly { path: string; metadata: Record<string, unknown> }[],
): {
	metadata: Record<string, unknown>;
	scope: 'local' | 'global' | 'default';
	path?: string;
} {
	for (const local of locals)
		if (Object.hasOwn(local.metadata, key))
			return {
				metadata: local.metadata,
				scope: 'local',
				path: local.path,
			};
	return {
		metadata: global,
		scope: Object.hasOwn(global, key) ? 'global' : 'default',
	};
}

export function planCreationTimestamp(input: {
	currentPresent: boolean;
	currentValue: unknown;
	ownedValue?: string | number;
	requested: string | number;
	newNote: boolean;
}): { write: boolean; value: unknown; retainOwnership: boolean } {
	const owned =
		input.currentPresent &&
		input.ownedValue !== undefined &&
		input.currentValue === input.ownedValue;
	if ((!input.currentPresent && input.newNote) || owned)
		return {
			write: input.currentValue !== input.requested,
			value: input.requested,
			retainOwnership: true,
		};
	return { write: false, value: input.currentValue, retainOwnership: false };
}

export function normalizeTimestampOwnership(
	value: unknown,
): Record<string, { key: string; value: string | number }> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
	return Object.fromEntries(
		Object.entries(value).flatMap(([path, item]) => {
			if (
				!path.endsWith('.md') ||
				path.includes('\\') ||
				path.includes(':') ||
				path.startsWith('/') ||
				path
					.split('/')
					.some((part) => !part || part === '.' || part === '..') ||
				!item ||
				typeof item !== 'object' ||
				Array.isArray(item)
			)
				return [];
			const record = item as Record<string, unknown>;
			return typeof record.key === 'string' &&
				record.key.trim() &&
				(typeof record.value === 'string' ||
					(typeof record.value === 'number' &&
						Number.isFinite(record.value)))
				? [[path, { key: record.key, value: record.value }]]
				: [];
		}),
	);
}
