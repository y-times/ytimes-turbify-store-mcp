// Builds the Claude Desktop extension: build/ytimes-turbify-store-mcp-<version>.mcpb (manifest + bundled server, no node_modules needed).
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
if (manifest.version !== pkg.version) throw new Error(`manifest.json version ${manifest.version} differs from package.json ${pkg.version}`);

const stage = join(root, 'build', 'mcpb');
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, 'dist'), { recursive: true });
execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
cpSync(join(root, 'dist', 'index.js'), join(stage, 'dist', 'index.js'));
writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
for (const f of ['README.md', 'LICENSE']) if (existsSync(join(root, f))) cpSync(join(root, f), join(stage, f));
writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: pkg.name, version: pkg.version, type: 'module', private: true }, null, 2) + '\n');

const out = join(root, 'build', `${pkg.name}-${pkg.version}.mcpb`);
const bin = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'mcpb.cmd' : 'mcpb');
execFileSync(bin, ['validate', join(stage, 'manifest.json')], { stdio: 'inherit', shell: process.platform === 'win32' });
execFileSync(bin, ['pack', stage, out], { stdio: 'inherit', shell: process.platform === 'win32' });
console.log(`\nBuilt ${out}`);
