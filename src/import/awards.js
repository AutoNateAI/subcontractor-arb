import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parse } from 'csv-parse';
import { calendarDate, calendarYears, classifyWork, isoDate, normalizeNaics, reportedCodes, supportedCodes } from '../catalog.js';
import { db, transaction } from '../db.js';
import { archiveEntries, copyRows, download, readEntry, request, temporary } from './io.js';

const api = 'https://api.usaspending.gov';
const filesOrigin = 'https://files.usaspending.gov';
const downloadLimit = 500_000;
const parallelExports = 3;
const day = 86_400_000;
const awardTypes = ['A', 'B', 'C', 'D'];
const requiredColumns = [
  'contract_award_unique_key', 'award_id_piid', 'award_base_action_date', 'award_type_code',
  'recipient_name', 'recipient_uei', 'recipient_duns', 'naics_code', 'total_obligated_amount',
  'prime_award_base_transaction_description', 'product_or_service_code',
];
const text = value => value?.trim() || null;
const money = value => /^-?\d+(\.\d+)?$/.test(value ?? '') ? value : null;

function officialUrl(value, origin, prefix) {
  const url = new URL(value, origin);
  if (url.origin !== origin || !url.pathname.startsWith(prefix)) {
    throw new Error('USAspending returned an unexpected download address.');
  }
  return url.href;
}

function recipientKey(row, uei) {
  if (uei) return `uei:${uei}`;
  const duns = text(row.recipient_duns);
  if (/^\d{9}$/.test(duns ?? '')) return `duns:${duns}`;
  const location = [row.recipient_name, row.recipient_country_code, row.recipient_state_code];
  const canonical = location.map(value => value?.trim().replace(/\s+/g, ' ').toUpperCase());
  return 'name:' + createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 32);
}

export function parseAward(row, year, through) {
  const date = isoDate(row.award_base_action_date);
  const naics = normalizeNaics(row.naics_code);
  if (!date || !text(row.contract_award_unique_key) || !text(row.award_id_piid) || !text(row.recipient_name)) {
    throw new Error('An award is missing its unique key, PIID, recipient name or base date.');
  }
  if (!date.startsWith(`${year}-`) || date > through || !supportedCodes.has(naics) ||
      !awardTypes.includes(row.award_type_code)) return null;
  const uei = /^[A-Z0-9]{12}$/.test(row.recipient_uei) ? row.recipient_uei : null;
  const description = text(row.prime_award_base_transaction_description);
  const psc = text(row.product_or_service_code);
  const pscDescription = text(row.product_or_service_code_description);
  return [
    row.contract_award_unique_key, recipientKey(row, uei), row.award_id_piid, uei,
    text(row.recipient_name), text(row.recipient_city_name), text(row.recipient_state_code),
    text(row.recipient_country_code), date, isoDate(row.award_latest_action_date),
    isoDate(row.period_of_performance_current_end_date), naics, row.naics_code, psc,
    pscDescription, text(row.awarding_agency_name), description, money(row.total_obligated_amount),
    money(row.potential_total_value_of_award), classifyWork(description, psc, pscDescription),
  ];
}

async function* awardRows(input, year, through) {
  const parser = parse({
    bom: true,
    columns: header => {
      if (requiredColumns.some(column => !header.includes(column))) {
        throw new Error('USAspending award export is missing required columns.');
      }
      return header;
    },
    skip_empty_lines: true,
  });
  input.on('error', error => parser.destroy(error));
  input.pipe(parser);
  for await (const row of parser) {
    const award = parseAward(row, year, through);
    if (award) yield award;
  }
}

export async function importAwards(path, year, through, sourceFile) {
  const summaries = (await archiveEntries(path)).filter(name => /^Contracts?_PrimeAwardSummaries_.*\.csv$/i.test(name));
  if (!summaries.length) throw new Error('The export does not contain a contract award summary.');
  return transaction(async client => {
    await client.query('CREATE TEMP TABLE award_stage (LIKE awards INCLUDING DEFAULTS) ON COMMIT DROP');
    for (const entry of summaries) {
      await readEntry(path, entry, input => copyRows(client, 'award_stage', awardRows(input, year, through)));
    }
    const { rows: [{ count }] } = await client.query('SELECT count(DISTINCT award_key)::int AS count FROM award_stage');
    if (!count) throw new Error(`No matching contracts found in the ${year} export.`);
    await client.query('SELECT pg_advisory_xact_lock(417803)');
    await client.query('DELETE FROM awards WHERE award_date >= make_date($1, 1, 1) AND award_date < make_date($1 + 1, 1, 1)', [year]);
    await client.query('DELETE FROM awards USING award_stage WHERE awards.award_key = award_stage.award_key');
    await client.query(`
      INSERT INTO awards SELECT DISTINCT ON (award_key) * FROM award_stage
      ORDER BY award_key, latest_action_date DESC NULLS LAST, award_date DESC
    `);
    await client.query(`
      INSERT INTO award_imports (calendar_year, through_date, row_count, source_file)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (calendar_year) DO UPDATE SET through_date = EXCLUDED.through_date,
        row_count = EXCLUDED.row_count, source_file = EXCLUDED.source_file, imported_at = now()
    `, [year, through, count, sourceFile]);
    return count;
  });
}

