import express from 'express';
import { fileURLToPath } from 'node:url';
import { db, migrate } from '../db.js';
import { calendarYears, industries, workTypes } from '../catalog.js';
import { filterQuery, getCompany, getCoverage, getDashboard, pageSize, readFilters } from './queries.js';

const app = express();
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 4178);
const intFormat = new Intl.NumberFormat('en-US');
const dollarFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const integer = value => intFormat.format(value);
const dollars = value => value === null || value === undefined ? '—' : dollarFormat.format(value);
const date = value => value ? dateFormat.format(value instanceof Date ? value : new Date(value + 'T00:00:00Z')) : '—';
const location = row => [row.city, row.region, row.country && row.country !== 'USA' ? row.country : null]
  .filter(Boolean).join(', ');
const industryByCode = Object.fromEntries(industries.map(industry => [industry.code, industry]));

app.disable('x-powered-by');
app.set('views', fileURLToPath(new URL('../../views/', import.meta.url)));
app.set('view engine', 'ejs');
app.locals = {
  ...app.locals, integer, dollars, date, location, industries, industryByCode, workTypes,
  pageSize, filterQuery,
};
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  });
  next();
});
app.use('/assets', express.static(fileURLToPath(new URL('../../public/', import.meta.url))));

app.get('/healthz', async (req, res) => {
  await db.query('SELECT 1');
  res.json({ status: 'ok' });
});

app.get('/', async (req, res) => {
  const filters = readFilters(req.query);
  const [data, coverage] = await Promise.all([getDashboard(filters), getCoverage()]);
  const years = calendarYears();
  const coveredYears = new Map(coverage.years.map(row => [row.calendar_year, row]));
  res.render('dashboard', { title: 'Company screener', filters, data, coverage, years, coveredYears });
});

app.get('/companies/:key', async (req, res) => {
  const key = req.params.key;
  if (!/^(?:uei:[A-Z0-9]{12}|duns:\d{9}|name:[a-f0-9]{32})$/.test(key)) {
    return res.status(404).render('error', { title: 'Company not found', status: 404 });
  }
  const filters = readFilters(req.query);
  const company = await getCompany(key, filters);
  if (!company.profile) return res.status(404).render('error', { title: 'Company not found', status: 404 });
  res.render('company', { title: company.profile.company_name, filters, company });
});

app.use((req, res) => res.status(404).render('error', { title: 'Page not found', status: 404 }));
app.use((error, req, res, next) => {
  console.error(error.stack);
  if (res.headersSent) return next(error);
  const status = error.status === 400 ? 400 : 500;
  res.status(status).render('error', { title: status === 400 ? 'Invalid request' : 'Dashboard unavailable', status });
});

await migrate();
const listener = app.listen(port, host, () => console.log(`Dashboard listening on http://${host}:${port}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => listener.close(() => db.end()));
}
