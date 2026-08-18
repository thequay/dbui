/** PostgreSQL driver + catalog introspection. */
import pg from 'pg';

const KINDS = { r: 'table', p: 'table', f: 'table', v: 'view', m: 'materialized view' };
const FK_ACTIONS = { a: 'NO ACTION', r: 'RESTRICT', c: 'CASCADE', n: 'SET NULL', d: 'SET DEFAULT' };

export const defaultPort = 5432;

/** Databases we can log into just to enumerate the rest. */
export function bootstrapDatabases({ database, user }) {
    return [...new Set([database, 'postgres', user, 'template1'].filter(Boolean))];
}

export function createPool({ host, port, user, password, database, socketPath, max = 4 }) {
    return new pg.Pool({
        host: socketPath ? socketPath.replace(/\/\.s\.PGSQL\.\d+$/, '') : host,
        port: port || defaultPort,
        user,
        password,
        database,
        max,
        connectionTimeoutMillis: 8000,
        idleTimeoutMillis: 30_000,
        application_name: 'dbui',
    });
}

export async function serverVersion(pool) {
    const { rows } = await pool.query('SHOW server_version');
    return rows[0].server_version;
}

export async function listDatabases(pool) {
    const { rows } = await pool.query(`
        SELECT d.datname AS name,
               pg_get_userbyid(d.datdba) AS owner,
               pg_encoding_to_char(d.encoding) AS encoding,
               CASE WHEN has_database_privilege(d.datname, 'CONNECT')
                    THEN pg_database_size(d.datname) END AS size_bytes,
               d.datname = current_database() AS is_current
        FROM pg_database d
        WHERE d.datallowconn AND NOT d.datistemplate
        ORDER BY d.datname
    `);
    return rows.map((row) => ({
        name: row.name,
        owner: row.owner,
        encoding: row.encoding,
        sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
        isCurrent: row.is_current,
    }));
}

const SYSTEM_SCHEMAS = `('pg_catalog', 'information_schema')`;

