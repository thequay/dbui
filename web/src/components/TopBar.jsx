import { useEffect, useRef, useState } from 'react';
import { formatCount } from '../lib/format.js';

const Toggle = ({ label, title, active, onChange }) => (
    <button type="button" className={`toggle${active ? ' on' : ''}`} title={title} onClick={() => onChange(!active)}>
        {label}
    </button>
);

/** Button plus a panel that closes on outside click or Escape. */
function Popover({ label, title, badge, children, align = 'right' }) {
    const [open, setOpen] = useState(false);
    const wrap = useRef(null);

    useEffect(() => {
        if (!open) return undefined;
        const onDown = (event) => {
            if (!wrap.current?.contains(event.target)) setOpen(false);
        };
        const onKey = (event) => event.key === 'Escape' && setOpen(false);
        document.addEventListener('pointerdown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('pointerdown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [open]);

    return (
        <span className="popover-wrap" ref={wrap}>
            <button type="button" className={`toggle${open ? ' on' : ''}`} title={title} onClick={() => setOpen(!open)}>
                {label}
                {badge ? <span className="badge">{badge}</span> : null}
            </button>
            {open && <div className={`popover ${align}`}>{children}</div>}
        </span>
    );
}

export default function TopBar({
    schema,
    connection,
    databases,
    database,
    view,
    onView,
    prefs,
    onPrefs,
    onDetailMode,
    counts,
    focus,
    focusTable,
    onFocusHops,
    onClearFocus,
    onUnpin,
    onDatabase,
    onRefresh,
    onDisconnect,
    onAutoLayout,
    onResetLayout,
    onFit,
    loading,
}) {
    const engine = schema.engine === 'mysql' ? 'MySQL' : 'PostgreSQL';
    const allSchemas = schema.schemas;
    const scoped = view.schemas ?? allSchemas;
    const scopeLabel =
        scoped.length === allSchemas.length
            ? 'all schemas'
            : scoped.length === 1
              ? scoped[0]
              : `${scoped.length} schemas`;

    const setSchemas = (next) => onView({ schemas: next.length ? next : allSchemas });

    return (
        <header className="topbar">
            <div className="topbar-left">
                <span className="brand">dbui</span>
                {databases?.length ? (
                    <select
                        className="database-select"
                        value={database}
                        onChange={(event) => onDatabase(event.target.value)}
                        title="Switch database"
                    >
                        {databases.map((entry) => (
                            <option key={entry.name} value={entry.name}>
                                {entry.name}
                            </option>
                        ))}
                    </select>
                ) : (
                    <span className="database-static">{schema.database}</span>
                )}

                {allSchemas.length > 1 && (
                    <Popover label={scopeLabel} title="Choose which schemas are drawn" align="left">
                        <div className="popover-head">
                            <span>Schemas</span>
                            <span className="popover-actions">
                                <button type="button" onClick={() => setSchemas(allSchemas)}>
                                    all
                                </button>
                            </span>
                        </div>
                        <ul className="schema-menu">
                            {allSchemas.map((name) => {
                                const count = schema.tables.filter((table) => table.schema === name).length;
                                const on = scoped.includes(name);
                                return (
                                    <li key={name}>
                                        <label>
                                            <input
                                                type="checkbox"
                                                checked={on}
                                                onChange={() =>
                                                    setSchemas(
                                                        on
                                                            ? scoped.filter((entry) => entry !== name)
                                                            : [...scoped, name],
                                                    )
                                                }
                                            />
                                            <span className="mono">{name}</span>
                                            <span className="hint">{count}</span>
                                        </label>
                                        <button type="button" className="only" onClick={() => setSchemas([name])}>
                                            only
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    </Popover>
                )}

                {focus ? (
                    <span className="focus-chip">
                        focus <span className="mono">{focusTable?.name ?? focus.id}</span>
                        <span className="hops">
                            {[1, 2, 3].map((hops) => (
                                <button
                                    key={hops}
                                    type="button"
                                    className={focus.hops === hops ? 'on' : ''}
                                    title={`${hops} hop${hops === 1 ? '' : 's'}`}
                                    onClick={() => onFocusHops(hops)}
                                >
                                    {hops}
                                </button>
                            ))}
                        </span>
                        {counts.bundled > 0 && (
                            <span className="folded" title={`${counts.bundled} further tables folded into ${counts.bundles} bundle cards`}>
                                +{counts.bundled} folded
                            </span>
                        )}
                        {onUnpin && (
                            <button type="button" className="clear" title="Undo expanded bundles" onClick={onUnpin}>
                                reset
                            </button>
                        )}
                        <button type="button" className="clear" title="Clear focus (Esc)" onClick={onClearFocus}>
                            ×
                        </button>
                    </span>
                ) : (
                    <span className="topbar-meta">
                        {engine} {schema.serverVersion}
                        {connection ? ` / ${connection.host}:${connection.port}` : ' / sample'}
                    </span>
                )}

                <span className="topbar-meta">
                    {counts.shown === counts.total
                        ? `${counts.total} tables`
                        : `${counts.shown} of ${counts.total} tables`}
                    {' / '}
                    {counts.edges} of {schema.stats.relationCount} relations
                    {' / '}
                    {formatCount(schema.stats.columnCount)} columns
                </span>
            </div>

            <div className="topbar-right">
                <span
                    className="segmented"
                    title="How much of each table to draw. Overview is name-only on its own compact layout; auto follows the zoom between key columns and all of them."
                >
                    {[
                        ['block', 'overview'],
                        ['auto', 'auto'],
                        ['keys', 'keys'],
                        ['full', 'full'],
                    ].map(([mode, label]) => (
                        <button
                            key={mode}
                            type="button"
                            className={view.detailMode === mode ? 'on' : ''}
                            onClick={() => onDetailMode(mode)}
                        >
                            {label}
                        </button>
                    ))}
                </span>

                <span className="divider" />
                <Toggle
                    label="labels"
                    title="Constraint names on relationships"
                    active={view.showLabels}
                    onChange={(value) => onView({ showLabels: value })}
                />
                <Toggle
                    label={`hubs${counts.hubs ? ` ${counts.hubs}` : ''}`}
                    title={`Draw edges for hub tables (${counts.hubs} tables with ${prefs.hubThreshold}+ relationships). Off keeps them as chips.`}
                    active={!view.hideHubEdges}
                    onChange={(value) => onView({ hideHubEdges: !value })}
                />

                <Popover label="view" title="More view options">
                    <div className="popover-head">
                        <span>View</span>
                    </div>
                    <ul className="option-menu">
                        <li>
                            <label>
                                <input
                                    type="checkbox"
                                    checked={prefs.compactTypes}
                                    onChange={(event) => onPrefs({ compactTypes: event.target.checked })}
                                />
                                short type names
                            </label>
                        </li>
                        <li>
                            <label>
                                <input
                                    type="checkbox"
                                    checked={view.showViews}
                                    onChange={(event) => onView({ showViews: event.target.checked })}
                                />
                                include views
                            </label>
                        </li>
                        <li>
                            <label>
                                <input
                                    type="checkbox"
                                    checked={view.showUnrelated}
                                    onChange={(event) => onView({ showUnrelated: event.target.checked })}
                                />
                                tables with no relationships
                            </label>
                        </li>
                        <li>
                            <label>
                                <input
                                    type="checkbox"
                                    checked={prefs.minimap}
                                    onChange={(event) => onPrefs({ minimap: event.target.checked })}
                                />
                                minimap
                            </label>
                        </li>
                        <li>
                            <label>
                                <input
                                    type="checkbox"
                                    checked={prefs.inspector}
                                    onChange={(event) => onPrefs({ inspector: event.target.checked })}
                                />
                                details panel
                            </label>
                        </li>
                        <li>
                            <label>
                                <input
                                    type="checkbox"
                                    checked={prefs.sidebar}
                                    onChange={(event) => onPrefs({ sidebar: event.target.checked })}
                                />
                                table list
                            </label>
                        </li>
                        <li className="menu-row">
                            <span>neighbours drawn</span>
                            <input
                                type="number"
                                min="2"
                                max="80"
                                value={prefs.maxNeighbours}
                                onChange={(event) => onPrefs({ maxNeighbours: Number(event.target.value) || 12 })}
                            />
                        </li>
                        <li className="menu-row">
                            <span>hub threshold</span>
                            <input
                                type="number"
                                min="4"
                                max="200"
                                value={prefs.hubThreshold}
                                onChange={(event) => onPrefs({ hubThreshold: Number(event.target.value) || 20 })}
                            />
                        </li>
                        <li className="menu-row">
                            <span>max rows per card</span>
                            <input
                                type="number"
                                min="4"
                                max="200"
                                value={prefs.rowCap}
                                onChange={(event) => onPrefs({ rowCap: Number(event.target.value) || 22 })}
                            />
                        </li>
                        <li className="menu-row">
                            <button type="button" onClick={onResetLayout}>
                                reset saved layout
                            </button>
                        </li>
                    </ul>
                </Popover>

                <span className="divider" />
                <button type="button" onClick={onFit} title="Fit diagram (F)">
                    fit
                </button>
                <button type="button" onClick={onAutoLayout} title="Re-arrange tables">
                    arrange
                </button>
                <button type="button" onClick={onRefresh} disabled={loading} title="Re-read the schema">
                    {loading ? 'reading...' : 'refresh'}
                </button>
                <button
                    type="button"
                    onClick={() => onPrefs({ theme: prefs.theme === 'dark' ? 'light' : 'dark' })}
                    title="Switch theme"
                >
                    {prefs.theme === 'dark' ? 'light' : 'dark'}
                </button>
                <button type="button" onClick={onDisconnect} title="Close this connection">
                    {connection ? 'disconnect' : 'back'}
                </button>
            </div>
        </header>
    );
}
