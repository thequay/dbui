/**
 * Regenerates web/src/sample-schema.json - the offline diagram shown by
 * "Open the sample schema" - by introspecting the test fixture in an
 * in-process Postgres. Run with `npm run sample --workspace server`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { introspect } from '../src/engines/postgres.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.resolve(here, '../../web/src/sample-schema.json');

const db = await PGlite.create();
await db.exec(fs.readFileSync(path.resolve(here, '../test/fixture.sql'), 'utf8'));

const schema = await introspect({ query: (sql, params) => db.query(sql, params) }, {});
const payload = {
    ...schema,
    database: 'sample_blog',
    stats: {
        tableCount: schema.tables.length,
        columnCount: schema.tables.reduce((total, table) => total + table.columns.length, 0),
        relationCount: schema.relations.length,
    },
};

fs.writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`);
console.log(
    `wrote ${path.relative(process.cwd(), target)}: ${payload.stats.tableCount} tables, ${payload.stats.relationCount} relations`,
);
