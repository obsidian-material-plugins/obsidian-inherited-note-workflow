/** exercise-manifest/v1 owns this subtree, including Markdown source files. */
export function isExerciseProjectPath(path: string): boolean {
	return path === 'assets/exercises' || path.startsWith('assets/exercises/');
}
