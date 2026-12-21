// Starts the Firebase Emulator Suite for the local demo project, persisting
// Auth/Firestore data in .emulator-data so the Super Admin login and other
// records survive emulator restarts.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, '.emulator-data');
const metadataFile = path.join(dataDir, 'firebase-export-metadata.json');

const args = [
  'emulators:start',
  '--project',
  'demo-lumina-2k26',
  ...process.argv.slice(2),
];

if (fs.existsSync(metadataFile)) {
  args.push('--import', dataDir);
} else {
  console.log('[emulators] No saved emulator data found yet; starting with an empty database.');
}
args.push('--export-on-exit', dataDir);

// Prefer the globally installed Firebase CLI when present (matches the
// emulator versions already cached locally), otherwise use the local copy.
const cliCandidates = [];
if (process.env.APPDATA) {
  cliCandidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js'));
}
cliCandidates.push(path.join(root, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js'));
const cli = cliCandidates.find((candidate) => fs.existsSync(candidate));
if (!cli) {
  console.error('[emulators] Firebase CLI not found. Run "npm install" first.');
  process.exit(1);
}

const child = spawn(process.execPath, [cli, ...args], { cwd: root, stdio: 'inherit' });
child.on('error', (err) => {
  console.error('[emulators] Failed to start Firebase Emulator Suite:', err.message);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 0;
});
