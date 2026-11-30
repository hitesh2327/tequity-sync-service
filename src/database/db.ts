import { Pool, PoolConfig } from 'pg';
import dns from 'dns';
import fs from 'fs';
import path from 'path';
import { config } from '../core/config';

let pool: Pool;

async function createPool(): Promise<Pool> {
  const url = new URL(config.databaseUrl);
  const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';

  let host = url.hostname;
  if (!isLocal) {
    try {
      const resolver = new dns.promises.Resolver();
      resolver.setServers(['8.8.8.8', '1.1.1.1']);
      const addresses = await resolver.resolve4(url.hostname);
      if (addresses.length > 0) {
        host = addresses[0];
      }
    } catch {
      // fallback to original hostname
    }
  }

  const poolConfig: PoolConfig = {
    host,
    port: url.port ? parseInt(url.port, 10) : 5432,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, ''),
    ssl: isLocal ? false : {
      servername: url.hostname,
      rejectUnauthorized: false
    },
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  };

  return new Pool(poolConfig);
}

export async function getDb(): Promise<Pool> {
  if (!pool) {
    pool = await createPool();
  }
  return pool;
}

export async function initDb(): Promise<void> {
  const db = await getDb();
  const schemaPath = path.join(__dirname, 'schema.sql');
  const ddl = fs.readFileSync(schemaPath, 'utf8');
  await db.query(ddl);
}

export async function closeDb(): Promise<void> {
  if (pool) {
    await pool.end();
  }
}
