/**
 * Open connections, one pool per (connection, database).
 *
 * Passwords live only in this process: the UI holds a connection id, never a
 * credential. Switching database opens a second pool on the same credentials,
 * because PostgreSQL cannot re-target an existing session at another database.
 */
import crypto from 'node:crypto';
import * as postgres from './engines/postgres.js';
import * as mysql from './engines/mysql.js';
import { secrets } from './discovery.js';

export const engines = { postgres, mysql };

const connections = new Map();

/** Cap on connections per database. Lower it for servers with a tiny max_connections. */
const POOL_MAX = Number(process.env.DBUI_POOL_MAX) || 4;

export class DbError extends Error {
    constructor(message, { status = 400, code = null, needsPassword = false } = {}) {
        super(message);
        this.status = status;
        this.code = code;
        this.needsPassword = needsPassword;
    }
}

/** Turn driver errors into something worth showing a person. */
function explain(error, { engine, host, port, user }) {
    const code = error.code || error.errno || null;
    const target = `${host}:${port}`;
    if (code === 'ECONNREFUSED') {
        return new DbError(`Nothing is listening on ${target} - is the ${engine} server running?`, { code });
    }
    if (code === 'ETIMEDOUT' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH') {
        return new DbError(`Could not reach ${target} (${code}).`, { code });
    }
    if (code === '28P01' || code === '28000' || code === 'ER_ACCESS_DENIED_ERROR' || error.errno === 1045) {
        return new DbError(`Authentication failed for user "${user}" on ${target}.`, {
            code,
            needsPassword: true,
            status: 401,
        });
    }
    if (code === '3D000' || code === 'ER_BAD_DB_ERROR') {
        return new DbError(error.message, { code, status: 404 });
    }
    if (/password must be a string|SASL/i.test(error.message)) {
        return new DbError(`This server requires a password for user "${user}".`, {
            code,
            needsPassword: true,
            status: 401,
        });
    }
    return new DbError(error.message || 'Connection failed', { code, status: 500 });
}

export async function openConnection(input) {
    const stored = input.candidateId ? secrets.get(input.candidateId) : null;
    const engineName = input.engine === 'mysql' ? 'mysql' : 'postgres';
    const engine = engines[engineName];

    const config = {
        engine: engineName,
        host: input.host || '127.0.0.1',
        port: Number(input.port) || engine.defaultPort,
        socketPath: input.socketPath || null,
        user: input.user || stored?.user || (engineName === 'postgres' ? 'postgres' : 'root'),
        password: input.password ?? stored?.password ?? undefined,
    };

    const tried = [];
    let lastError = null;
    for (const database of engine.bootstrapDatabases({ database: input.database, user: config.user })) {
        const pool = engine.createPool({ ...config, database, max: POOL_MAX });
        try {
            const version = await engine.serverVersion(pool);
            const databases = await engine.listDatabases(pool);
            const id = crypto.randomUUID();
            const connection = {
                id,
                ...config,
                bootstrapDatabase: database,
                serverVersion: version,
                label: input.label || `${config.host}:${config.port}`,
                openedAt: new Date().toISOString(),
                pools: new Map([[database, pool]]),
            };
            connections.set(id, connection);
            return { connection, databases };
        } catch (error) {
            tried.push(database);
            lastError = error;
            await pool.end().catch(() => {});
            // Wrong database is worth retrying; bad credentials or no server are not.
            const code = error.code || error.errno;
            if (!(code === '3D000' || code === 'ER_BAD_DB_ERROR')) break;
        }
    }
    const failure = explain(lastError || new Error('No database to connect to'), config);
    if (tried.length > 1) failure.message += ` (tried: ${tried.join(', ')})`;
    throw failure;
}

export function getConnection(id) {
    const connection = connections.get(id);
    if (!connection) {
        throw new DbError('This connection is no longer open - reconnect from the start screen.', {
            status: 410,
        });
    }
    return connection;
}

export async function poolFor(connection, database) {
    const name = database || connection.bootstrapDatabase;
    if (connection.pools.has(name)) return connection.pools.get(name);
    const engine = engines[connection.engine];
    const pool = engine.createPool({
        host: connection.host,
        port: connection.port,
        socketPath: connection.socketPath,
        user: connection.user,
        password: connection.password,
        database: name,
        max: POOL_MAX,
    });
    try {
        await engine.serverVersion(pool);
    } catch (error) {
        await pool.end().catch(() => {});
        throw explain(error, connection);
    }
    connection.pools.set(name, pool);
    return pool;
}

export async function closeConnection(id) {
    const connection = connections.get(id);
    if (!connection) return false;
    connections.delete(id);
    await Promise.all([...connection.pools.values()].map((pool) => pool.end().catch(() => {})));
    return true;
}

export const publicView = (connection) => ({
    id: connection.id,
    engine: connection.engine,
    host: connection.host,
    port: connection.port,
    socketPath: connection.socketPath,
    user: connection.user,
    label: connection.label,
    serverVersion: connection.serverVersion,
    currentDatabase: connection.bootstrapDatabase,
    openedAt: connection.openedAt,
});

export const listConnections = () => [...connections.values()].map(publicView);

export async function closeAll() {
    await Promise.all([...connections.keys()].map((id) => closeConnection(id)));
}
