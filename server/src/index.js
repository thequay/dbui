/** dbui API: discover servers, connect, list databases, introspect schema. */
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discover } from './discovery.js';
import {
    DbError,
    closeAll,
    closeConnection,
    engines,
    getConnection,
    listConnections,
    openConnection,
    poolFor,
    publicView,
} from './connections.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(here, '../../web/dist');
const PORT = Number(process.env.DBUI_PORT) || 4477;

const app = express();
app.use(express.json({ limit: '256kb' }));

/** Async route wrapper - keeps every handler free of try/catch noise. */
const route = (handler) => (req, res, next) => Promise.resolve(handler(req, res)).catch(next);

app.get('/api/health', (req, res) => res.json({ ok: true, connections: listConnections().length }));

app.get(
    '/api/discover',
    route(async (req, res) => {
        const extraPorts = String(req.query.ports || '')
            .split(',')
            .map((value) => Number(value.trim()))
            .filter((value) => Number.isInteger(value) && value > 0 && value < 65536);
        res.json(await discover({ extraPorts }));
    }),
);

app.post(
    '/api/connect',
    route(async (req, res) => {
        const { connection, databases } = await openConnection(req.body || {});
        res.json({ connection: publicView(connection), databases });
    }),
);

app.get(
    '/api/connections',
    route(async (req, res) => res.json({ connections: listConnections() })),
);

app.get(
    '/api/connections/:id/databases',
    route(async (req, res) => {
        const connection = getConnection(req.params.id);
        const pool = await poolFor(connection, connection.bootstrapDatabase);
        res.json({ databases: await engines[connection.engine].listDatabases(pool) });
    }),
);

app.get(
    '/api/connections/:id/schema',
    route(async (req, res) => {
        const connection = getConnection(req.params.id);
        const database = req.query.database || connection.bootstrapDatabase;
        const schemas = String(req.query.schemas || '')
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean);
        const pool = await poolFor(connection, database);
        const started = Date.now();
        const schema = await engines[connection.engine].introspect(pool, { schemas });
        res.json({
            ...schema,
            connectionId: connection.id,
            host: connection.host,
            port: connection.port,
            readAt: new Date().toISOString(),
            readMs: Date.now() - started,
            stats: {
                tableCount: schema.tables.length,
                columnCount: schema.tables.reduce((total, table) => total + table.columns.length, 0),
                relationCount: schema.relations.length,
            },
        });
    }),
);

app.delete(
    '/api/connections/:id',
    route(async (req, res) => res.json({ closed: await closeConnection(req.params.id) })),
);

if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get(/^(?!\/api\/).*/, (req, res) => res.sendFile(path.join(distDir, 'index.html')));
}

app.use((error, req, res, next) => {
    const status = error instanceof DbError ? error.status : 500;
    if (status >= 500) console.error(error);
    res.status(status).json({
        error: {
            message: error.message || 'Unexpected error',
            code: error.code || null,
            needsPassword: Boolean(error.needsPassword),
        },
    });
});

const server = app.listen(PORT, '127.0.0.1', () => {
    console.log(`dbui api listening on http://127.0.0.1:${PORT}`);
    if (!fs.existsSync(distDir)) console.log('web/dist not built - run the Vite dev server for the UI');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
        await closeAll();
        server.close(() => process.exit(0));
    });
}
