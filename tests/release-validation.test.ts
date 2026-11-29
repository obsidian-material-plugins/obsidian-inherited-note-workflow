import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
	verifyReleaseCheckout,
	verifyReleaseMetadata,
} from '../scripts/verify-release';

test('release metadata binds the exact tag, plugin identity and minimum host', () => {
	const pkg = { name: 'obsidian-inherited-note-workflow', version: '0.1.0' };
	const manifest = {
		id: 'inherited-note-workflow',
		version: '0.1.0',
		minAppVersion: '1.13.0',
	};
	const versions = { '0.1.0': '1.13.0' };
	verifyReleaseMetadata(pkg, manifest, versions, '0.1.0');
	assert.throws(
		() => verifyReleaseMetadata(pkg, manifest, versions, 'v0.1.0'),
		/numeric release tag/,
	);
	assert.throws(
		() =>
			verifyReleaseMetadata(
				{ ...pkg, version: '0.2.0' },
				manifest,
				versions,
				'0.1.0',
			),
		/package version/,
	);
	assert.throws(
		() =>
			verifyReleaseMetadata(
				pkg,
				{ ...manifest, id: 'root-books-workspace' },
				versions,
				'0.1.0',
			),
		/inherited-note-workflow/,
	);
	assert.throws(
		() =>
			verifyReleaseMetadata(
				pkg,
				{ ...manifest, version: '0.2.0' },
				versions,
				'0.1.0',
			),
		/manifest version/,
	);
	assert.throws(
		() =>
			verifyReleaseMetadata(
				pkg,
				manifest,
				{ '0.1.0': '1.12.0' },
				'0.1.0',
			),
		/minimum host version/,
	);
});

test('release checkout verifies the tag, reviewed branch reachability and clean inputs', async () => {
	const temporaryDirectory = await realpath(tmpdir());
	const cwd = await mkdtemp(
		path.join(temporaryDirectory, 'workflow-release-proof-'),
	);
	const git = (...args: string[]) =>
		execFileSync(
			'git',
			[
				'-c',
				'user.name=Release fixture',
				'-c',
				'user.email=release-fixture@example.invalid',
				'-c',
				'commit.gpgSign=false',
				'-c',
				'tag.gpgSign=false',
				...args,
			],
			{ cwd, windowsHide: true, stdio: 'pipe' },
		);
	try {
		git('init', '--initial-branch=main');
		git('commit', '--allow-empty', '-m', 'Reviewed fixture');
		git('tag', '0.1.0');
		git('update-ref', 'refs/remotes/origin/main', 'HEAD');
		verifyReleaseCheckout(cwd, 'main', '0.1.0');

		const unexpected = path.join(cwd, 'unexpected.txt');
		await writeFile(unexpected, 'Untracked test input');
		assert.throws(
			() => verifyReleaseCheckout(cwd, 'main', '0.1.0'),
			/inputs must be clean/,
		);
		await unlink(unexpected);

		git('commit', '--allow-empty', '-m', 'Unreviewed fixture');
		git('tag', '0.1.1');
		assert.throws(
			() => verifyReleaseCheckout(cwd, 'main', '0.1.0'),
			/exact tagged commit/,
		);
		assert.throws(
			() => verifyReleaseCheckout(cwd, 'main', '0.1.1'),
			/reviewed default branch/,
		);
	} finally {
		const resolved = await realpath(cwd);
		assert.equal(path.dirname(resolved), temporaryDirectory);
		assert.match(path.basename(resolved), /^workflow-release-proof-/);
		await rm(resolved, { recursive: true, force: true });
	}
});
