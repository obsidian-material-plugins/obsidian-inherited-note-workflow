import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const source = path.resolve(import.meta.dirname, '..');
const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run through npm run check:standalone.');
const proof = await fs.mkdtemp(
	path.join(os.tmpdir(), 'inherited-workflow-packed-'),
);
function run(args) {
	const result = spawnSync(process.execPath, [npm, ...args], {
		cwd: proof,
		encoding: 'utf8',
		timeout: 60000,
		windowsHide: true,
		env: { ...process.env, NODE_PATH: '' },
	});
	assert.equal(result.status, 0, result.stdout + result.stderr);
}
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
try {
	for (const entry of [
		'src',
		'tests',
		'scripts',
		'vendor',
		'package.json',
		'package-lock.json',
		'manifest.json',
		'versions.json',
		'tsconfig.json',
		'esbuild.config.mjs',
		'eslint.config.mjs',
		'.prettierignore',
		'.editorconfig',
		'README.md',
		'LICENSE',
		'THIRD_PARTY_NOTICES.md',
	]) {
		await fs.cp(path.join(source, entry), path.join(proof, entry), {
			recursive: true,
		});
	}
	for (const entry of await fs.readdir(source)) {
		if (/^\.prettierrc(?:\..+)?$/.test(entry))
			await fs.copyFile(
				path.join(source, entry),
				path.join(proof, entry),
			);
	}
	const provenance = JSON.parse(
		await fs.readFile(
			path.join(proof, 'vendor/obsidian-ui-provenance.json'),
			'utf8',
		),
	);
	assert.equal(
		hash(await fs.readFile(path.join(proof, 'vendor', provenance.archive))),
		provenance.sha256,
	);
	run(['ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund']);
	run(['run', 'check']);
	run(['run', 'build']);
	for (const name of ['main.js', 'styles.css', 'manifest.json']) {
		const actual = await fs.readFile(path.join(proof, name));
		const expected = await fs.readFile(path.join(source, name));
		const lines = actual.toString().split('\n');
		const expectedLines = expected.toString().split('\n');
		const index = lines.findIndex((line, i) => line !== expectedLines[i]);
		assert.equal(
			hash(actual),
			hash(expected),
			`Non-reproducible asset: ${name}, line ${index + 1}; standalone: ${lines[index]?.slice(0, 160)}; source: ${expectedLines[index]?.slice(0, 160)}`,
		);
	}
	assert.equal(
		await fs
			.stat(
				path.join(
					proof,
					'node_modules/@obsidian-material-plugins/obsidian-ui/AGENTS.md',
				),
			)
			.then(
				() => true,
				() => false,
			),
		false,
	);
	process.stdout.write(
		'Standalone offline install, full checks and build pass outside the workspace. All three assets match.\n',
	);
} finally {
	const resolved = await fs.realpath(proof);
	assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
	assert.ok(path.basename(resolved).startsWith('inherited-workflow-packed-'));
	await fs.rm(resolved, { recursive: true, force: true });
}
