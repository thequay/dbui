import { useEffect, useMemo, useState } from 'react';
import * as api from '../api.js';
import { formatBytes } from '../lib/format.js';

const SOURCE_LABELS = {
    docker: 'docker container',
    listener: 'local process',
    socket: 'unix socket',
    scan: 'open port',
    env: 'environment',
};

const engineName = (engine) => (engine === 'mysql' ? 'MySQL' : 'PostgreSQL');

function Candidate({ candidate, busy, error, onConnect }) {
    const [showForm, setShowForm] = useState(false);
    const [user, setUser] = useState(candidate.user || (candidate.engine === 'mysql' ? 'root' : 'postgres'));
    const [password, setPassword] = useState('');

    const unreachable = candidate.status !== 'open';
    const needsForm = showForm || (error?.needsPassword ?? false);

    return (
        <li className={`candidate${unreachable ? ' unreachable' : ''}`}>
            <div className="candidate-main">
                <span className={`dot ${candidate.status}`} title={candidate.status} />
                <div className="candidate-text">
                    <p className="candidate-title">
                        {engineName(candidate.engine)}
                        <span className="mono">
                            {candidate.socketPath || `${candidate.host}:${candidate.port}`}
                        </span>
                    </p>
                    <p className="candidate-sub">
                        {candidate.sources.map((source) => SOURCE_LABELS[source] || source).join(' + ')}
                        {candidate.label ? ` / ${candidate.label}` : ''}
                        {candidate.hasStoredPassword ? ' / credentials found' : ''}
                        {candidate.statusHint ? ` / ${candidate.statusHint}` : ''}
                    </p>
                </div>
                <div className="candidate-actions">
                    {!needsForm && (
                        <>
                            <button
                                type="button"
                                className="primary"
                                disabled={busy || unreachable}
                                onClick={() => onConnect(candidate, {})}
                            >
                                {busy ? 'Connecting...' : unreachable ? 'Not running' : 'Connect'}
                            </button>
                            {!unreachable && (
                                <button type="button" disabled={busy} onClick={() => setShowForm(true)} title="Connect as a different user">
                                    ...
                                </button>
                            )}
                        </>
                    )}
                </div>
            </div>

            {needsForm && (
                <form
                    className="credentials"
                    onSubmit={(event) => {
                        event.preventDefault();
                        onConnect(candidate, { user, password });
                    }}
                >
                    <label>
                        User
                        <input value={user} onChange={(event) => setUser(event.target.value)} autoComplete="username" />
                    </label>
                    <label>
                        Password
                        <input
                            type="password"
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                            autoComplete="current-password"
                            autoFocus
                        />
                    </label>
                    <button type="submit" className="primary" disabled={busy}>
                        {busy ? 'Connecting...' : 'Connect'}
                    </button>
                </form>
            )}

            {error && <p className="error">{error.message}</p>}
        </li>
    );
}

function ManualForm({ busy, onConnect }) {
    const [form, setForm] = useState({ engine: 'postgres', host: '127.0.0.1', port: 5432, user: 'postgres', password: '', database: '' });
    const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));

    return (
        <form
            className="manual-form"
            onSubmit={(event) => {
                event.preventDefault();
                onConnect(null, { ...form, port: Number(form.port) });
            }}
        >
            <label>
                Engine
                <select
                    value={form.engine}
                    onChange={(event) => {
                        const engine = event.target.value;
                        setForm((current) => ({
                            ...current,
                            engine,
                            port: engine === 'mysql' ? 3306 : 5432,
                            user: engine === 'mysql' ? 'root' : 'postgres',
                        }));
                    }}
                >
                    <option value="postgres">PostgreSQL</option>
                    <option value="mysql">MySQL / MariaDB</option>
                </select>
            </label>
            <label className="grow">
                Host
                <input value={form.host} onChange={set('host')} />
            </label>
            <label className="narrow">
                Port
                <input value={form.port} onChange={set('port')} inputMode="numeric" />
            </label>
            <label>
                User
                <input value={form.user} onChange={set('user')} autoComplete="username" />
            </label>
            <label>
                Password
                <input type="password" value={form.password} onChange={set('password')} autoComplete="current-password" />
            </label>
            <label>
                Database
                <input value={form.database} onChange={set('database')} placeholder="optional" />
            </label>
            <button type="submit" className="primary" disabled={busy}>
                {busy ? 'Connecting...' : 'Connect'}
            </button>
        </form>
    );
}

