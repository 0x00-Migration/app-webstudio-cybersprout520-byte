import path from 'node:path';
import { bundleDir, dataDir, ensureSecrets, extractBundle } from './assets.js';
import { startServices, stopServices } from './services.js';

const basePort = 3600 + (process.pid % 1000);
export const runtimePorts = {
  postgres: basePort,
  postgrest: basePort + 1,
  minio: basePort + 2,
  builder: basePort + 3,
  publisher: basePort + 4,
  publisherProxy: basePort + 5,
};

let state = null;
let startup = null;

export async function startRuntime() {
  if (state) return state;
  if (startup) return startup;
  startup = (async () => {
    await extractBundle();
    const secrets = await ensureSecrets();
    state = await startServices(bundleDir, dataDir, secrets, runtimePorts);
    return { ...runtimePorts, bundleDir, dataDir };
  })().catch((error) => {
    startup = null;
    throw error;
  });
  return startup;
}

export async function stopRuntime() {
  startup = null;
  const current = state;
  state = null;
  await stopServices(current);
}

export function runtimePaths() {
  return { bundleDir, dataDir, secrets: path.join(dataDir, 'secrets.json') };
}