export async function introspect(pool, { schemas } = {}) {
    const schemaFilter = schemas?.length ? schemas : null;
    const args = schemaFilter ? [schemaFilter] : [];
    const scopeSql = schemaFilter
        ? 'n.nspname = ANY($1)'
        : `n.nspname NOT IN ${SYSTEM_SCHEMAS} AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'`;

    const tablesSql = `
        SELECT c.oid, n.nspname AS schema, c.relname AS name, c.relkind,
               c.reltuples::bigint AS row_estimate,
               CASE WHEN c.relkind IN ('r','p','m') THEN pg_total_relation_size(c.oid) END AS size_bytes,
               obj_description(c.oid, 'pg_class') AS comment
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r','p','f','v','m') AND ${scopeSql}
        ORDER BY n.nspname, c.relname`;

    const columnsSql = `
        SELECT a.attrelid AS table_oid, a.attname AS name, a.attnum AS position,
               pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
               t.typname AS type_name, t.typtype AS type_kind, a.atttypid AS type_oid,
               NOT a.attnotnull AS nullable,
               pg_get_expr(d.adbin, d.adrelid) AS default_expr,
               COALESCE(a.attidentity, '') <> '' AS is_identity,
               col_description(a.attrelid, a.attnum) AS comment
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_type t ON t.oid = a.atttypid
        LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attnum > 0 AND NOT a.attisdropped
          AND c.relkind IN ('r','p','f','v','m') AND ${scopeSql}
        ORDER BY a.attrelid, a.attnum`;

    const constraintsSql = `
        SELECT con.oid, con.conname AS name, con.contype AS type,
               con.conrelid AS table_oid, NULLIF(con.confrelid, 0) AS ref_table_oid,
               con.conkey, con.confkey, con.confupdtype, con.confdeltype,
               pg_get_constraintdef(con.oid) AS definition
        FROM pg_constraint con
        JOIN pg_class c ON c.oid = con.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE con.contype IN ('p','u','f') AND ${scopeSql}`;

    const indexesSql = `
        SELECT i.indrelid AS table_oid, ic.relname AS name,
               i.indisunique AS is_unique, i.indisprimary AS is_primary,
               i.indkey::text AS key_columns,
               pg_get_indexdef(i.indexrelid) AS definition
        FROM pg_index i
        JOIN pg_class ic ON ic.oid = i.indexrelid
        JOIN pg_class c ON c.oid = i.indrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE ${scopeSql}
        ORDER BY ic.relname`;

    const enumsSql = `
        SELECT t.oid, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
        FROM pg_type t
        JOIN pg_enum e ON e.enumtypid = t.oid
        GROUP BY t.oid`;

    const [tables, columns, constraints, indexes, enums, version, dbName] = await Promise.all([
        pool.query(tablesSql, args),
        pool.query(columnsSql, args),
        pool.query(constraintsSql, args),
        pool.query(indexesSql, args),
        pool.query(enumsSql),
        serverVersion(pool),
        pool.query('SELECT current_database() AS db'),
    ]);

    const enumLabels = new Map(enums.rows.map((row) => [Number(row.oid), row.labels]));
    const byOid = new Map();
    const tableId = (schema, name) => `${schema}.${name}`;

    for (const row of tables.rows) {
        byOid.set(Number(row.oid), {
            id: tableId(row.schema, row.name),
            schema: row.schema,
            name: row.name,
            kind: KINDS[row.relkind] || 'table',
            rowEstimate: row.row_estimate === null ? null : Number(row.row_estimate),
            sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
            comment: row.comment,
            columns: [],
            indexes: [],
            primaryKey: [],
        });
    }

    const columnAt = new Map(); // `${oid}:${attnum}` -> column name
    for (const row of columns.rows) {
        const table = byOid.get(Number(row.table_oid));
        if (!table) continue;
        columnAt.set(`${row.table_oid}:${row.position}`, row.name);
        table.columns.push({
            name: row.name,
            position: row.position,
            type: row.type,
            typeName: row.type_name,
            nullable: row.nullable,
            default: row.default_expr,
            autoIncrement: row.is_identity || /^nextval\(/i.test(row.default_expr || ''),
            enumValues: row.type_kind === 'e' ? enumLabels.get(Number(row.type_oid)) || null : null,
            comment: row.comment,
            isPrimary: false,
            isUnique: false,
            foreignKeys: [],
        });
    }

    const relations = [];
    for (const row of constraints.rows) {
        const table = byOid.get(Number(row.table_oid));
        if (!table) continue;
        const names = (row.conkey || []).map((num) => columnAt.get(`${row.table_oid}:${num}`)).filter(Boolean);
        const columnsByName = new Map(table.columns.map((column) => [column.name, column]));

        if (row.type === 'p') {
            table.primaryKey = names;
            for (const name of names) {
                const column = columnsByName.get(name);
                if (column) column.isPrimary = true;
            }
        } else if (row.type === 'u') {
            for (const name of names) {
                const column = columnsByName.get(name);
                if (column) column.isUnique = true;
            }
        } else if (row.type === 'f') {
            const target = byOid.get(Number(row.ref_table_oid));
            if (!target) continue;
            const targetColumns = (row.confkey || [])
                .map((num) => columnAt.get(`${row.ref_table_oid}:${num}`))
                .filter(Boolean);
            const nullable = names.every((name) => columnsByName.get(name)?.nullable);
            const relation = {
                id: `${table.id}.${row.name}`,
                name: row.name,
                from: { table: table.id, columns: names },
                to: { table: target.id, columns: targetColumns },
                onUpdate: FK_ACTIONS[row.confupdtype] || null,
                onDelete: FK_ACTIONS[row.confdeltype] || null,
                optional: nullable,
                selfReference: table.id === target.id,
                definition: row.definition,
            };
            relations.push(relation);
            names.forEach((name, index) => {
                columnsByName.get(name)?.foreignKeys.push({
                    constraint: row.name,
                    table: target.id,
                    column: targetColumns[index] || targetColumns[0],
                });
            });
        }
    }

    for (const row of indexes.rows) {
        const table = byOid.get(Number(row.table_oid));
        if (!table) continue;
        const names = String(row.key_columns || '')
            .trim()
            .split(/\s+/)
            .map((num) => columnAt.get(`${row.table_oid}:${num}`))
            .filter(Boolean);
        table.indexes.push({
            name: row.name,
            unique: row.is_unique,
            primary: row.is_primary,
            columns: names,
            definition: row.definition,
        });
        if (row.is_unique && names.length === 1) {
            const column = table.columns.find((entry) => entry.name === names[0]);
            if (column) column.isUnique = true;
        }
    }

    const allTables = [...byOid.values()].sort(
        (a, b) => a.schema.localeCompare(b.schema) || a.name.localeCompare(b.name),
    );
    return {
        engine: 'postgres',
        serverVersion: version,
        database: dbName.rows[0].db,
        schemas: [...new Set(allTables.map((table) => table.schema))].sort(),
        tables: allTables,
        relations,
    };
}
