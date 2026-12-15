import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { from as copyFrom } from 'pg-copy-streams';

const exec = promisify(execFile);

export async function temporary(task) {
  const dir = await mkdtemp(join(tmpdir(), 'subcontractor-arb-'));
  try {
    return await task(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function request(url, options = {}, attempts = 5, timeout = 45_000) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const result = await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
      if (result.ok) return result;
      await result.body?.cancel();
      lastError = new Error(`HTTP ${result.status} from ${new URL(url).hostname}`);
      if (![403, 408, 425, 429, 500, 502, 503, 504].includes(result.status)) throw lastError;
    } catch (error) {
      if (error === lastError) throw error;
      lastError = error;
    }
    if (attempt + 1 < attempts) await delay(Math.min(60_000, 3_000 * 2 ** attempt));
  }
  throw lastError;
}

export async function download(url, target) {
  const response = await request(url, {}, 5, 5 * 60_000);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(target));
}

export async function archiveEntries(path) {
  const { stdout } = await exec('unzip', ['-Z1', path]);
  return stdout.trim().split(/\r?\n/);
}

export async function readEntry(path, member, task) {
  const child = spawn('unzip', ['-p', path, member], { stdio: ['ignore', 'pipe', 'ignore'] });
  const exit = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`Could not read ${member} from ZIP (unzip exited ${code})`));
    });
  });
  const result = Promise.resolve().then(() => task(child.stdout));
  try {
    const [value] = await Promise.all([result, exit]);
    return value;
  } catch (error) {
    child.kill();
    throw error;
  }
}

function copyValue(value) {
  if (value === null || value === undefined) return '\\N';
  return String(value).replaceAll('\u0000', '').replaceAll('\\', '\\\\')
    .replaceAll('\t', '\\t').replaceAll('\r', '\\r').replaceAll('\n', '\\n');
}

export async function copyRows(client, table, rows) {
  async function* lines() {
    let buffer = '';
    for await (const row of rows) {
      buffer += row.map(copyValue).join('\t') + '\n';
      if (buffer.length >= 64 * 1024) {
        yield buffer;
        buffer = '';
      }
    }
    if (buffer) yield buffer;
  }
  await pipeline(Readable.from(lines()), client.query(copyFrom(`COPY ${table} FROM STDIN`)));
}
