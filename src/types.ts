import type { FilenameDateBatch } from './filename-date-batch';
export interface InheritedNoteWorkflowSettings {
	schemaVersion: 1;
	lastValidDateFormat: string;
	optionalFilenameTimeFormat: string;
	dateFormatInitialized?: boolean;
	filenameDateBatch?: FilenameDateBatch;
	filenameCreatedOwnership?: Record<
		string,
		{ key: string; value: string | number }
	>;
}
export const DEFAULT_SETTINGS: InheritedNoteWorkflowSettings = {
	schemaVersion: 1,
	lastValidDateFormat: 'DD.MM.YYYY',
	optionalFilenameTimeFormat: '',
	dateFormatInitialized: false,
	filenameCreatedOwnership: {},
};
