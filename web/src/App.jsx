import { useCallback, useEffect, useState } from 'react';
import ConnectView from './views/ConnectView.jsx';
import DiagramView from './views/DiagramView.jsx';
import * as api from './api.js';
import { loadPrefs, savePrefs } from './lib/storage.js';
import sampleSchema from './sample-schema.json';

export default function App() {
    const [prefs, setPrefs] = useState(loadPrefs);
    const [session, setSession] = useState(null); // { connection, databases, database } | { sample: true }
    const [schema, setSchema] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);

    useEffect(() => {
        savePrefs(prefs);
        document.documentElement.dataset.theme = prefs.theme;
    }, [prefs]);

    const updatePrefs = useCallback((patch) => setPrefs((current) => ({ ...current, ...patch })), []);

    const load = useCallback(async (connection, database) => {
        setLoading(true);
        setError(null);
        try {
            setSchema(await api.fetchSchema(connection.id, database));
        } catch (failure) {
            setError(failure.message);
            if (failure.status === 410) {
                setSession(null);
                setSchema(null);
            }
        } finally {
            setLoading(false);
        }
    }, []);

    const openConnection = useCallback(
        (connection, databases, database) => {
            setSession({ connection, databases, database });
            load(connection, database);
        },
        [load],
    );

    const switchDatabase = useCallback(
        (database) => {
            setSession((current) => ({ ...current, database }));
            load(session.connection, database);
        },
        [load, session],
    );

    const disconnect = useCallback(async () => {
        if (session?.connection) await api.disconnect(session.connection.id);
        setSession(null);
        setSchema(null);
        setError(null);
    }, [session]);

    if (!session) {
        return (
            <ConnectView
                initialError={error}
                onConnected={openConnection}
                onSample={() => {
                    setSession({ sample: true, database: sampleSchema.database });
                    setSchema(sampleSchema);
                }}
            />
        );
    }

    if (!schema) {
        return (
            <main className="connect">
                <section className="panel">
                    <h2>{loading ? 'Reading schema...' : 'No schema loaded'}</h2>
                    {error && <p className="error">{error}</p>}
                    {!loading && (
                        <button type="button" className="primary" onClick={disconnect}>
                            Back
                        </button>
                    )}
                </section>
            </main>
        );
    }

    return (
        <>
            {error && (
                <p className="banner error" onClick={() => setError(null)}>
                    {error}
                </p>
            )}
            <DiagramView
                schema={schema}
                connection={session.connection || null}
                databases={session.databases || null}
                database={session.database}
                prefs={prefs}
                onPrefs={updatePrefs}
                onDatabase={switchDatabase}
                onRefresh={() => session.connection && load(session.connection, session.database)}
                onDisconnect={disconnect}
                loading={loading}
            />
        </>
    );
}
