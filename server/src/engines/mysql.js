/** MySQL / MariaDB driver + information_schema introspection. */
import mysql from 'mysql2/promise';

const SYSTEM_SCHEMAS = new Set(['information_schema', 'performance_schema', 'mysql', 'sys']);

export const defaultPort = 3306;

export function bootstrapDatabases({ database }) {
    return [...new Set([database, 'information_schema'].filter(Boolean))];
}

export function createPool({ host, port, user, password, database, socketPath, max = 4 }) {
    return mysql.createPool({
        host,
        port: port || defaultPort,
        socketPath,
        user,
        password,
        database,
        waitForConnections: true,
        connectionLimit: max,
        connectTimeout: 8000,
        multipleStatements: false,
        dateStrings: true,
    });
}

export async function serverVersion(pool) {
    const [rows] = await pool.query('SELECT VERSION() AS version');
    return rows[0].version;
}

export async function listDatabases(pool) {
    const [rows] = await pool.query(`
        SELECT s.SCHEMA_NAME AS name, s.DEFAULT_CHARACTER_SET_NAME AS encoding,
               SUM(t.DATA_LENGTH + t.INDEX_LENGTH) AS size_bytes,
               DATABASE() = s.SCHEMA_NAME AS is_current
        FROM information_schema.SCHEMATA s
        LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME
        GROUP BY s.SCHEMA_NAME, s.DEFAULT_CHARACTER_SET_NAME
        ORDER BY s.SCHEMA_NAME
    `);
    return rows
        .filter((row) => !SYSTEM_SCHEMAS.has(row.name))
        .map((row) => ({
            name: row.name,
            owner: null,
            encoding: row.encoding,
            sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
            isCurrent: Boolean(Number(row.is_current)),
        }));
}

const parseEnum = (columnType) => {
    const match = /^(?:enum|set)\((.*)\)$/i.exec(columnType || '');
    if (!match) return null;
    return match[1].split(',').map((value) => value.trim().replace(/^'|'$/g, '').replace(/''/g, "'"));
};

