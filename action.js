#!/usr/bin/env bun

import path from 'path';
import { fileURLToPath } from 'url';
import { parseArgs } from 'util';
import { $, spawn, env, sleep, file, write, Glob } from 'bun';

const isCI = env.GITHUB_ACTIONS === 'true';
const CWD = process.cwd();
const NODERED_FLOWS_URL = 'https://flows.nodered.org/add/node';

/**
 * State for rollback on exit (Состояние для отката при завершении)
 * @type {Map<string, string>}
 */
const originalFiles = new Map();

/** @type {string[]} */
const generatedTarballs = [];

let keepTarballs = false;

/**
 * @typedef {Object} PackageInfo
 * @property {string} path - Full path to package.json
 * @property {string} dir - Directory of the package
 * @property {string} name - NPM package name
 * @property {boolean} isNodeRed - Whether it has Node-RED nodes
 */

function printHelp() {
	const helpText = [
		'Usage: bun-monopub [version] [options]',
		'',
		'Arguments:',
		'  version              Target version (e.g. 1.2.3).',
		'                       If omitted, reads from INPUT_VERSION env or root package.json.',
		'',
		'Options:',
		"  -a, --access         NPM package access: 'public' or 'restricted' (default: public)",
		'  -k, --keep-tarballs  Do not delete generated .tgz files after publish',
		'  -h, --help           Show this help message',
		'  -v, --version        Show CLI version',
		'',
		'Examples:',
		'  bun-monopub          Uses version from package.json or GH Action env',
		'  bun-monopub 1.2.3    Bumps all packages to 1.2.3 and publishes'
	];
	console.log(helpText.join("\n"));
	process.exit(0);
}

async function printVersion() {
	const __dirname = path.dirname(fileURLToPath(import.meta.url));
	const cliPkgFile = file(path.join(__dirname, 'package.json'));

	if (await cliPkgFile.exists()) {
		const pkg = await cliPkgFile.json();
		if (pkg.version)
			console.log(pkg.version);
	}
	process.exit(0);
}

async function cleanup() {
	console.log('🧹 Starting cleanup...');

	if (generatedTarballs.length > 0) {
		if (keepTarballs)
			console.log('📦 Keeping generated tarballs (keep-tarballs=true).');
		else {
			for (const tarball of generatedTarballs) {
				await Bun.file(tarball).delete().catch(() => {});
			}
			console.log('🗑️ Generated tarballs deleted.');
		}
	}

	for (const [filePath, content] of originalFiles.entries()) {
		await write(filePath, content);
	}

	if (originalFiles.size > 0)
		console.log('✅ Original package.json versions restored.');
}

/**
 * Pings the Node-RED registry to update the package
 * (Пингует реестр Node-RED для обновления пакета)
 * @param {string} pkgName
 */
async function refreshNodeRed(pkgName) {
	console.log('   - ⏱️ Waiting 30 seconds before updating Node-RED flows...');
	await sleep(30_000);

	console.log('   - 🟡 Requesting flows.nodered.org...');
	try {
		const res = await fetch(NODERED_FLOWS_URL);
		const html = await res.text();
		const cookie = res.headers.get('set-cookie')?.split(';')[0];

		const csrfMatch = html.match(/name="_csrf" type="hidden" value="([^"]+)"/);
		const csrfToken = csrfMatch ? csrfMatch[1] : null;

		if (!cookie || !csrfToken) {
			console.log('   - ⚠️ Failed to get tokens for Node-RED.');
			return;
		}

		const postRes = await fetch(NODERED_FLOWS_URL, {
			method: 'POST',
			headers: {
				cookie,
				'content-type': 'application/x-www-form-urlencoded'
			},
			body: new URLSearchParams({ _csrf: csrfToken, module: pkgName })
		});

		const postHtml = await postRes.text();
		if (postHtml.toLowerCase().includes('added') || postHtml.toLowerCase().includes('updated') || postHtml.includes('/node/'))
			console.log('   - ✅ Successfully updated on Node-RED Flows.');
		else
			console.log('   - ⚠️ Failed to update Node-RED Flows. Unrecognized server response.');
	} catch (err) {
		console.log(`   - ❌ Network error during Node-RED update: ${err}`);
	}
}

/**
 * Finds all package.json files considering workspaces
 * (Ищет все package.json с учетом монорепозитория)
 * @param {any} rootPkg
 * @returns {Promise<string[]>} Array of file paths
 */
async function findPackagePaths(rootPkg) {
	const paths = new Set([path.join(CWD, 'package.json')]);

	if (rootPkg.workspaces && Array.isArray(rootPkg.workspaces)) {
		console.log('📦 Monorepo detected. Scanning workspaces...');
		for (const pattern of rootPkg.workspaces) {
			const searchPattern = pattern.endsWith('package.json') ? pattern : `${pattern}/package.json`;
			const glob = new Glob(searchPattern);
			for await (const file of glob.scan(CWD)) {
				paths.add(path.join(CWD, file));
			}
		}
	} else
		console.log('📦 Single package detected (no workspaces found).');

	return Array.from(paths);
}

/**
 * Updates versions in files and collects public packages
 * (Обновляет версии в файлах и собирает публичные пакеты)
 * @param {string[]} paths
 * @param {string} targetVersion
 * @returns {Promise<PackageInfo[]>}
 */
