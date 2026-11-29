import { validTimeFormat } from './settings-model';

/** A consumer-owned draft, independent of renderer refresh and persisted runtime values. */
export class FilenameTimeDraft {
	value: string;
	saved: string;
	issue = '';
	private revision = 0;
	private writes = Promise.resolve();
	constructor(saved: string) {
		this.value = saved;
		this.saved = saved;
	}
	edit(value: string, save: (value: string) => Promise<void>): Promise<void> {
		this.value = value;
		const revision = ++this.revision;
		if (!validTimeFormat(value)) {
			this.issue =
				'Not saved. Use a filename-safe time such as HH-mm-ss, or leave it empty for date-only names.';
			return Promise.resolve();
		}
		this.issue = '';
		const task = this.writes.then(async () => {
			try {
				await save(value.trim());
				this.saved = value.trim();
				if (revision === this.revision) this.issue = '';
			} catch (error) {
				if (revision === this.revision)
					this.issue = `Not saved. ${error instanceof Error ? error.message : String(error)}`;
			}
		});
		this.writes = task;
		return task;
	}
}
