#!/usr/bin/env node
// Publish this checkout as a new public GitHub repository.
// Usage: GH_TOKEN=... node scripts/publish-github.mjs [repo-name]
// The token is used only for the GitHub API call and the initial push; it is
// never written to git config or to disk.

import { execFileSync } from 'node:child_process';

const token = process.env.GH_TOKEN;
if (!token) {
  console.error('Set GH_TOKEN to a GitHub token with repo scope.');
  process.exit(1);
}

const repoName = process.argv[2] || 'figmapilot';
const api = 'https://api.github.com';

async function github(path, options = {}) {
  const response = await fetch(`${api}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'FigmaPilot-publisher',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!response.ok) {
    const error = new Error(data?.message || `GitHub API HTTP ${response.status}`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

const user = await github('/user');
const login = user.login;
console.log(`Authenticated as ${login}`);

let repo;
try {
  repo = await github(`/repos/${login}/${repoName}`);
  console.log(`Repository already exists: ${repo.html_url}`);
} catch (error) {
  if (error.status !== 404) throw error;
  repo = await github('/user/repos', {
    method: 'POST',
    body: JSON.stringify({
      name: repoName,
      description: 'FigmaPilot — an AI navigator for Figma Desktop. Figma plugin + local bridge + MCP server.',
      private: false,
      has_issues: true,
      has_wiki: false,
      auto_init: false,
    }),
  });
  console.log(`Created ${repo.html_url}`);
}

const cleanRemote = `https://github.com/${login}/${repoName}.git`;
try {
  execFileSync('git', ['remote', 'remove', 'origin'], { stdio: 'ignore' });
} catch {
  // No origin yet.
}
execFileSync('git', ['remote', 'add', 'origin', cleanRemote], { stdio: 'inherit' });

const authRemote = `https://x-access-token:${token}@github.com/${login}/${repoName}.git`;
try {
  execFileSync('git', ['push', '-u', authRemote, 'main'], { stdio: 'inherit' });
} finally {
  execFileSync('git', ['remote', 'set-url', 'origin', cleanRemote], { stdio: 'inherit' });
}

console.log('');
console.log(`Published: ${repo.html_url}`);
console.log('Token was not stored in .git/config.');
