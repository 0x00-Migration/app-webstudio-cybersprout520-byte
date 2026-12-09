import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { run, spawnLogged, stopChild, waitForExit, waitForHttp, waitForPort } from './process.js';

function libraryPath(bundleDir) {
  return [path.join(bundleDir, 'runtime', 'lib'), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
}

function anonToken(secret) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ role: 'anon' })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

async function startPostgres(bundleDir, dataDir, port) {
  const root = path.join(bundleDir, 'postgres');
  const bin = path.join(root, 'bin');
  const pgData = path.join(dataDir, 'postgres-data');
  const socketDir = path.join(dataDir, 'postgres-socket');
  const sharedDir = '/tmp/acde-pg17-share-dir';
  await fs.mkdir(socketDir, { recursive: true });
  await fs.rm(sharedDir, { recursive: true, force: true });
  await fs.symlink(path.join(root, 'share'), sharedDir, 'dir');
  const env = { ...process.env, LD_LIBRARY_PATH: libraryPath(bundleDir) };
  if (!await fs.access(path.join(pgData, 'PG_VERSION')).then(() => true, () => false)) {
    await run(path.join(bin, 'initdb'), ['-D', pgData, '-L', path.join(root, 'share'), '--auth=trust', '--username=postgres', '--encoding=UTF8'], { env });
  }
  await run(path.join(bin, 'pg_ctl'), [
    '-D', pgData,
    '-l', path.join(dataDir, 'postgres.log'),
    '-o', `-p ${port} -h 127.0.0.1 -k ${socketDir}`,
    '-w', '-t', '30', 'start',
  ], { env });
  await waitForPort(port);
  return { root, bin, data: pgData, env };
}

