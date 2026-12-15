import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyWork, isoDate } from '../src/catalog.js';
import { needsAwardRefresh, parseAward } from '../src/import/awards.js';
import { parseSamRecord } from '../src/import/sam.js';
import { filterQuery, readFilters } from '../src/web/queries.js';

const award = {
  contract_award_unique_key: 'CONT_AWD_EXAMPLE',
  award_id_piid: 'EXAMPLE',
  award_base_action_date: '2019-04-20',
  award_type_code: 'B',
  recipient_name: 'Example LLC',
  recipient_uei: '',
  recipient_duns: '004242424',
  naics_code: '511210',
  total_obligated_amount: '4999.99',
  prime_award_base_transaction_description: 'Software development',
};

test('retains small and zero-dollar awards and preserves the source NAICS', () => {
  const row = parseAward(award, 2019, '2019-12-31');
  assert.equal(row[1], 'duns:004242424');
  assert.deepEqual(row.slice(11, 13), ['513210', '511210']);
  assert.equal(row[17], '4999.99');
  for (const amount of ['0.00', '-95.00']) {
    assert.equal(parseAward({ ...award, total_obligated_amount: amount }, 2019, '2019-12-31')[17], amount);
  }
  assert.equal(parseAward(award, 2019, '2019-04-19'), null);
  assert.equal(parseAward({ ...award, award_type_code: 'IDV_B' }, 2019, '2019-12-31'), null);
});

test('uses the SAM business start field separately from the registration field', () => {
  const fields = Array(35).fill('');
  fields[0] = 'A1B2C3D4E5F6';
  fields[7] = '20261119';
  fields[11] = 'Example LLC';
  fields[24] = '20260302';
  fields[28] = 'IA';
  assert.deepEqual(parseSamRecord(fields.join('|'), '2026-12-06'), [
    'A1B2C3D4E5F6', 'Example LLC', '2026-03-02', '2026-11-19', 'IA', '2026-12-06',
  ]);
  assert.equal(isoDate('2026-02-29'), null);
});

test('marks mixed software delivery and purchase descriptions for review', () => {
  assert.equal(classifyWork('Renew software licenses', '7A21'), 'purchase');
  assert.equal(classifyWork('Software development and license renewals', 'DA01'), 'review');
  assert.equal(classifyWork('Develop APIs as part of cloud migration', 'DA01'), 'engineering');
});

test('filter links preserve codes, optional money bounds, and same-year formation', () => {
  const filters = readFilters({
    year: 'all', naics: ['541511', 'invalid', '541511', '513210'], min: '0', max: '5000',
    founded: 'award', registry: '1', sort: 'constructor', page: '2',
  });
  assert.deepEqual(filters.naics, ['541511', '513210']);
  assert.equal(filters.min, '0');
  assert.equal(filters.sort, 'latest');
  const query = new URLSearchParams(filterQuery(filters, { page: 3 }));
  assert.deepEqual(query.getAll('naics'), filters.naics);
  assert.equal(query.get('registry'), '1');
  assert.equal(query.get('page'), '3');
});

test('refreshes the preceding award year for late reports', () => {
  const record = { through_date: '2025-12-31', imported_at: new Date(2026, 0, 2) };
  assert.equal(needsAwardRefresh(record, 2025, new Date(2026, 0, 6)), false);
  assert.equal(needsAwardRefresh(record, 2025, new Date(2026, 0, 12)), true);
  const caughtUp = { ...record, imported_at: new Date(2026, 4, 3) };
  assert.equal(needsAwardRefresh(caughtUp, 2025, new Date(2026, 6, 1)), false);
});
