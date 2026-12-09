import { promises as fs } from 'node:fs';
import path from 'node:path';

const root = process.argv[2];
if (!root) throw new Error('Usage: patch-publisher.mjs <bundle-root>');

const file = path.join(root, 'publisher', 'server.mjs');
let source = await fs.readFile(file, 'utf8');

source = source.replace(
  'const PUBLISH_DIR = "/var/publish";',
  'const PUBLISH_DIR = process.env.PUBLISH_DIR ?? "/var/publish";',
);
source = source.replace(
  'const WORK_DIR = "/var/work";',
  'const WORK_DIR = process.env.WORK_DIR ?? "/var/work";',
);
source = source.replace(
  'const availableTargets = () => {',
  'const availableTargets = () => {\n  if (process.env.WEBSTUDIO_STATIC_ONLY === "true") return ["ssg:local"];',
);
source = source.replaceAll('const publicOrigin = `https://${publishDomain}`;', 'const publicOrigin = `http://${publishDomain}`;');
source = source.replaceAll('`https://${customDomain}`', '`http://${customDomain}`');
source = source.replaceAll('npm install', 'npm install --include=dev');

await fs.writeFile(file, source);
