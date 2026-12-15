import { db } from '../db.js';
import { calendarYears, supportedCodes, workTypes } from '../catalog.js';

export const pageSize = 25;
const maxPage = 20_000;
const scalar = value => typeof value === 'string' ? value : '';
const amount = value => /^-?\d{1,14}(\.\d{1,2})?$/.test(scalar(value).trim()) ? value.trim() : '';
const sorts = {
  latest: 'latest_award DESC, recipient_key',
  obligation: 'obligated DESC NULLS LAST, recipient_key',
  awards: 'award_count DESC, recipient_key',
  priority: 'priority ASC, latest_award DESC, recipient_key',
  name: 'company_name ASC, recipient_key',
};
const years = () => calendarYears().map(String);

export function readFilters(query) {
  const list = Array.isArray(query.naics) ? query.naics : [query.naics];
  const year = scalar(query.year);
  const founded = scalar(query.founded);
  const sort = scalar(query.sort);
  const work = scalar(query.work);
  const rawPage = Number(scalar(query.page));
  return {
    q: scalar(query.q).trim().slice(0, 120),
    year: years().includes(year) ? year : year === 'all' ? 'all' : years()[0],
    naics: [...new Set(list.filter(code => supportedCodes.has(code)))],
    min: amount(query.min),
    max: amount(query.max),
    founded: founded === 'award' || /^(?:18|19|20)\d{2}$/.test(founded) ? founded : '',
    registry: query.registry === '1',
    active: query.active === '1',
    work: Object.hasOwn(workTypes, work) ? work : '',
    sort: Object.hasOwn(sorts, sort) ? sort : 'latest',
    page: Number.isInteger(rawPage) && rawPage > 0 ? Math.min(rawPage, maxPage) : 1,
  };
}

export function filterQuery(filters, overrides = {}) {
  const selected = { ...filters, ...overrides };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(selected)) {
    if (Array.isArray(value)) value.forEach(item => params.append(key, item));
    else if (value && !(key === 'page' && value === 1)) params.set(key, value === true ? '1' : value);
  }
  return '?' + params.toString();
}

const companyStart = 'COALESCE(f.formation_date, s.start_date)';
const companyName = 'COALESCE(s.legal_name, a.recipient_name)';
const matchColumns = `
  a.*, ${companyStart} AS company_start,
  f.formation_date, f.registry_url, s.start_date AS sam_start, s.registration_date,
  s.incorporation_region, s.snapshot_date,
  ${companyName} AS company_name
`;
const dashboardColumns = `
  a.award_key, a.recipient_key, a.recipient_uei, a.city, a.region, a.country,
  a.award_date, a.naics, a.obligated, a.work_type, f.formation_date,
  ${companyStart} AS company_start, ${companyName} AS company_name
`;
const awardJoins = `
  FROM awards a
  LEFT JOIN sam_entities s ON s.uei = a.recipient_uei
  LEFT JOIN formations f ON f.uei = a.recipient_uei
`;

function matching(filters, columns, recipientKey) {
  const params = [];
  const bind = value => `$${params.push(value)}`;
  const lowerYear = filters.year === 'all' ? years().at(-1) : filters.year;
  const upperYear = filters.year === 'all' ? years()[0] : filters.year;
  const clauses = [
    `a.award_date >= make_date(${bind(lowerYear)}, 1, 1)`,
    `a.award_date < make_date(${bind(upperYear)}::int + 1, 1, 1)`,
  ];
  if (filters.naics.length) clauses.push(`a.naics = ANY(${bind(filters.naics)}::text[])`);
  if (filters.min) clauses.push(`a.obligated >= ${bind(filters.min)}::numeric`);
  if (filters.max) clauses.push(`a.obligated <= ${bind(filters.max)}::numeric`);
  if (filters.work) clauses.push(`a.work_type = ${bind(filters.work)}`);
  if (filters.active) clauses.push('a.performance_end >= current_date');
  if (filters.registry) clauses.push('f.formation_date IS NOT NULL');
  if (filters.founded) {
    const year = filters.founded === 'award' ? 'EXTRACT(year FROM a.award_date)' : bind(filters.founded);
    clauses.push(`EXTRACT(year FROM ${companyStart}) = ${year} AND a.award_date >= ${companyStart}`);
  }
  if (filters.q) {
    const search = bind(filters.q.toLowerCase());
    clauses.push(`strpos(lower(concat_ws(' ', s.legal_name, a.recipient_name, a.recipient_uei,
      a.piid, a.agency, a.description, a.psc)), ${search}) > 0`);
  }
  if (recipientKey) clauses.push(`a.recipient_key = ${bind(recipientKey)}`);
  return {
    params,
    sql: `SELECT ${columns} ${awardJoins} WHERE ${clauses.join(' AND ')}`,
  };
}

