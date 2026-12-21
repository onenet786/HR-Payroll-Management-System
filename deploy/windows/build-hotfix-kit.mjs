// Builds a Windows hotfix kit: the web app (dist), server.cjs and every server module, the Apply-Hotfix scripts and
// the tools, zipped as deploy/windows/dist/HRPayroll-Hotfix-<version>.zip. Apply-Hotfix copies only files that differ,
// so one kit brings any earlier install up to date (no database changes; use the full package for those).
// Usage: npm run build && node deploy/windows/build-hotfix-kit.mjs <version> "<change 1>" "<change 2>" ...
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const [version, ...changes] = process.argv.slice(2);
if (!version || !/^[0-9][0-9A-Za-z.-]+$/.test(version)) { console.error('Usage: node deploy/windows/build-hotfix-kit.mjs <version> "<change>" ...'); process.exit(1); }
const dist = path.join(root, 'dist', 'index.html');
if (!fs.existsSync(dist)) { console.error('Run npm run build first.'); process.exit(1); }

const out = path.join(root, 'deploy', 'windows', 'dist', `HRPayroll-Hotfix-${version}`);
const zip = `${out}.zip`;
if (fs.existsSync(zip)) { console.error(`${zip} already exists; use a new version.`); process.exit(1); }
fs.rmSync(out, { recursive: true, force: true });

const copy = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };
const app = path.join(out, 'app');
fs.cpSync(path.join(root, 'dist'), path.join(app, 'dist'), { recursive: true });
copy(path.join(root, 'server.cjs'), path.join(app, 'server.cjs'));
const serverFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return serverFiles(full);
  return /\.cjs$/.test(entry.name) && !/\.(test|integration)\.cjs$/.test(entry.name) ? [full] : [];
});
for (const file of serverFiles(path.join(root, 'server'))) copy(file, path.join(app, path.relative(root, file)));
copy(path.join(root, 'deploy/windows/setup/Enable-Https.ps1'), path.join(out, 'tools', 'Enable-Https.ps1'));

const hotfixDir = path.join(root, 'deploy/windows/hotfix');
const ps1 = fs.readFileSync(path.join(hotfixDir, 'Apply-Hotfix.ps1'), 'utf8').replaceAll('__VERSION__', version);
if (/[^\x00-\x7F]/.test(ps1)) { console.error('Apply-Hotfix.ps1 must stay ASCII (Windows PowerShell 5.1).'); process.exit(1); }
fs.writeFileSync(path.join(out, 'Apply-Hotfix.ps1'), ps1);
fs.copyFileSync(path.join(hotfixDir, 'Apply-Hotfix.cmd'), path.join(out, 'Apply-Hotfix.cmd'));
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
fs.writeFileSync(path.join(out, 'CHANGES.txt'), [
  `HR & Payroll hotfix ${version} (code ${commit})`,
  '',
  'Use: extract the zip, right-click Apply-Hotfix.cmd -> Run as administrator, then press Ctrl+F5 in the browser.',
  'Changed files are replaced (old copies kept as <file>.before-hotfix-<date-time>); if the app does not start,',
  'everything is put back automatically.',
  '',
  ...(changes.length ? ['Changes:', ...changes.map(item => `  - ${item}`)] : []),
  '',
].join('\r\n'));

execFileSync('powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -Path '${out}\\*' -DestinationPath '${zip}' -Force`], { stdio: 'inherit' });
console.log(`${zip} (${(fs.statSync(zip).size / 1048576).toFixed(1)} MB)`);
