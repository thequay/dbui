/**
 * Finds database servers reachable from this machine.
 *
 * Four independent sources, merged by (engine, host, port):
 *   docker    - running/stopped containers whose image looks like a database;
 *               credentials are read from the container's own env vars
 *   listeners - `lsof` LISTEN sockets owned by a postgres/mysqld process
 *   sockets   - well-known unix socket paths
 *   scan      - TCP connect against the default ports for each engine
 *   env       - DATABASE_URL / PG* / MYSQL_* in this process's environment
 *
 * Passwords found here never leave the server: they are kept in `secrets` and
 * handed to the driver when the UI connects by candidate id. Discovery never
 * guesses passwords - a server that needs one is reported as `needsPassword`.
 */
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

const DEFAULT_PORTS = {
    postgres: [5432, 5433, 5434, 5435, 6432, 54320, 54322],
    mysql: [3306, 3307, 3308],
};

const SOCKET_PATHS = {
    postgres: ['/tmp', '/var/run/postgresql', '/opt/homebrew/var/run/postgresql', '/private/tmp'],
    mysql: [
        '/tmp/mysql.sock',
        '/var/run/mysqld/mysqld.sock',
        '/opt/homebrew/var/mysql/mysql.sock',
        '/usr/local/var/mysql/mysql.sock',
    ],
};

const IMAGE_ENGINES = [
    [/(^|\/)(postgres|postgresql|postgis|timescale|pgvector|supabase\/postgres)/i, 'postgres'],
    [/(^|\/)(mysql|mariadb|percona)/i, 'mysql'],
];

/** password + resolved user/database for a candidate id, kept server-side only */
export const secrets = new Map();

const candidateId = (engine, host, port, socketPath) =>
    socketPath ? `${engine}:socket:${socketPath}` : `${engine}:${host}:${port}`;

function tcpOpen(host, port, timeout = 400) {
    return new Promise((resolve) => {
        const socket = new net.Socket();
        const done = (open) => {
            socket.destroy();
            resolve(open);
        };
        socket.setTimeout(timeout);
        socket.once('connect', () => done(true));
        socket.once('timeout', () => done(false));
        socket.once('error', () => done(false));
        socket.connect(port, host);
    });
}

async function dockerCandidates(notes) {
    let listed;
    try {
        listed = await run('docker', ['ps', '-a', '--format', '{{json .}}'], { timeout: 6000 });
    } catch (err) {
        const message = `${err.stderr || err.message}`.trim();
        if (err.code === 'ENOENT') return [];
        if (/daemon|docker\.sock|Cannot connect/i.test(message)) {
            let hint = 'Docker CLI is installed but the daemon is not reachable.';
            if (/colima/i.test(message) || fs.existsSync(path.join(os.homedir(), '.colima'))) {
                hint += ' Start it with `colima start`, then reload.';
            }
            notes.push({ level: 'warn', source: 'docker', message: hint });
        }
        return [];
    }

    const rows = listed.stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => {
            try {
                return JSON.parse(line);
            } catch {
                return null;
            }
        })
        .filter(Boolean);

    const dbRows = rows
        .map((row) => {
            const match = IMAGE_ENGINES.find(([re]) => re.test(row.Image || ''));
            return match ? { row, engine: match[1] } : null;
        })
        .filter(Boolean);
    if (!dbRows.length) return [];

    let inspected = [];
    try {
        const ids = dbRows.map(({ row }) => row.ID);
        const out = await run('docker', ['inspect', ...ids], { timeout: 8000 });
        inspected = JSON.parse(out.stdout);
    } catch {
        /* fall back to the `docker ps` fields below */
    }
    const byId = new Map(inspected.map((entry) => [entry.Id.slice(0, 12), entry]));

    return dbRows.map(({ row, engine }) => {
        const detail = byId.get(row.ID);
        const env = Object.fromEntries(
            (detail?.Config?.Env || [])
                .map((pair) => {
                    const at = pair.indexOf('=');
                    return at === -1 ? null : [pair.slice(0, at), pair.slice(at + 1)];
                })
                .filter(Boolean),
        );
        const running = detail ? detail.State?.Running : /^Up\b/i.test(row.Status || '');
        const bindings = detail?.NetworkSettings?.Ports || detail?.HostConfig?.PortBindings || {};
        const wanted = engine === 'postgres' ? '5432/tcp' : '3306/tcp';
        const binding = (bindings[wanted] || Object.values(bindings).flat().filter(Boolean))[0];
        const port = Number(binding?.HostPort) || DEFAULT_PORTS[engine][0];
        const host = binding?.HostIp && binding.HostIp !== '0.0.0.0' ? binding.HostIp : '127.0.0.1';

        const user = engine === 'postgres' ? env.POSTGRES_USER || 'postgres' : env.MYSQL_USER || 'root';
        const password =
            engine === 'postgres'
                ? env.POSTGRES_PASSWORD
                : env.MYSQL_ROOT_PASSWORD || env.MYSQL_PASSWORD;
        const database = engine === 'postgres' ? env.POSTGRES_DB || user : env.MYSQL_DATABASE;

        return {
            id: candidateId(engine, host, port),
            engine,
            host,
            port,
            source: 'docker',
            label: row.Names || row.Image,
            detail: row.Image,
            status: running ? 'unknown' : 'stopped',
            statusHint: running ? null : `Container is ${row.Status || 'not running'}`,
            container: { id: row.ID, name: row.Names, image: row.Image, status: row.Status },
            user,
            database: database || null,
            hasStoredPassword: Boolean(password),
            _password: password,
        };
    });
}