export async function getDashboard(filters) {
  const { params, sql } = matching(filters, dashboardColumns);
  const { rows: [result] } = await db.query(`
    WITH matching AS MATERIALIZED (${sql}),
    companies AS (
      SELECT recipient_key, max(recipient_uei) AS recipient_uei,
        (array_agg(company_name ORDER BY award_date DESC, award_key))[1] AS company_name,
        (array_agg(city ORDER BY award_date DESC, award_key))[1] AS city,
        (array_agg(region ORDER BY award_date DESC, award_key))[1] AS region,
        (array_agg(country ORDER BY award_date DESC, award_key))[1] AS country,
        max(company_start) AS company_start, max(formation_date) AS formation_date,
        count(*)::int AS award_count, sum(obligated) AS obligated,
        max(award_date) AS latest_award, array_agg(DISTINCT naics ORDER BY naics) AS codes,
        min(CASE WHEN naics IN ('541511', '541512') THEN 0
                 WHEN naics IN ('541519', '541715', '518210') THEN 1 ELSE 2 END) AS priority
      FROM matching GROUP BY recipient_key
    ),
    paged AS (
      SELECT * FROM companies ORDER BY ${sorts[filters.sort]}
      LIMIT ${pageSize} OFFSET ${(filters.page - 1) * pageSize}
    )
    SELECT (SELECT count(*)::int FROM companies) AS company_count,
      (SELECT count(*)::int FROM companies WHERE company_start IS NOT NULL) AS dated_count,
      (SELECT count(*)::int FROM matching) AS award_count,
      (SELECT count(*)::int FROM matching WHERE work_type = 'engineering') AS engineering_count,
      (SELECT COALESCE(jsonb_object_agg(naics, n), '{}'::jsonb)
        FROM (SELECT naics, count(*)::int AS n FROM matching GROUP BY naics) totals) AS by_code,
      (SELECT COALESCE(jsonb_agg(to_jsonb(paged) || jsonb_build_object('obligated', obligated::text)
        ORDER BY ${sorts[filters.sort]}), '[]'::jsonb) FROM paged) AS companies
  `, params);
  return result;
}

export async function getCoverage() {
  const [{ rows }, { rows: [sam] }] = await Promise.all([
    db.query('SELECT calendar_year, through_date::text, row_count, imported_at FROM award_imports ORDER BY calendar_year DESC'),
    db.query('SELECT snapshot_date::text, row_count FROM sam_imports ORDER BY snapshot_date DESC LIMIT 1'),
  ]);
  return { years: rows, sam };
}

export async function getCompany(key, filters) {
  const { params, sql } = matching(filters, matchColumns, key);
  const [profile, awards] = await Promise.all([
    db.query(`SELECT ${matchColumns} ${awardJoins} WHERE a.recipient_key = $1
      ORDER BY a.award_date DESC, a.award_key LIMIT 1`, [key]),
    db.query(`WITH matching AS (${sql})
      SELECT (SELECT count(*)::int FROM matching) AS award_count,
        (SELECT sum(obligated)::text FROM matching) AS obligated,
        (SELECT COALESCE(jsonb_agg(to_jsonb(p) || jsonb_build_object(
          'obligated', obligated::text, 'potential_value', potential_value::text)
          ORDER BY award_date DESC, award_key), '[]'::jsonb) FROM (
            SELECT * FROM matching ORDER BY award_date DESC, award_key
            LIMIT ${pageSize} OFFSET ${(filters.page - 1) * pageSize}
          ) p) AS awards`, params),
  ]);
  return { profile: profile.rows[0], ...awards.rows[0] };
}
