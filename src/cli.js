import { parseArgs } from 'node:util';
import { calendarYears } from './catalog.js';
import { db, migrate, withImportLock } from './db.js';
import { syncAwards } from './import/awards.js';
import { importFormations, syncSam } from './import/sam.js';

async function main() {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case 'migrate':
      return migrate();
    case 'sync': {
      const { values } = parseArgs({ args, options: { year: { type: 'string' }, refresh: { type: 'boolean' } } });
      const year = values.year === undefined ? undefined : Number(values.year);
      if (year !== undefined && !calendarYears().includes(year)) {
        throw new Error('Choose a year in the current 10-calendar-year window.');
      }
      await migrate();
      return withImportLock(417801, () => syncAwards({ year, refresh: values.refresh }));
    }
    case 'sam':
      if (args.length > 1) throw new Error('Usage: npm run sync:sam -- [PUBLIC_EXTRACT.zip]');
      await migrate();
      return withImportLock(417802, () => syncSam(args[0]));
    case 'formation':
      if (args.length !== 1) throw new Error('Usage: npm run import:formation -- file.csv');
      await migrate();
      return importFormations(args[0]);
    default:
      throw new Error('Use migrate, sync, sam or formation.');
  }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
