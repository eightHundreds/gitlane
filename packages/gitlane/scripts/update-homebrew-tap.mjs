import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { packageRoot } from './platforms.mjs';

const SOURCE_REPO = 'eightHundreds/gitlane';
const TAP_REPO = 'eightHundreds/homebrew-gitlane';
const TAP_BRANCH = 'main';
const version = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;
const dryRun = process.argv.includes('--dry-run');
const token = process.env.HOMEBREW_TAP_TOKEN || process.env.GH_TOKEN || '';

const api = (url) => `https://api.github.com/${url}`;
const headers = (auth = true) => ({
	Accept: 'application/vnd.github+json',
	'X-GitHub-Api-Version': '2022-11-28',
	...(auth && token ? { Authorization: `Bearer ${token}` } : {})
});

async function fetchReleaseAssets() {
	const response = await fetch(api(`repos/${SOURCE_REPO}/releases/tags/v${version}`), {
		headers: headers()
	});
	if (!response.ok) {
		throw new Error(`GitHub release v${version} is not available (${response.status} ${response.statusText})`);
	}
	const release = await response.json();
	const assets = new Map();
	for (const asset of release.assets) assets.set(asset.name, asset);
	return assets;
}

async function assetSha256(asset) {
	if (typeof asset.digest === 'string' && asset.digest.startsWith('sha256:')) {
		return asset.digest.slice('sha256:'.length);
	}
	const response = await fetch(asset.url, {
		headers: { ...headers(), Accept: 'application/octet-stream' }
	});
	if (!response.ok) throw new Error(`Failed to download ${asset.name} (${response.status})`);
	const hash = crypto.createHash('sha256');
	for await (const chunk of response.body) hash.update(chunk);
	return hash.digest('hex');
}

function assetUrl(asset) {
	return `${asset.url}`;
}

async function buildFiles() {
	const assets = await fetchReleaseAssets();
	const required = ['darwin-arm64', 'darwin-amd64', 'linux-arm64', 'linux-amd64'];
	const entries = {};
	for (const target of required) {
		const asset = assets.get(`gitlane-${version}-${target}.tar.gz`);
		if (!asset) throw new Error(`Release asset gitlane-${version}-${target}.tar.gz is missing`);
		entries[target] = {
			id: asset.id,
			url: assetUrl(asset),
			sha256: await assetSha256(asset)
		};
	}

	const formula = `class Gitlane < Formula
  desc "Local web UI for a git commit graph with colored lanes and Monaco diffs"
  homepage "https://github.com/eightHundreds/gitlane"
  version "${version}"
  license "MIT"

  on_macos do
    if Hardware::CPU.arm?
      url "${entries['darwin-arm64'].url}",
          header: "Accept: application/octet-stream"
      sha256 "${entries['darwin-arm64'].sha256}"
    else
      url "${entries['darwin-amd64'].url}",
          header: "Accept: application/octet-stream"
      sha256 "${entries['darwin-amd64'].sha256}"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "${entries['linux-arm64'].url}",
          header: "Accept: application/octet-stream"
      sha256 "${entries['linux-arm64'].sha256}"
    else
      url "${entries['linux-amd64'].url}",
          header: "Accept: application/octet-stream"
      sha256 "${entries['linux-amd64'].sha256}"
    end
  end

  def install
    libexec.install Dir["*"]
    bin.install_symlink libexec/"bin/gitlane"
  end

  test do
    assert_match "Usage: gitlane", shell_output("#{bin}/gitlane --help")
  end
end
`;

	const cask = `cask "gitlane" do
  version "${version}"

  on_arm do
    sha256 "${entries['darwin-arm64'].sha256}"
    url "${entries['darwin-arm64'].url}",
        header: "Accept: application/octet-stream"
  end

  on_intel do
    sha256 "${entries['darwin-amd64'].sha256}"
    url "${entries['darwin-amd64'].url}",
        header: "Accept: application/octet-stream"
  end

  name "Gitlane"
  desc "Local web UI for a git commit graph"
  homepage "https://github.com/eightHundreds/gitlane"

  preflight_steps do
    move "gitlane-#{version}-darwin-*", "clean", source_glob: true
    run "/usr/bin/xattr", args: ["-cr", "{{staged_path}}/clean"]
  end

  binary "#{staged_path}/clean/bin/gitlane", target: "gitlane"
end
`;

	return [
		{ path: 'Formula/gitlane.rb', content: formula },
		{ path: 'Casks/gitlane.rb', content: cask }
	];
}

async function putFile(file) {
	const contentsUrl = api(`repos/${TAP_REPO}/contents/${file.path}`);
	const existing = await fetch(`${contentsUrl}?ref=${TAP_BRANCH}`, { headers: headers() });
	let sha;
	if (existing.ok) {
		const current = await existing.json();
		const content = Buffer.from(current.content, 'base64').toString('utf8');
		if (content === file.content) {
			console.log(`Unchanged ${file.path}`);
			return;
		}
		sha = current.sha;
	} else if (existing.status !== 404) {
		throw new Error(`Failed to read ${TAP_REPO}/${file.path} (${existing.status})`);
	}
	const response = await fetch(contentsUrl, {
		method: 'PUT',
		headers: { ...headers(), 'Content-Type': 'application/json' },
		body: JSON.stringify({
			message: `gitlane ${version}`,
			content: Buffer.from(file.content).toString('base64'),
			branch: TAP_BRANCH,
			...(sha ? { sha } : {})
		})
	});
	if (!response.ok) {
		throw new Error(`Failed to update ${TAP_REPO}/${file.path} (${response.status} ${await response.text()})`);
	}
	const result = await response.json();
	console.log(`Updated ${file.path}: ${result.commit?.html_url ?? 'ok'}`);
}

const files = await buildFiles();
if (dryRun || !token) {
	if (!dryRun) console.log('HOMEBREW_TAP_TOKEN is not set; skipping Homebrew tap update.');
	for (const file of files) {
		console.log(`--- ${file.path} ---`);
		console.log(file.content);
	}
	process.exit(0);
}

for (const file of files) await putFile(file);
