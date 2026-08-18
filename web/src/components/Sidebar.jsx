import { useMemo } from 'react';
import { formatCount } from '../lib/format.js';

/**
 * Table index. Search reaches the whole schema, not just what is drawn, so it
 * doubles as the way in: a table outside the current scope can be focused
 * straight from here.
 */
export default function Sidebar({
    schema,
    graph,
    query,
    onQuery,
    selectedId,
    onSelect,
    onFocus,
    scopedSchemas,
    onToggleSchema,
}) {
    const groups = useMemo(() => {
        const needle = query.trim().toLowerCase();
        const matches = (table) =>
            !needle ||
            table.name.toLowerCase().includes(needle) ||
            table.id.toLowerCase().includes(needle) ||
            table.columns.some((column) => column.name.toLowerCase().includes(needle));

        const bySchema = new Map();
        for (const table of schema.tables) {
            if (!matches(table)) continue;
            if (!bySchema.has(table.schema)) bySchema.set(table.schema, []);
            bySchema.get(table.schema).push(table);
        }
        return [...bySchema.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    }, [schema, query]);

    const total = groups.reduce((sum, [, tables]) => sum + tables.length, 0);
    const manyTables = schema.tables.length > 60;

    return (
        <aside className="sidebar">
            <div className="sidebar-search">
                <input
                    id="table-search"
                    type="search"
                    placeholder="Search tables and columns"
                    value={query}
                    onChange={(event) => onQuery(event.target.value)}
                    autoComplete="off"
                />
            </div>

            {schema.schemas.length > 1 && (
                <div className="schema-chips">
                    {schema.schemas.map((name) => (
                        <button
                            key={name}
                            type="button"
                            className={`chip${scopedSchemas.includes(name) ? '' : ' off'}`}
                            onClick={() => onToggleSchema(name)}
                            title={scopedSchemas.includes(name) ? `Hide ${name}` : `Show ${name}`}
                        >
                            {name}
                        </button>
                    ))}
                </div>
            )}

            <div className="sidebar-count">
                {total === schema.tables.length ? `${total} tables` : `${total} of ${schema.tables.length} tables`}
                {manyTables && <span className="sidebar-tip">click = select · double-click = focus</span>}
            </div>

            <div className="table-list">
                {groups.map(([schemaName, tables]) => (
                    <section key={schemaName}>
                        {schema.schemas.length > 1 && (
                            <h3>
                                {schemaName}
                                {!scopedSchemas.includes(schemaName) && <span className="hint-inline">hidden</span>}
                            </h3>
                        )}
                        <ul>
                            {tables.map((table) => {
                                const drawn = graph.nodeById.has(table.id);
                                const rows = formatCount(table.rowEstimate);
                                const degree = graph.degree.get(table.id) || 0;
                                return (
                                    <li key={table.id}>
                                        <button
                                            type="button"
                                            className={`table-item${table.id === selectedId ? ' active' : ''}${
                                                drawn ? '' : ' hidden-table'
                                            }`}
                                            onClick={() => onSelect(table.id)}
                                            onDoubleClick={() => onFocus(table.id)}
                                            title={
                                                drawn
                                                    ? `${table.id} - double-click to focus`
                                                    : `${table.id} - not in the current view; double-click to focus it`
                                            }
                                        >
                                            <span
                                                className={`kind ${table.kind === 'table' ? 'table' : 'view'}${
                                                    graph.hubs.has(table.id) ? ' hub' : ''
                                                }`}
                                            />
                                            <span className="table-name">{table.name}</span>
                                            <span className="table-meta">
                                                {table.columns.length}c{degree ? ` / ${degree}r` : ''}
                                                {rows !== null ? ` / ~${rows}` : ''}
                                            </span>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                ))}
                {!total && <p className="empty">Nothing matches "{query}".</p>}
            </div>

            <footer className="sidebar-footer">
                <span>{schema.stats?.relationCount ?? graph.edges.length} relationships</span>
                {graph.hidden.tables > 0 && <span>{graph.hidden.tables} not drawn</span>}
            </footer>
        </aside>
    );
}
