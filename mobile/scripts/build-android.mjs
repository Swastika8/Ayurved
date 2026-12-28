import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const android = fileURLToPath(new URL('../android/', import.meta.url));
const options = { cwd: android, stdio: 'inherit' };
const result = process.platform === 'win32'
  ? spawnSync('gradlew.bat assembleDebug', { ...options, shell: true })
  : spawnSync('./gradlew', ['assembleDebug'], options);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