async function queue(through) {
  const response = await request(api + '/api/v2/download/awards/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filters: {
        award_type_codes: awardTypes,
        naics_codes: { require: reportedCodes },
        time_period: [{ start_date: through.slice(0, 4) + '-01-01', end_date: through, date_type: 'date_signed' }],
      },
      limit: downloadLimit,
    }),
  });
  return response.json();
}

async function queuedExport(year, through) {
  const dir = new URL('../../var/', import.meta.url);
  await mkdir(dir, { recursive: true });
  const filename = new URL(`usaspending-${year}.json`, dir);
  let pending;
  try {
    pending = JSON.parse(await readFile(filename, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  if (!pending || pending.through !== through || Date.now() - pending.queuedAt > day) {
    pending = { through, queuedAt: Date.now(), job: await queue(through) };
    const draft = new URL(`usaspending-${year}.tmp`, dir);
    await writeFile(draft, JSON.stringify(pending), { mode: 0o600 });
    await rename(draft, filename);
  }
  return { filename, job: pending.job };
}

async function ready(job, filename) {
  const statusUrl = officialUrl(job.status_url, api, '/api/v2/download/status');
  const expires = Date.now() + 30 * 60_000;
  while (Date.now() < expires) {
    const info = await (await request(statusUrl)).json();
    if (info.status === 'finished') {
      if (Number(info.total_rows) >= downloadLimit) throw new Error('USAspending export reached its row limit.');
      return officialUrl(info.file_url ?? job.file_url, filesOrigin, '/generated_downloads/');
    }
    if (info.status === 'failed') {
      await rm(filename, { force: true });
      throw new Error('USAspending could not generate the export. Rerun sync to request a new one.');
    }
    if (!['running', 'ready'].includes(info.status)) {
      throw new Error(`USAspending export status: ${String(info.status)}`);
    }
    await delay(15_000);
  }
  throw new Error('USAspending export has not finished. Rerun sync to resume the download.');
}

export function needsAwardRefresh(record, year, now = new Date()) {
  const currentYear = now.getFullYear();
  const through = year === currentYear ? calendarDate(now) : `${year}-12-31`;
  if (record?.through_date !== through) return true;
  if (year !== currentYear - 1) return false;
  const finalCatchup = new Date(currentYear, 0, 121).getTime();
  const importedAt = new Date(record.imported_at).getTime();
  return importedAt < finalCatchup && (now - importedAt >= 7 * day || +now >= finalCatchup);
}

export async function syncAwards({ year, refresh = false } = {}) {
  const years = year ? [year] : calendarYears();
  const now = new Date();
  const today = calendarDate(now);
  const imported = new Map((await db.query('SELECT calendar_year, through_date, imported_at FROM award_imports'))
    .rows.map(row => [row.calendar_year, row]));
  const outstanding = years.filter(value => refresh || needsAwardRefresh(imported.get(value), value, now));
  const failed = [];
  async function syncNextYear() {
    while (outstanding.length) {
      const value = outstanding.shift();
      const through = value === now.getFullYear() ? today : `${value}-12-31`;
      try {
        const { filename, job } = await queuedExport(value, through);
        console.log(`${value}: waiting for USAspending export`);
        const url = await ready(job, filename);
        const count = await temporary(async dir => {
          const path = join(dir, 'awards.zip');
          await download(url, path);
          return importAwards(path, value, through, new URL(url).pathname.split('/').at(-1));
        });
        await rm(filename, { force: true });
        console.log(`${value}: imported ${count.toLocaleString()} awards through ${through}`);
      } catch (error) {
        failed.push(value);
        console.error(`${value}: ${error.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(parallelExports, outstanding.length) }, syncNextYear));
  if (failed.length) throw new Error(`Award sync incomplete for ${failed.sort((a, b) => b - a).join(', ')}. Rerun sync to retry.`);
}