async function listenerCandidates() {
    let out;
    try {
        out = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], { timeout: 5000 });
    } catch {
        return []; // lsof missing, or nothing this user may see
    }
    const found = new Map();
    for (const line of out.stdout.split('\n').slice(1)) {
        const cols = line.trim().split(/\s+/);
        const command = cols[0];
        const name = cols[cols.length - 1];
        if (!command || !name) continue;
        const engine = /^postgres|^postmaster/i.test(command)
            ? 'postgres'
            : /^mysqld|^mariadb/i.test(command)
              ? 'mysql'
              : null;
        if (!engine) continue;
        const port = Number(name.split(':').pop());
        if (!port) continue;
        const host = name.startsWith('*') || name.startsWith('[::]') ? '127.0.0.1' : name.split(':')[0];
        const id = candidateId(engine, host, port);
        if (found.has(id)) continue;
        found.set(id, {
            id,
            engine,
            host,
            port,
            source: 'listener',
            label: `${command} on ${host}:${port}`,
            detail: 'local process',
            status: 'unknown',
        });
    }
    return [...found.values()];
}

function socketCandidates() {
    const out = [];
    for (const dir of SOCKET_PATHS.postgres) {
        let entries = [];
        try {
            entries = fs.readdirSync(dir);
        } catch {
            continue;
        }
        for (const entry of entries) {
            const match = /^\.s\.PGSQL\.(\d+)$/.exec(entry);
            if (!match) continue;
            const port = Number(match[1]);
            out.push({
                id: candidateId('postgres', dir, port, `${dir}/${entry}`),
                engine: 'postgres',
                host: dir, // node-postgres takes the socket *directory* as host
                port,
                socketPath: path.join(dir, entry),
                source: 'socket',
                label: `unix socket ${path.join(dir, entry)}`,
                detail: 'local socket',
                status: 'unknown',
                user: os.userInfo().username,
            });
        }
    }
    for (const socketPath of SOCKET_PATHS.mysql) {
        if (!fs.existsSync(socketPath)) continue;
        out.push({
            id: candidateId('mysql', socketPath, 3306, socketPath),
            engine: 'mysql',
            host: '127.0.0.1',
            port: 3306,
            socketPath,
            source: 'socket',
            label: `unix socket ${socketPath}`,
            detail: 'local socket',
            status: 'unknown',
            user: 'root',
        });
    }
    return out;
}

