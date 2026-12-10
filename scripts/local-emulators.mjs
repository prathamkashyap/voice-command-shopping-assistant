import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, unlink, writeFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const commands = {
  integration: 'node --test test/llm-integration.test.js test/firebase-sync-integration.test.js',
  all: 'node --test test/llm-integration.test.js test/firebase-sync-integration.test.js && npm run test:browser'
};
const mode = process.argv[2];
if (mode !== 'start' && !Object.hasOwn(commands, mode)) {
  throw new Error('Expected emulator mode start, integration, or all.');
}

const host = '127.0.0.1';
const project = 'demo-voice-shopping';
const functionsPort = Number(process.env.SHOPPING_FUNCTIONS_PORT ?? 5001);
if (!Number.isInteger(functionsPort) || functionsPort < 1024 || functionsPort > 65535) {
  throw new Error('SHOPPING_FUNCTIONS_PORT must be an integer from 1024 to 65535.');
}
const config = JSON.parse(await readFile(join(root, 'firebase.json'), 'utf8'));
config.emulators = {
  auth: { host, port: 9099 },
  firestore: { host, port: 8080, websocketPort: 9150 },
  functions: { host, port: functionsPort },
  hosting: { host, port: 5055 },
  ui: { enabled: false }
};
const csp = config.hosting.headers.flatMap(entry => entry.headers)
  .find(header => header.key === 'Content-Security-Policy');
csp.value = csp.value.replace(/(connect-src [^;]+)/, '$1 http://127.0.0.1:9099 http://127.0.0.1:8080 http://localhost:9099 http://localhost:8080');

async function resolveFunctionsNodeBin() {
  const override = process.env.SHOPPING_FUNCTIONS_NODE_BIN;
  if (override && existsSync(override)) {
    return override;
  }

  let requestedMajor = '20';
  try {
    const fnPkg = JSON.parse(await readFile(join(root, 'functions/package.json'), 'utf8'));
    const match = String(fnPkg?.engines?.node || '').match(/(\d+)/);
    if (match) requestedMajor = match[1];
  } catch {
    // Keep default major version 20.
  }

  const currentMajor = process.versions.node.split('.')[0];
  if (currentMajor === requestedMajor) {
    return process.execPath;
  }

  const candidates = [
    `/opt/homebrew/opt/node@${requestedMajor}/bin/node`,
    `/usr/local/opt/node@${requestedMajor}/bin/node`
  ];
  try {
    const nvmDir = join(homedir(), '.nvm/versions/node');
    const versions = (await readdir(nvmDir))
      .filter(name => name.startsWith(`v${requestedMajor}.`))
      .sort()
      .reverse();
    for (const version of versions) {
      candidates.push(join(nvmDir, version, 'bin/node'));
    }
  } catch {
    // Ignore missing nvm directory.
  }

  return candidates.find(candidate => existsSync(candidate)) || process.execPath;
}

const firebaseNodeBin = await resolveFunctionsNodeBin();
const firebaseNodeDir = dirname(firebaseNodeBin);
const childPath = firebaseNodeBin !== process.execPath
  ? `${firebaseNodeDir}${delimiter}${process.env.PATH || ''}`
  : process.env.PATH;

const configDir = await mkdtemp(join(tmpdir(), 'voice-shopping-firebase-'));
const configPath = join(root, `.firebase-emulator-${process.pid}.json`);
const emulatorsPath = process.env.FIREBASE_EMULATORS_PATH || join(root, 'node_modules/.cache/firebase/emulators');
await mkdir(emulatorsPath, { recursive: true });
await writeFile(configPath, JSON.stringify(config), { flag: 'wx' });
try {
  const args = [
    join(root, 'node_modules/firebase-tools/lib/bin/firebase.js'),
    mode === 'start' ? 'emulators:start' : 'emulators:exec',
    '--config', configPath, '--project', project, '--only', 'auth,firestore,functions,hosting',
    ...(mode === 'start' ? [] : [commands[mode]])
  ];
  const child = spawn(firebaseNodeBin, args, {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      PATH: childPath,
      XDG_CONFIG_HOME: configDir,
      FIREBASE_EMULATORS_PATH: emulatorsPath,
      CI: 'true',
      SHOPPING_DEMO_INTEGRATION: '1'
    }
  });
  const stop = signal => child.kill(signal);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    process.exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve(code ?? (signal === 'SIGINT' ? 130 : 1)));
    });
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
} finally {
  await unlink(configPath);
  await rm(configDir, { recursive: true, force: true });
}