function DatabasePicker({ connection, databases, busy, onPick, onBack }) {
    const [query, setQuery] = useState('');
    const filtered = useMemo(() => {
        const needle = query.trim().toLowerCase();
        return databases.filter((database) => !needle || database.name.toLowerCase().includes(needle));
    }, [databases, query]);

    return (
        <section className="panel">
            <header className="panel-header">
                <div>
                    <h2>Select a database</h2>
                    <p className="panel-sub">
                        {engineName(connection.engine)} {connection.serverVersion} on{' '}
                        <span className="mono">
                            {connection.host}:{connection.port}
                        </span>{' '}
                        as <span className="mono">{connection.user}</span>
                    </p>
                </div>
                <button type="button" onClick={onBack}>
                    Back
                </button>
            </header>

            {databases.length > 8 && (
                <input
                    className="filter"
                    type="search"
                    placeholder="Filter databases"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                />
            )}

            <ul className="database-list">
                {filtered.map((database) => (
                    <li key={database.name}>
                        <button type="button" disabled={busy} onClick={() => onPick(database.name)}>
                            <span className="database-name">{database.name}</span>
                            <span className="hint">
                                {[
                                    database.owner ? `owner ${database.owner}` : null,
                                    formatBytes(database.sizeBytes),
                                    database.encoding,
                                ]
                                    .filter(Boolean)
                                    .join(' / ')}
                            </span>
                        </button>
                    </li>
                ))}
                {!filtered.length && <li className="empty">No database matches.</li>}
            </ul>
        </section>
    );
}

export default function ConnectView({ onConnected, onSample, initialError }) {
    const [discovery, setDiscovery] = useState({ candidates: [], notes: [], loading: true });
    const [ports, setPorts] = useState('');
    const [busyId, setBusyId] = useState(null);
    const [errors, setErrors] = useState({});
    const [manual, setManual] = useState(false);
    const [session, setSession] = useState(null);

    const scan = async (extraPorts = ports) => {
        setDiscovery((current) => ({ ...current, loading: true }));
        try {
            const result = await api.discover(extraPorts);
            setDiscovery({ ...result, loading: false });
        } catch (error) {
            setDiscovery({ candidates: [], notes: [{ level: 'error', message: error.message }], loading: false });
        }
    };

    useEffect(() => {
        scan('');
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleConnect = async (candidate, overrides) => {
        const key = candidate?.id || 'manual';
        setBusyId(key);
        setErrors((current) => ({ ...current, [key]: null }));
        try {
            const body = candidate
                ? {
                      candidateId: candidate.id,
                      engine: candidate.engine,
                      host: candidate.host,
                      port: candidate.port,
                      socketPath: candidate.socketPath,
                      database: candidate.database || undefined,
                      label: candidate.label,
                      user: overrides.user || candidate.user,
                      ...(overrides.password ? { password: overrides.password } : {}),
                  }
                : overrides;
            const result = await api.connect(body);
            setSession(result);
        } catch (error) {
            setErrors((current) => ({ ...current, [key]: error }));
        } finally {
            setBusyId(null);
        }
    };

    if (session) {
        return (
            <main className="connect">
                <DatabasePicker
                    connection={session.connection}
                    databases={session.databases}
                    busy={busyId === 'pick'}
                    onPick={(database) => {
                        setBusyId('pick');
                        onConnected(session.connection, session.databases, database);
                    }}
                    onBack={() => {
                        api.disconnect(session.connection.id);
                        setSession(null);
                    }}
                />
            </main>
        );
    }

    return (
        <main className="connect">
            <section className="panel">
                <header className="panel-header">
                    <div>
                        <h1>dbui</h1>
                        <p className="panel-sub">Database servers found on this machine</p>
                    </div>
                    <button type="button" onClick={() => scan()} disabled={discovery.loading}>
                        {discovery.loading ? 'Scanning...' : 'Rescan'}
                    </button>
                </header>

                {initialError && <p className="error">{initialError}</p>}

                <ul className="candidate-list">
                    {discovery.candidates.map((candidate) => (
                        <Candidate
                            key={candidate.id}
                            candidate={candidate}
                            busy={busyId === candidate.id}
                            error={errors[candidate.id]}
                            onConnect={handleConnect}
                        />
                    ))}
                    {!discovery.candidates.length && !discovery.loading && (
                        <li className="empty">Nothing found. Connect manually below.</li>
                    )}
                </ul>

                {discovery.notes.map((note) => (
                    <p key={note.message} className={`note ${note.level}`}>
                        {note.message}
                    </p>
                ))}

                <div className="scan-more">
                    <label>
                        Also scan ports
                        <input
                            value={ports}
                            onChange={(event) => setPorts(event.target.value)}
                            placeholder="5455, 15432"
                        />
                    </label>
                    <button type="button" onClick={() => scan()} disabled={discovery.loading}>
                        Scan
                    </button>
                </div>
            </section>

            <section className="panel">
                <header className="panel-header">
                    <h2>Connect manually</h2>
                    <button type="button" onClick={() => setManual((current) => !current)}>
                        {manual ? 'Hide' : 'Show'}
                    </button>
                </header>
                {manual && <ManualForm busy={busyId === 'manual'} onConnect={handleConnect} />}
                {errors.manual && <p className="error">{errors.manual.message}</p>}
            </section>

            <p className="sample-link">
                No server handy? <button type="button" onClick={onSample}>Open the sample schema</button>
            </p>
        </main>
    );
}
