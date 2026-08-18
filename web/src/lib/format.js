/** Truss-style short type names: `character varying(255)` -> `varchar_255`. */
const ALIASES = {
    'character varying': 'varchar',
    character: 'char',
    'timestamp without time zone': 'timestamp',
    'timestamp with time zone': 'timestamptz',
    'time without time zone': 'time',
    'time with time zone': 'timetz',
    'double precision': 'double',
    integer: 'int',
    boolean: 'bool',
    'bit varying': 'varbit',
};

export function shortType(column) {
    if (!column) return '';
    if (column.enumValues?.length) return 'enum';
    const raw = String(column.type || '').toLowerCase();
    const match = /^([a-z0-9 _]+?)\s*(?:\(([^)]*)\))?\s*(unsigned|\[\])?$/.exec(raw);
    if (!match) return raw.replace(/\s+/g, '_');
    const [, base, params, suffix] = match;
    const name = ALIASES[base.trim()] || base.trim().replace(/\s+/g, '_');
    const parts = [name];
    if (params) parts.push(...params.split(',').map((value) => value.trim()));
    if (suffix === 'unsigned') parts.push('unsigned');
    const joined = parts.join('_');
    return suffix === '[]' ? `${joined}[]` : joined;
}

export function keyLabel(column) {
    const keys = [];
    if (column.isPrimary) keys.push('PK');
    if (column.foreignKeys?.length) keys.push('FK');
    if (column.isUnique && !column.isPrimary) keys.push('UQ');
    return keys.join(',');
}

export function formatBytes(bytes) {
    if (bytes === null || bytes === undefined) return null;
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = Number(bytes);
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit += 1;
    }
    return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

export function formatCount(count) {
    if (count === null || count === undefined || count < 0) return null;
    if (count < 1000) return String(count);
    if (count < 1_000_000) return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`;
    return `${(count / 1_000_000).toFixed(1)}M`;
}
