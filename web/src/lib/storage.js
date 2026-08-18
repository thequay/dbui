/** Node positions, per-database view state and global preferences. */
const POSITIONS_PREFIX = 'dbui.positions.';
const VIEW_PREFIX = 'dbui.view.';
const PREFS_KEY = 'dbui.prefs';

const read = (key, fallback) => {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
    } catch {
        return fallback;
    }
};

const write = (key, value) => {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        /* private mode or quota - layout is a convenience, not state we need */
    }
};

const remove = (key) => {
    try {
        localStorage.removeItem(key);
    } catch {
        /* ignore */
    }
};

export const diagramKey = (schema) =>
    schema ? `${schema.engine}@${schema.host || 'local'}:${schema.port || ''}/${schema.database}` : 'unknown';

/** One layout per (database, scope, detail kind): scope and detail change sizes. */
export const layoutStorageKey = (diagram, scopeKey, layoutKind) => `${diagram}|${scopeKey}|${layoutKind}`;

export const loadPositions = (key) => read(POSITIONS_PREFIX + key, null);
export const savePositions = (key, positions) => write(POSITIONS_PREFIX + key, positions);
export const clearPositions = (key) => remove(POSITIONS_PREFIX + key);

/** Forget every layout of one database (all scopes, all detail levels). */
export function clearAllPositions(diagram) {
    try {
        for (const key of Object.keys(localStorage)) {
            if (key.startsWith(POSITIONS_PREFIX + diagram)) localStorage.removeItem(key);
        }
    } catch {
        /* ignore */
    }
}

export const defaultPrefs = {
    theme: 'light',
    compactTypes: true,
    sidebar: true,
    inspector: true,
    minimap: true,
    hubThreshold: 20,
    rowCap: 22,
    maxNeighbours: 12,
};

export const loadPrefs = () => ({ ...defaultPrefs, ...read(PREFS_KEY, {}) });
export const savePrefs = (prefs) => write(PREFS_KEY, prefs);

/**
 * Per-database view state. Defaults scale with the schema: a 9-table database
 * shows everything, a 344-table one opens on its largest schema with labels off
 * and hub edges folded into chips, because the alternative is the hairball.
 */
export function defaultViewState(schema) {
    const bySchema = new Map();
    for (const table of schema.tables) bySchema.set(table.schema, (bySchema.get(table.schema) || 0) + 1);
    const largest = [...bySchema.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
    const big = schema.tables.length > 60;

    return {
        // A big schema opens on the overview: 116 name-only cards you can read,
        // rather than 116 full cards fitted to 24% zoom.
        detailMode: big ? 'block' : 'auto',
        schemas: big && schema.schemas.length > 1 ? [largest] : schema.schemas,
        showLabels: schema.stats.relationCount <= 150,
        showUnrelated: !big,
        showViews: true,
        hideHubEdges: big,
    };
}

export const loadViewState = (diagram, schema) => ({
    ...defaultViewState(schema),
    ...read(VIEW_PREFIX + diagram, {}),
});

export const saveViewState = (diagram, state) => write(VIEW_PREFIX + diagram, state);