function envCandidates() {
    const urls = [
        process.env.DBUI_DATABASE_URL,
        process.env.DATABASE_URL,
        process.env.POSTGRES_URL,
        process.env.MYSQL_URL,
    ].filter(Boolean);

    const out = [];
    for (const raw of urls) {
        let url;
        try {
            url = new URL(raw);
        } catch {
            continue;
        }
        const engine = /^(postgres|postgresql)/.test(url.protocol) ? 'postgres' : /^mysql/.test(url.protocol) ? 'mysql' : null;
        if (!engine) continue;
        const host = url.hostname || '127.0.0.1';
        const port = Number(url.port) || DEFAULT_PORTS[engine][0];
        out.push({
            id: candidateId(engine, host, port),
            engine,
            host,
            port,
            source: 'env',
            label: `${host}:${port}`,
            detail: 'from environment',
            status: 'unknown',
            user: decodeURIComponent(url.username || '') || undefined,
            database: url.pathname.replace(/^\//, '') || null,
            hasStoredPassword: Boolean(url.password),
            _password: url.password ? decodeURIComponent(url.password) : undefined,
        });
    }

    if (process.env.PGHOST || process.env.PGPORT || process.env.PGUSER) {
        const host = process.env.PGHOST || '127.0.0.1';
        const port = Number(process.env.PGPORT) || 5432;
        out.push({
            id: candidateId('postgres', host, port),
            engine: 'postgres',
            host,
            port,
            source: 'env',
            label: `${host}:${port}`,
            detail: 'from PG* environment',
            status: 'unknown',
            user: process.env.PGUSER,
            database: process.env.PGDATABASE || null,
            hasStoredPassword: Boolean(process.env.PGPASSWORD),
            _password: process.env.PGPASSWORD,
        });
    }
    return out;
}

async function scanCandidates(extraPorts = []) {
    const targets = [];
    for (const [engine, ports] of Object.entries(DEFAULT_PORTS)) {
        for (const port of ports) targets.push({ engine, port });
    }
    for (const port of extraPorts) {
        targets.push({ engine: 'postgres', port, guessed: true });
        targets.push({ engine: 'mysql', port, guessed: true });
    }
    const checked = await Promise.all(
        targets.map(async (target) => ((await tcpOpen('127.0.0.1', target.port)) ? target : null)),
    );
    return checked.filter(Boolean).map(({ engine, port }) => ({
        id: candidateId(engine, '127.0.0.1', port),
        engine,
        host: '127.0.0.1',
        port,
        source: 'scan',
        label: `127.0.0.1:${port}`,
        detail: 'open port',
        status: 'open',
    }));
}

/** Later sources only fill gaps; earlier ones own the richer metadata. */
function merge(groups) {
    const byId = new Map();
    for (const group of groups) {
        for (const candidate of group) {
            const existing = byId.get(candidate.id);
            if (!existing) {
                byId.set(candidate.id, { ...candidate, sources: [candidate.source] });
                continue;
            }
            existing.sources.push(candidate.source);
            for (const [key, value] of Object.entries(candidate)) {
                if (existing[key] === undefined || existing[key] === null) existing[key] = value;
            }
        }
    }
    return [...byId.values()];
}

export async function discover({ extraPorts = [] } = {}) {
    const notes = [];
    const [docker, listeners, scanned] = await Promise.all([
        dockerCandidates(notes),
        listenerCandidates(),
        scanCandidates(extraPorts),
    ]);
    const merged = merge([docker, envCandidates(), listeners, socketCandidates(), scanned]);

    // A stopped container has no open port; anything else we can probe cheaply.
    await Promise.all(
        merged.map(async (candidate) => {
            if (candidate.socketPath) {
                candidate.status = fs.existsSync(candidate.socketPath) ? 'open' : 'closed';
                return;
            }
            const open = await tcpOpen(candidate.host, candidate.port);
            if (candidate.status === 'stopped' && !open) return;
            candidate.status = open ? 'open' : candidate.status === 'stopped' ? 'stopped' : 'closed';
        }),
    );

    secrets.clear();
    const candidates = merged.map((candidate) => {
        const { _password, ...rest } = candidate;
        if (_password) secrets.set(candidate.id, { password: _password, user: candidate.user });
        return {
            ...rest,
            hasStoredPassword: Boolean(_password),
            needsPassword: !_password,
        };
    });

    candidates.sort((a, b) => {
        const rank = (c) => (c.status === 'open' ? 0 : c.status === 'stopped' ? 1 : 2);
        return rank(a) - rank(b) || a.engine.localeCompare(b.engine) || a.port - b.port;
    });

    if (!candidates.some((c) => c.status === 'open')) {
        notes.push({
            level: 'info',
            source: 'scan',
            message:
                'No database server is currently accepting connections on this machine. Start one, or use the manual connection form.',
        });
    }
    return { candidates, notes, scannedPorts: DEFAULT_PORTS };
}