async function updateVersionsAndCollect(paths, targetVersion) {
	console.log('Checking and updating package versions...');
	const packagesToPublish = [];

	for (const pkgPath of paths) {
		const text = await file(pkgPath).text();
		const pkg = JSON.parse(text);

		if (pkg.version !== targetVersion) {
			console.log(`   - Updating ${pkgPath.replace(CWD, '')} (was ${pkg.version})`);
			originalFiles.set(pkgPath, text);
			pkg.version = targetVersion;
			await write(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
		}

		if (!pkg.private)
			packagesToPublish.push({
				path: pkgPath,
				dir: path.dirname(pkgPath),
				name: pkg.name,
				isNodeRed: !!pkg['node-red']
			});
	}

	return packagesToPublish;
}

/**
 * Packs, publishes, and notifies Node-RED for a single package
 * (Пакует, публикует и уведомляет Node-RED для одного пакета)
 * @param {PackageInfo} pkg
 * @param {string} targetVersion
 * @param {string} [access='public']
 */
async function publishPackage(pkg, targetVersion, access = 'public') {
	console.log(`🔄 Processing package: ${pkg.name}`);

	const /** @type {string[]} */ publishedVersions = await $`bun info "${pkg.name}" versions`.json().catch(() => []);
	if (publishedVersions.includes(targetVersion)) {
		console.log(`   - ⚠️ Version ${targetVersion} already exists in NPM. Skipping.`);
		return;
	}

	console.log('   - 📦 Packing (bun pm pack)...');
	const packOutput = await $`bun pm pack --quiet`.cwd(pkg.dir).text();
	const tarballName = packOutput.split(/\r?\n/).map(line => line.trim()).find(line => line.endsWith('.tgz'));

	if (!tarballName) {
		console.error('Raw pack output:', packOutput);
		throw new Error(`Failed to extract .tgz filename from pack output in ${pkg.dir}`);
	}

	const tarballPath = path.join(pkg.dir, tarballName);
	generatedTarballs.push(tarballPath);

	console.log(`   - 🚀 Publishing ${tarballPath} to NPM (access: ${access})...`);
	const publishArgs = ['bunx', 'npm', 'publish', tarballPath, '--access', access];

	if (isCI && env.ACTIONS_ID_TOKEN_REQUEST_URL) {
		console.log(`   - 🛡️  Adding OIDC signature (--provenance)`);
		publishArgs.push('--provenance');
	}

	const proc = spawn(publishArgs, {
		env,
		cwd: pkg.dir,
		stdio: ['inherit', 'inherit', 'inherit']
	});

	const exitCode = await proc.exited;
	if (exitCode !== 0)
		throw new Error(`Publish failed! npm exited with code ${exitCode}`);

	console.log('   - ✅ Published successfully!');

	if (pkg.isNodeRed && access)
		await refreshNodeRed(pkg.name);
}

/**
 * Checks if user is logged into NPM (Local only)
 */
async function checkAuth() {
	try {
		const user = await $`bunx npm whoami`.text();
		console.log(`👤 Logged into NPM as: ${user.trim()}`);
	} catch (e) {
		throw new Error("Not logged into NPM! Please run 'npm login' before publishing.");
	}
}

async function getArgs() {
	const options = /** @type {const} */ ({
		help: { type: 'boolean', short: 'h' },
		version: { type: 'boolean', short: 'v' },
		access: { type: 'string', short: 'a' },
		'keep-tarballs': { type: 'boolean', short: 'k' },
	});
	const { values, positionals } = parseArgs({ options, allowPositionals: true });
	const [targetVersion] = positionals;
	return { ...values, targetVersion };
}

async function main() {
	const args = await getArgs();

	if (args.help)
		return printHelp();
	else if (args.version)
		return printVersion();

	if (!isCI)
		await checkAuth();

	console.log(`🔍 Working directory: ${CWD}`);

	const rootPkgPath = path.join(CWD, 'package.json');
	const rootPkgFile = file(rootPkgPath);
	if (!(await rootPkgFile.exists()))
		throw new Error('Root package.json not found!');

	const rootPkg = await rootPkgFile.json();
	const access = args.access || env.INPUT_ACCESS || 'public';
	let targetVersion = args.targetVersion || env.INPUT_VERSION || rootPkg.version;
	keepTarballs = args['keep-tarballs'] ?? env.INPUT_KEEP_TARBALLS === 'true';

	if (!targetVersion)
		throw new Error('Failed to determine target version!');
	else if (targetVersion.startsWith('v'))
		targetVersion = targetVersion.substring(1);
	console.log(`🎯 Target version: ${targetVersion}`);

	const packagePaths = await findPackagePaths(rootPkg);
	const packagesToPublish = await updateVersionsAndCollect(packagePaths, targetVersion);

	if (packagesToPublish.length === 0) {
		console.log('⚪️ No public packages found to publish (all are private: true).');
		return;
	}

	if (originalFiles.size > 0 && rootPkg.workspaces) {
		console.log("📦 Running 'bun install' to update lockfile and workspace links...");
		await $`bun install`.quiet();
	}

	console.log('🚀 Starting publish process...');
	for (const pkg of packagesToPublish) {
		await publishPackage(pkg, targetVersion, access);
	}
}

main()
	.catch(err => {
		console.error(`❌ ${err.message}`);
		process.exitCode = 1;
	})
	.finally(cleanup);
