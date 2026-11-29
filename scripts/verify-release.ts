import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function verifyReleaseMetadata(
	pkg: { name: string; version: string },
	manifest: { id: string; version: string; minAppVersion: string },
	versions: Record<string, string>,
	tag: string,
): void {
	assert.match(tag, version, 'Use an exact numeric release tag.');
	assert.equal(pkg.name, 'obsidian-inherited-note-workflow');
	assert.equal(manifest.id, 'inherited-note-workflow');
	assert.equal(pkg.version, tag, 'Tag and package version must agree.');
	assert.equal(manifest.version, tag, 'Tag and manifest version must agree.');
	assert.match(
		manifest.minAppVersion,
		version,
		'Declare an exact minimum host version.',
	);
	assert.equal(
		versions[tag],
		manifest.minAppVersion,
		'versions.json must declare the exact minimum host version.',
	);
}

export function verifyReleaseCheckout(
	cwd: string,
	branch: string,
	tag: string,
): void {
	assert.match(tag, version, 'Use an exact numeric release tag.');
	const git = (...args: string[]) =>
		execFileSync('git', args, {
			cwd,
			encoding: 'utf8',
			windowsHide: true,
			stdio: ['ignore', 'pipe', 'pipe'],
		}).trim();
	git('check-ref-format', `refs/heads/${branch}`);
	assert.equal(
		git('rev-parse', 'HEAD'),
		git('rev-parse', `refs/tags/${tag}^{commit}`),
		'Build the exact tagged commit.',
	);
	assert.doesNotThrow(
		() =>
			git(
				'merge-base',
				'--is-ancestor',
				'HEAD',
				`refs/remotes/origin/${branch}`,
			),
		'The tagged commit must already be on the reviewed default branch.',
	);
	assert.equal(
		git('status', '--porcelain', '--untracked-files=all'),
		'',
		'Release inputs must be clean.',
	);
}

async function main(): Promise<void> {
	const tag = process.argv[2] ?? '';
	const branch = process.env.RELEASE_BRANCH ?? 'main';
	const read = async (file: string): Promise<unknown> =>
		JSON.parse(await readFile(file, 'utf8')) as unknown;
	verifyReleaseMetadata(
		(await read('package.json')) as Parameters<
			typeof verifyReleaseMetadata
		>[0],
		(await read('manifest.json')) as Parameters<
			typeof verifyReleaseMetadata
		>[1],
		(await read('versions.json')) as Record<string, string>,
		tag,
	);
	verifyReleaseCheckout(process.cwd(), branch, tag);
	process.stdout.write(
		'Release identities, tag, minimum host and default-branch ancestry agree.\n',
	);
}

if (
	process.argv[1] &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
	await main();