async function prepareDatabase(postgres, dataDir, bundleDir, port) {
  const psql = path.join(postgres.bin, 'psql');
  const base = ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'];
  const exists = execFileSync(psql, [...base, '-tAc', "SELECT 1 FROM pg_database WHERE datname = 'webstudio'"], {
    encoding: 'utf8',
    env: postgres.env,
  }).trim();
  if (!exists) {
    execFileSync(path.join(postgres.bin, 'createdb'), ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', 'webstudio'], { stdio: 'inherit', env: postgres.env });
  }
  const sql = `
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE EXTENSION IF NOT EXISTS "uuid-ossp" SCHEMA extensions;
    ALTER DATABASE webstudio SET search_path TO "$user", public, extensions;
    DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF; END $$;
    GRANT USAGE ON SCHEMA public TO anon;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO anon;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon;
  `;
  execFileSync(psql, [...base, '-d', 'webstudio', '-c', sql], { stdio: 'inherit', env: postgres.env });
  const migrations = path.join(bundleDir, 'builder', 'prisma', 'migrations');
  const names = (await fs.readdir(migrations)).filter((name) => /^\d{14}_/.test(name)).sort();
  execFileSync(psql, [...base, '-d', 'webstudio', '-c', 'CREATE TABLE IF NOT EXISTS webstudio_schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());'], { stdio: 'inherit', env: postgres.env });
  const applied = new Set(execFileSync(psql, [...base, '-d', 'webstudio', '-tAc', 'SELECT name FROM webstudio_schema_migrations'], {
    encoding: 'utf8',
    env: postgres.env,
  }).split('\n').map((line) => line.trim()).filter(Boolean));
  for (const name of names) {
    if (applied.has(name)) continue;
    const file = path.join(migrations, name, 'migration.sql');
    if (!await fs.access(file).then(() => true, () => false)) continue;
    console.log(`[webstudio] applying migration ${name}`);
    execFileSync(psql, [...base, '-d', 'webstudio', '-f', file], { stdio: 'inherit', env: postgres.env });
    execFileSync(psql, [...base, '-d', 'webstudio', '-c', `INSERT INTO webstudio_schema_migrations(name) VALUES ('${name.replaceAll("'", "''")}')`], { stdio: 'inherit', env: postgres.env });
  }
  execFileSync(psql, [...base, '-d', 'webstudio', '-c', 'GRANT ALL ON ALL TABLES IN SCHEMA public TO anon; GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon;'], { stdio: 'inherit', env: postgres.env });
}

async function startStorage(bundleDir, dataDir, secrets, port) {
  const root = path.join(bundleDir, 'silo');
  const storageDir = path.join(dataDir, 'minio-data');
  const configDir = path.join(dataDir, 'mcli-config');
  await fs.mkdir(storageDir, { recursive: true });
  await fs.mkdir(configDir, { recursive: true });
  const env = {
    ...process.env,
    LD_LIBRARY_PATH: libraryPath(bundleDir),
    MINIO_ROOT_USER: secrets.minioUser,
    MINIO_ROOT_PASSWORD: secrets.minioPassword,
    MC_CONFIG_DIR: configDir,
  };
  const child = spawnLogged(path.join(root, 'silo'), ['server', storageDir, '--address', `127.0.0.1:${port}`], { env });
  child.on('exit', (code, signal) => console.log(`[webstudio] storage exited with code ${code ?? signal}`));
  await waitForPort(port, 120_000);
  const mcli = path.join(root, 'mcli');
  run(mcli, ['alias', 'set', 'local', `http://127.0.0.1:${port}`, secrets.minioUser, secrets.minioPassword], { env });
  run(mcli, ['mb', '--ignore-existing', 'local/webstudio-assets'], { env });
  run(mcli, ['anonymous', 'set', 'download', 'local/webstudio-assets'], { env });
  return child;
}

function appEnvironment(bundleDir, dataDir, secrets, ports) {
  const databaseUrl = `postgresql://postgres@127.0.0.1:${ports.postgres}/webstudio`;
  return {
    ...process.env,
    PATH: [path.join(bundleDir, 'runtime', 'bin'), process.env.PATH].filter(Boolean).join(path.delimiter),
    LD_LIBRARY_PATH: libraryPath(bundleDir),
    NODE_ENV: 'production',
    TZ: 'UTC',
    PORT: String(ports.builder),
    POSTGREST_URL: `http://127.0.0.1:${ports.postgrest}`,
    POSTGREST_API_KEY: anonToken(secrets.postgrestSecret),
    DATABASE_URL: databaseUrl,
    DIRECT_URL: databaseUrl,
    AUTH_SECRET: secrets.authSecret,
    DEV_LOGIN: 'true',
    DEV_LOGIN_EMAIL: 'admin@example.com',
    DEPLOYMENT_ENVIRONMENT: 'development',
    DEPLOYMENT_URL: 'http://acde.local',
    ALLOW_INSECURE_COOKIES: 'true',
    AUTH_WS_CLIENT_ID: 'self-hosted',
    AUTH_WS_CLIENT_SECRET: secrets.wsClientSecret,
    PGRST_JWT_SECRET: secrets.postgrestSecret,
    PUBLISHER_HOST: 'acde.local',
    S3_ENDPOINT: `http://127.0.0.1:${ports.minio}`,
    S3_REGION: 'us-east-1',
    S3_ACCESS_KEY_ID: secrets.minioUser,
    S3_SECRET_ACCESS_KEY: secrets.minioPassword,
    S3_BUCKET: 'webstudio-assets',
    TRPC_SERVER_API_TOKEN: secrets.trpcToken,
    SELF_HOSTED_PUBLISHER_URL: `http://127.0.0.1:${ports.publisher}`,
    FEATURE_FLAGS: '*',
    USER_PLAN: 'Pro',
    MAX_ASSETS_PER_PROJECT: '50',
    BACKUP_RETENTION: '5',
    NPM_CONFIG_CACHE: path.join(dataDir, 'npm-cache'),
  };
}

export async function startServices(bundleDir, dataDir, secrets, ports) {
  const postgres = await startPostgres(bundleDir, dataDir, ports.postgres);
  await prepareDatabase(postgres, dataDir, bundleDir, ports.postgres);
  const postgrest = spawnLogged(path.join(bundleDir, 'postgrest', 'postgrest'), [], {
    env: {
      ...process.env,
      LD_LIBRARY_PATH: libraryPath(bundleDir),
      PGRST_DB_URI: `postgresql://postgres@127.0.0.1:${ports.postgres}/webstudio`,
      PGRST_DB_ANON_ROLE: 'anon',
      PGRST_JWT_SECRET: secrets.postgrestSecret,
      PGRST_DB_SCHEMAS: 'public',
      PGRST_SERVER_PORT: String(ports.postgrest),
    },
  });
  await waitForPort(ports.postgrest);
  const minio = await startStorage(bundleDir, dataDir, secrets, ports.minio);
  const env = appEnvironment(bundleDir, dataDir, secrets, ports);
  const node = path.join(bundleDir, 'runtime', 'bin', 'node');
  const builder = spawnLogged(node, ['server.js'], { cwd: path.join(bundleDir, 'builder'), env });
  await waitForHttp(`http://127.0.0.1:${ports.builder}/health`);
  const publisher = spawnLogged(node, ['server.mjs'], {
    cwd: path.join(bundleDir, 'publisher'),
    env: {
      ...env,
      PORT: String(ports.publisher),
      PROXY_PORT: String(ports.publisherProxy),
      BUILDER_INTERNAL_URL: `http://127.0.0.1:${ports.builder}`,
      PUBLISH_DIR: path.join(dataDir, 'publish'),
      WORK_DIR: path.join(dataDir, 'work'),
      WEBSTUDIO_STATIC_ONLY: 'true',
    },
  });
  await waitForPort(ports.publisher);
  await waitForPort(ports.publisherProxy);
  return { postgres, postgrest, minio, builder, publisher };
}

export async function stopServices(state) {
  if (!state) return;
  for (const child of [state.publisher, state.builder, state.minio, state.postgrest]) stopChild(child);
  for (const child of [state.publisher, state.builder, state.minio, state.postgrest]) await waitForExit(child);
  if (state.postgres?.bin && state.postgres?.data) {
    try {
      await run(path.join(state.postgres.bin, 'pg_ctl'), ['-D', state.postgres.data, '-m', 'fast', '-w', 'stop'], {
        env: state.postgres.env,
      });
    } catch {}
  }
}
