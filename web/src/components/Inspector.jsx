import RelationList from './RelationList.jsx';
import { relationsFor } from '../lib/graph.js';
import { formatBytes, formatCount, keyLabel } from '../lib/format.js';

/** Everything about the selected table that the diagram card leaves out. */
export default function Inspector({ schema, graph, tableId, focus, onFocus, onSelect, onPin, onClose }) {
    const table = schema.tables.find((entry) => entry.id === tableId);
    if (!table) return null;
    const { incoming, outgoing } = relationsFor(schema, tableId);
    const rows = formatCount(table.rowEstimate);
    const size = formatBytes(table.sizeBytes);
    const degree = graph?.degree.get(tableId) ?? 0;

    return (
        <aside className="inspector">
            <header>
                <div>
                    <h2>{table.name}</h2>
                    <p className="inspector-sub">
                        {table.schema} / {table.kind}
                        {rows !== null ? ` / ~${rows} rows` : ''}
                        {size ? ` / ${size}` : ''}
                        {degree ? ` / ${degree} relationships` : ''}
                    </p>
                </div>
                <button type="button" className="icon-button" onClick={onClose} title="Close inspector">
                    x
                </button>
            </header>

            <div className="inspector-actions">
                <button
                    type="button"
                    className={focus?.id === tableId ? 'primary' : ''}
                    onClick={() => onFocus(tableId)}
                    title="Draw only this table and its neighbours (E)"
                >
                    {focus?.id === tableId ? `focused / ${focus.hops} hop${focus.hops === 1 ? '' : 's'}` : 'focus'}
                </button>
                {focus?.id === tableId &&
                    [1, 2, 3].map((hops) => (
                        <button
                            key={hops}
                            type="button"
                            className={focus.hops === hops ? 'on' : ''}
                            onClick={() => onFocus(tableId, hops)}
                            title={`${hops} hop${hops === 1 ? '' : 's'}`}
                        >
                            {hops}
                        </button>
                    ))}
                {!graph.nodeById.has(tableId) && <span className="hint">not in the current view</span>}
            </div>

            {table.comment && <p className="inspector-comment">{table.comment}</p>}

            <section>
                <h3>Columns ({table.columns.length})</h3>
                <table className="detail-table">
                    <colgroup>
                        <col className="column" />
                        <col className="type" />
                        <col className="null" />
                        <col className="key" />
                    </colgroup>
                    <thead>
                        <tr>
                            <th>Column</th>
                            <th>Type</th>
                            <th>Null</th>
                            <th>Key</th>
                        </tr>
                    </thead>
                    <tbody>
                        {table.columns.map((column) => (
                            <tr key={column.name}>
                                <td>
                                    <span className={column.isPrimary ? 'pk' : ''}>{column.name}</span>
                                    {column.default && <span className="hint">= {column.default}</span>}
                                    {column.comment && <span className="hint">{column.comment}</span>}
                                </td>
                                <td className="mono">
                                    {column.type}
                                    {column.enumValues?.length && (
                                        <span className="hint">{column.enumValues.join(' | ')}</span>
                                    )}
                                </td>
                                <td>{column.nullable ? 'yes' : 'no'}</td>
                                <td className="mono">{keyLabel(column)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </section>

            {Boolean(outgoing.length) && (
                <section>
                    <h3>References ({outgoing.length})</h3>
                    <RelationList
                        relations={outgoing}
                        direction="outgoing"
                        onSelect={onSelect}
                        onPin={focus ? onPin : null}
                    />
                </section>
            )}

            {Boolean(incoming.length) && (
                <section>
                    <h3>Referenced by ({incoming.length})</h3>
                    <RelationList
                        relations={incoming}
                        direction="incoming"
                        onSelect={onSelect}
                        onPin={focus ? onPin : null}
                    />
                </section>
            )}

            {Boolean(table.indexes.length) && (
                <section>
                    <h3>Indexes ({table.indexes.length})</h3>
                    <ul className="index-list">
                        {table.indexes.map((index) => (
                            <li key={index.name}>
                                <span className="mono">{index.name}</span>
                                <span className="hint">
                                    {index.primary ? 'primary' : index.unique ? 'unique' : 'index'} (
                                    {index.columns.join(', ')})
                                </span>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
        </aside>
    );
}