export async function introspect(pool, { schemas } = {}) {
    const [[{ db }]] = await pool.query('SELECT DATABASE() AS db');
    const scope = schemas?.length ? schemas : [db];

    const [tables] = await pool.query(
        `SELECT TABLE_SCHEMA AS \`schema\`, TABLE_NAME AS name, TABLE_TYPE AS type,
                TABLE_ROWS AS row_estimate, DATA_LENGTH + INDEX_LENGTH AS size_bytes,
                TABLE_COMMENT AS comment
         FROM information_schema.TABLES WHERE TABLE_SCHEMA IN (?)
         ORDER BY TABLE_SCHEMA, TABLE_NAME`,
        [scope],
    );
    const [columns] = await pool.query(
        `SELECT TABLE_SCHEMA AS \`schema\`, TABLE_NAME AS \`table\`, COLUMN_NAME AS name,
                ORDINAL_POSITION AS position, COLUMN_TYPE AS type, DATA_TYPE AS type_name,
                IS_NULLABLE AS nullable, COLUMN_DEFAULT AS \`default\`, EXTRA AS extra,
                COLUMN_KEY AS \`key\`, COLUMN_COMMENT AS comment
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA IN (?)
         ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION`,
        [scope],
    );
    const [keys] = await pool.query(
        `SELECT k.CONSTRAINT_NAME AS name, k.TABLE_SCHEMA AS \`schema\`, k.TABLE_NAME AS \`table\`,
                k.COLUMN_NAME AS column_name, k.ORDINAL_POSITION AS position,
                k.REFERENCED_TABLE_SCHEMA AS ref_schema, k.REFERENCED_TABLE_NAME AS ref_table,
                k.REFERENCED_COLUMN_NAME AS ref_column,
                r.UPDATE_RULE AS on_update, r.DELETE_RULE AS on_delete
         FROM information_schema.KEY_COLUMN_USAGE k
         JOIN information_schema.REFERENTIAL_CONSTRAINTS r
              ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
         WHERE k.TABLE_SCHEMA IN (?) AND k.REFERENCED_TABLE_NAME IS NOT NULL
         ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
        [scope],
    );
    const [stats] = await pool.query(
        `SELECT TABLE_SCHEMA AS \`schema\`, TABLE_NAME AS \`table\`, INDEX_NAME AS name,
                NON_UNIQUE AS non_unique, SEQ_IN_INDEX AS seq, COLUMN_NAME AS column_name
         FROM information_schema.STATISTICS WHERE TABLE_SCHEMA IN (?)
         ORDER BY TABLE_SCHEMA, TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
        [scope],
    );

    const tableId = (schema, name) => `${schema}.${name}`;
    const byId = new Map();
    for (const row of tables) {
        byId.set(tableId(row.schema, row.name), {
            id: tableId(row.schema, row.name),
            schema: row.schema,
            name: row.name,
            kind: row.type === 'VIEW' ? 'view' : 'table',
            rowEstimate: row.row_estimate === null ? null : Number(row.row_estimate),
            sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
            comment: row.comment || null,
            columns: [],
            indexes: [],
            primaryKey: [],
        });
    }

    for (const row of columns) {
        const table = byId.get(tableId(row.schema, row.table));
        if (!table) continue;
        const column = {
            name: row.name,
            position: row.position,
            type: row.type,
            typeName: row.type_name,
            nullable: row.nullable === 'YES',
            default: row.default,
            autoIncrement: /auto_increment/i.test(row.extra || ''),
            enumValues: parseEnum(row.type),
            comment: row.comment || null,
            isPrimary: row.key === 'PRI',
            isUnique: row.key === 'UNI',
            foreignKeys: [],
        };
        table.columns.push(column);
        if (column.isPrimary) table.primaryKey.push(column.name);
    }

    const relations = [];
    const grouped = new Map();
    for (const row of keys) {
        const key = `${row.schema}.${row.table}.${row.name}`;
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(row);
    }
    for (const [, rows] of grouped) {
        const first = rows[0];
        const table = byId.get(tableId(first.schema, first.table));
        const target = byId.get(tableId(first.ref_schema, first.ref_table));
        if (!table || !target) continue;
        const columnNames = rows.map((row) => row.column_name);
        const targetColumns = rows.map((row) => row.ref_column);
        const columnsByName = new Map(table.columns.map((column) => [column.name, column]));
        relations.push({
            id: `${table.id}.${first.name}`,
            name: first.name,
            from: { table: table.id, columns: columnNames },
            to: { table: target.id, columns: targetColumns },
            onUpdate: first.on_update || null,
            onDelete: first.on_delete || null,
            optional: columnNames.every((name) => columnsByName.get(name)?.nullable),
            selfReference: table.id === target.id,
            definition: `FOREIGN KEY (${columnNames.join(', ')}) REFERENCES ${target.name} (${targetColumns.join(', ')})`,
        });
        columnNames.forEach((name, index) => {
            columnsByName.get(name)?.foreignKeys.push({
                constraint: first.name,
                table: target.id,
                column: targetColumns[index] || targetColumns[0],
            });
        });
    }

    const indexRows = new Map();
    for (const row of stats) {
        const key = `${row.schema}.${row.table}.${row.name}`;
        if (!indexRows.has(key)) indexRows.set(key, []);
        indexRows.get(key).push(row);
    }
    for (const [, rows] of indexRows) {
        const first = rows[0];
        const table = byId.get(tableId(first.schema, first.table));
        if (!table) continue;
        table.indexes.push({
            name: first.name,
            unique: Number(first.non_unique) === 0,
            primary: first.name === 'PRIMARY',
            columns: rows.map((row) => row.column_name),
            definition: null,
        });
    }

    const allTables = [...byId.values()];
    return {
        engine: 'mysql',
        serverVersion: await serverVersion(pool),
        database: db,
        schemas: [...new Set(allTables.map((table) => table.schema))].sort(),
        tables: allTables,
        relations,
    };
}
