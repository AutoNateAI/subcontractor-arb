export const industries = [
  { code: '541511', name: 'Custom programming', priority: 'Highest' },
  { code: '541512', name: 'Computer systems design', priority: 'Highest' },
  { code: '541519', name: 'Other computer services', priority: 'High' },
  { code: '541715', name: 'Scientific and engineering R&D', priority: 'High' },
  { code: '518210', name: 'Data processing and infrastructure', priority: 'High' },
  { code: '541513', name: 'Computer facilities management', priority: 'Medium' },
  { code: '513210', name: 'Software publishers', priority: 'Medium' },
];

export const supportedCodes = new Set(industries.map(({ code }) => code));
export const reportedCodes = [...supportedCodes, '511210'];
export const normalizeNaics = code => code === '511210' ? '513210' : code;

export const workTypes = {
  engineering: 'Engineering signal',
  purchase: 'Purchase or licensing',
  review: 'Needs review',
};

export const calendarYears = (now = new Date()) =>
  Array.from({ length: 10 }, (_, index) => now.getFullYear() - index);

export const calendarDate = (now = new Date()) =>
  new Intl.DateTimeFormat('sv-SE').format(now);

export function isoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '') || value < '1600-01-01') return null;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

export function classifyWork(description, psc, pscDescription) {
  const details = `${description ?? ''} ${pscDescription ?? ''}`;
  const explicitEngineering = /\b(?:software (?:development|engineering|maintenance|modernization)|application (?:development|engineering|modernization)|systems? integration|data engineering|machine learning|artificial intelligence|devsecops|devops|web development|cloud migration|penetration testing|digital transformation|api development|geospatial (?:analysis|mapping)|cybersecurity (?:engineering|services)|research and development)\b/i;
  const product = /\b(?:licen[cs]e(?:s| renewal)?|subscriptions?|hardware|laptops?|printers?|software maintenance renewal)\b/i;
  if (product.test(details)) {
    return explicitEngineering.test(description ?? '') ? 'review' : 'purchase';
  }
  if (explicitEngineering.test(details) || /^(?:DA01|DA10|DB01|DC01|DD01|DE01|DF01|DG01|DH01|DJ01)$/.test(psc ?? '')) {
    return 'engineering';
  }
  return /^7[0-9A-Z]{3}$/.test(psc ?? '') ? 'purchase' : 'review';
}
