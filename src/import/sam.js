import { createReadStream, createWriteStream } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { parse } from 'csv-parse';
import { isoDate } from '../catalog.js';
import { db, transaction } from '../db.js';
import { archiveEntries, copyRows, download, readEntry, request, temporary } from './io.js';

const publicSite = 'https://sam.gov/api/prod/fileextractservices/v1/api';
const publicDomain = 'Entity Registration/Public V2';
const filenamePattern = /^SAM_PUBLIC_(?:UTF-8_)?MONTHLY_V2_(\d{8})\.(?:zip|dat)$/i;
const ueiPattern = /^[A-Z0-9]{12}$/;
const compactDate = value => isoDate(value?.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'));

export function parseSamRecord(line, snapshot) {
  const fields = line.split('|', 35);
  if (fields.length < 35 || !ueiPattern.test(fields[0]) || !fields[11]?.trim()) {
    throw new Error('Unexpected record in the SAM public V2 layout.');
  }
  return [fields[0], fields[11].trim(), compactDate(fields[24]), compactDate(fields[7]),
    fields[28]?.trim() || null, snapshot];
}

async function* samRows(input, snapshot) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  let expected;
  let count = 0;
  let ended = false;
  for await (const line of lines) {
    if (!line.trim()) continue;
    if (expected === undefined) {
      const header = /^\uFEFF?BOF PUBLIC V2 \d+ (\d{8}) (\d+) \d+\s*$/.exec(line);
      if (!header || compactDate(header[1]) !== snapshot) throw new Error('Expected a dated SAM public V2 extract.');
      expected = Number(header[2]);
      continue;
    }
    if (/^EOF(?:\s|$)/.test(line)) {
      ended = true;
      break;
    }
    count++;
    yield parseSamRecord(line, snapshot);
  }
  if (!ended || count !== expected) {
    throw new Error(`Incomplete SAM extract: read ${count} of ${expected ?? 0} records.`);
  }
}

async function readSam(path, dir, task) {
  if (path.toLowerCase().endsWith('.dat')) return task(createReadStream(path));
  const entries = await archiveEntries(path);
  const dat = entries.find(name => filenamePattern.test(name) && /\.dat$/i.test(name));
  if (dat) return readEntry(path, dat, task);
  const nested = entries.find(name => filenamePattern.test(name) && /\.zip$/i.test(name));
  if (!nested) throw new Error('The ZIP has no SAM public V2 data member.');
  const inner = join(dir, nested);
  await readEntry(path, nested, stream => pipeline(stream, createWriteStream(inner)));
  const member = (await archiveEntries(inner)).find(name => filenamePattern.test(name) && /\.dat$/i.test(name));
  if (!member) throw new Error('The inner SAM ZIP has no .dat member.');
  return readEntry(inner, member, task);
}

async function latestPublicFile() {
  const params = new URLSearchParams({ domain: publicDomain, privacy: 'Public' });
  const response = await request(`${publicSite}/listfiles?${params}`);
  const listing = await response.json();
  const file = listing._embedded?.customS3ObjectSummaryList
    ?.map(item => item.displayKey)
    .filter(name => /^SAM_PUBLIC_UTF-8_MONTHLY_V2_\d{8}\.zip$/i.test(name))
    .sort().at(-1);
  if (!file) throw new Error('SAM.gov has no public UTF-8 monthly V2 extract in its current listing.');
  const path = publicDomain.split('/').map(encodeURIComponent).join('/');
  return { file, url: `${publicSite}/download/${path}/${file}?privacy=Public` };
}

export async function syncSam(localFile) {
  let remote;
  let file;
  if (localFile) {
    file = basename(localFile);
  } else {
    remote = await latestPublicFile();
    file = remote.file;
    if (process.env.SAM_API_KEY) {
      const params = new URLSearchParams({ api_key: process.env.SAM_API_KEY, fileName: file });
      remote.url = `https://api.sam.gov/data-services/v1/extracts?${params}`;
    }
  }
  const snapshot = compactDate(filenamePattern.exec(file)?.[1]);
  if (!snapshot) throw new Error('Use the original SAM public monthly V2 ZIP or .dat filename.');
  if ((await db.query('SELECT 1 FROM sam_imports WHERE snapshot_date = $1', [snapshot])).rowCount) {
    console.log(`SAM ${snapshot}: already imported`);
    return;
  }
  const count = await temporary(async dir => {
    const path = localFile ? resolve(localFile) : join(dir, file);
    if (remote) await download(remote.url, path);
    return transaction(async client => {
      await client.query('CREATE TEMP TABLE sam_stage (LIKE sam_entities) ON COMMIT DROP');
      await readSam(path, dir, input => copyRows(client, 'sam_stage', samRows(input, snapshot)));
      const { rowCount } = await client.query(`
        INSERT INTO sam_entities SELECT DISTINCT ON (uei) * FROM sam_stage
        ORDER BY uei, start_date NULLS LAST, registration_date NULLS LAST, legal_name
        ON CONFLICT (uei) DO UPDATE SET legal_name = EXCLUDED.legal_name,
          start_date = COALESCE(EXCLUDED.start_date, sam_entities.start_date),
          registration_date = COALESCE(EXCLUDED.registration_date, sam_entities.registration_date),
          incorporation_region = EXCLUDED.incorporation_region, snapshot_date = EXCLUDED.snapshot_date
        WHERE sam_entities.snapshot_date <= EXCLUDED.snapshot_date
      `);
      const { rows: [{ count: recordCount }] } = await client.query('SELECT count(*)::int AS count FROM sam_stage');
      await client.query('INSERT INTO sam_imports (snapshot_date, row_count) VALUES ($1, $2)', [snapshot, recordCount]);
      return rowCount;
    });
  });
  console.log(`SAM ${snapshot}: updated ${count.toLocaleString()} entities`);
}

export async function importFormations(path) {
  const input = createReadStream(path);
  const parser = parse({ bom: true, columns: true, skip_empty_lines: true, trim: true });
  input.on('error', error => parser.destroy(error));
  input.pipe(parser);
  return transaction(async client => {
    let count = 0;
    for await (const { uei, formation_date: date, registry_url: source } of parser) {
      const url = URL.parse(source ?? '');
      if (!ueiPattern.test(uei) || !isoDate(date) || url?.protocol !== 'https:' || url.username || url.password) {
        throw new Error('Each formation row needs a UEI, YYYY-MM-DD formation date and HTTPS registry URL.');
      }
      await client.query(`
        INSERT INTO formations (uei, formation_date, registry_url) VALUES ($1, $2, $3)
        ON CONFLICT (uei) DO UPDATE SET formation_date = EXCLUDED.formation_date, registry_url = EXCLUDED.registry_url
      `, [uei, date, url.href]);
      count++;
    }
    console.log(`Imported ${count} registry formation records`);
  });
}
