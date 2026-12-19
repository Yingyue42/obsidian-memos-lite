import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const json = name => JSON.parse(readFileSync(name, 'utf8'));
const manifest = json('manifest.json');
const pkg = json('package.json');
const lock = json('package-lock.json');
const { version, id, minAppVersion } = manifest;

assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, 'Expected x.y.z');
assert.equal(id, 'obsidian-memos-lite');
for (const entry of [pkg, lock, lock.packages['']]) {
  assert.equal(entry.name, id);
  assert.equal(entry.version, version, 'Update package.json and package-lock.json together');
}
assert.ok(minAppVersion);
assert.equal(json('versions.json')[version], minAppVersion, 'Update versions.json');
if (process.env.GITHUB_REF_TYPE === 'tag') {
  assert.equal(process.env.GITHUB_REF_NAME, version, 'Tag must match manifest.json exactly');
}
console.log(version);
