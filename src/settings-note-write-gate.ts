export type NoteWriteToken = object;
interface WriteGate {
	apiVersion: 1;
	epoch: number;
	write<T>(
		operation: (token: NoteWriteToken) => Promise<T>,
		token?: NoteWriteToken,
	): Promise<T>;
	migrate<T>(operation: () => Promise<T>): Promise<T>;
}
const SLOT = Symbol.for('obsidian-material-plugins:settings-note-writes:v1');
function createGate(): WriteGate {
	const writes = new Set<Promise<unknown>>();
	const tokens = new Set<NoteWriteToken>();
	let tail: Promise<void> = Promise.resolve();
	let queued = 0;
	const gate: WriteGate = {
		apiVersion: 1,
		epoch: 0,
		async write(operation, token) {
			if (token && tokens.has(token)) return operation(token);
			while (queued) await tail;
			const permit = {};
			tokens.add(permit);
			const task = Promise.resolve().then(() => operation(permit));
			writes.add(task);
			try {
				return await task;
			} finally {
				writes.delete(task);
				tokens.delete(permit);
			}
		},
		async migrate(operation) {
			queued++;
			const before = tail;
			let release: () => void = () => undefined;
			const complete = new Promise<void>((resolve) => {
				release = resolve;
			});
			tail = before.then(() => complete);
			await before;
			await Promise.allSettled([...writes]);
			try {
				return await operation();
			} finally {
				gate.epoch++;
				queued--;
				release();
			}
		},
	};
	return gate;
}
const fallback = createGate();
export function settingsNoteWriteGate(): WriteGate {
	if (typeof window === 'undefined') return fallback;
	const shared = window as unknown as Record<symbol, unknown>;
	const current = shared[SLOT];
	if (current !== undefined) {
		let fields: Record<string, PropertyDescriptor> = {};
		try {
			fields = Object.getOwnPropertyDescriptors(current);
		} catch {
			/* Incompatible objects fail closed below. */
		}
		if (
			fields.apiVersion?.value !== 1 ||
			!Number.isSafeInteger(fields.epoch?.value) ||
			fields.epoch?.value < 0 ||
			typeof fields.write?.value !== 'function' ||
			typeof fields.migrate?.value !== 'function'
		)
			throw new Error(
				'The settings-note transaction API is incompatible. Writes are paused.',
			);
		return current as WriteGate;
	}
	const gate = createGate();
	shared[SLOT] = gate;
	return gate;
}
