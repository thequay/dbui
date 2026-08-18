import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Diagram from '../components/Diagram.jsx';
import Sidebar from '../components/Sidebar.jsx';
import Inspector from '../components/Inspector.jsx';
import TopBar from '../components/TopBar.jsx';
import { analyse, buildGraph, layoutKindFor, neighbourhood } from '../lib/graph.js';
import { autoLayout } from '../lib/layout.js';
import {
    clearAllPositions,
    diagramKey,
    layoutStorageKey,
    loadPositions,
    loadViewState,
    savePositions,
    saveViewState,
} from '../lib/storage.js';

const CROWDED_FOCUS = 24;

export default function DiagramView({
    schema,
    connection,
    databases,
    database,
    prefs,
    onPrefs,
    onDatabase,
    onRefresh,
    onDisconnect,
    loading,
}) {
    const storageKey = diagramKey(schema);
    const [view, setView] = useState(() => loadViewState(storageKey, schema));
    const [selectedId, setSelectedId] = useState(null);
    const [focus, setFocus] = useState(null);
    /** Tables pinned into a focus view by expanding a bundle. */
    const [pinned, setPinned] = useState([]);
    const [query, setQuery] = useState('');
    const [collapsed, setCollapsed] = useState({});
    const [expanded, setExpanded] = useState({});
    const [zoomDetail, setZoomDetail] = useState('full');
    const detailBeforeFocus = useRef(null);
    const [seed, setSeed] = useState(7);
    const [layouts, setLayouts] = useState({});
    const control = useRef(null);
    /** Camera move to run once the layout it refers to has been computed. */
    const pendingMove = useRef(null);

    // A different database is a different diagram: reset everything view-ish.
    const loadedKey = useRef(storageKey);
    if (loadedKey.current !== storageKey) {
        loadedKey.current = storageKey;
        setView(loadViewState(storageKey, schema));
        setSelectedId(null);
        setFocus(null);
        setCollapsed({});
        setExpanded({});
        setPinned([]);
        setLayouts({});
    }

    useEffect(() => saveViewState(storageKey, view), [storageKey, view]);
    const updateView = useCallback((patch) => setView((current) => ({ ...current, ...patch })), []);

    const analysis = useMemo(() => analyse(schema), [schema]);

    /**
     * How big a focus view is has to be measured straight off the adjacency, not
     * off the built graph: the graph depends on the detail level, so reading its
     * size back to choose that level would be circular.
     */
    const focusSize = useMemo(
        () => (focus ? neighbourhood(analysis.linked, focus.id, focus.hops).size : 0),
        [focus, analysis],
    );
    // How many cards a focus view will actually draw, given the neighbour cap.
    const focusDrawn = focus ? Math.min(focusSize, 1 + prefs.maxNeighbours + pinned.length) : 0;
    const detail =
        view.detailMode === 'auto'
            ? focus
                ? focusDrawn > CROWDED_FOCUS
                    ? 'block' // expanded far enough that only names still fit
                    : 'keys' // a focus view is about relationships, not every column
                : zoomDetail
            : view.detailMode;

    const graph = useMemo(
        () =>
            buildGraph(schema, {
                detail,
                analysis,
                visibleSchemas: view.schemas,
                showViews: view.showViews,
                showUnrelated: view.showUnrelated,
                hideHubEdges: view.hideHubEdges,
                compactTypes: prefs.compactTypes,
                hubThreshold: prefs.hubThreshold,
                rowCap: prefs.rowCap,
                collapsed,
                expanded,
                focus,
                pinned,
                maxNeighbours: prefs.maxNeighbours,
            }),
        [
            schema,
            detail,
            analysis,
            view,
            prefs.compactTypes,
            prefs.hubThreshold,
            prefs.rowCap,
            collapsed,
            expanded,
            focus,
            pinned,
            prefs.maxNeighbours,
        ],
    );

    /**
     * Layouts are cached per (scope, detail kind). `block` gets its own compact
     * arrangement - that is what makes the zoomed-out overview readable - while
     * `keys` and `full` share one, since key columns are a subset of all columns.
     */
    const layoutKind = layoutKindFor(detail);
    const scopeKey = focus
        ? `focus:${focus.id}:${focus.hops}:${pinned.length}:${detail}`
        : [
              (view.schemas ?? schema.schemas).join('+'),
              view.showViews ? 'v' : '',
              view.showUnrelated ? 'u' : '',
              view.hideHubEdges ? 'h' : '',
          ].join('|');
    const layoutId = `${scopeKey}::${layoutKind}`;
    // Fitting is for a new scope. Changing detail level keeps you where you are,
    // and the handler below decides where that is.
    const fitToken = focus ? `focus:${focus.id}:${focus.hops}:${pinned.length}` : scopeKey;
    const persistKey = layoutStorageKey(storageKey, scopeKey, layoutKind);
    const nodeCount = graph.nodes.length;

    useEffect(() => {
        setLayouts((current) => {
            if (current[layoutId]) return current;
            // Focus views are transient: laid out fresh, never stored.
            const saved = focus ? null : loadPositions(persistKey);
            const complete = saved && graph.nodes.every((node) => saved[node.id]);
            const computed = autoLayout(graph, { seed, mode: focus ? 'focus' : layoutKind });
            return {
                ...current,
                [layoutId]: complete ? { positions: saved, clusters: computed.clusters } : computed,
            };
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [layoutId, nodeCount, persistKey]);

    const layout = layouts[layoutId] ?? { positions: {}, clusters: [] };

    useEffect(() => {
        if (!pendingMove.current || !layouts[layoutId]) return;
        const move = pendingMove.current;
        pendingMove.current = null;
        requestAnimationFrame(() => {
            if (move.fit || !move.anchor) control.current?.fit();
            else control.current?.centerOn(move.anchor, move.zoom);
        });
    }, [layoutId, layouts]);

    const persist = useRef(null);
    const handlePositions = useCallback(
        (next) => {
            setLayouts((current) => ({ ...current, [layoutId]: { ...current[layoutId], positions: next } }));
            if (focus) return; // a focus arrangement is throwaway
            clearTimeout(persist.current);
            persist.current = setTimeout(() => savePositions(persistKey, next), 400);
        },
        [layoutId, persistKey, focus],
    );

    const relayout = useCallback(
        (nextSeed) => {
            const computed = autoLayout(graph, { seed: nextSeed, mode: focus ? 'focus' : layoutKind });
            setSeed(nextSeed);
            setLayouts((current) => ({ ...current, [layoutId]: computed }));
            if (!focus) savePositions(persistKey, computed.positions);
            requestAnimationFrame(() => control.current?.fit());
        },
        [graph, layoutKind, layoutId, persistKey, focus],
    );

    const resetLayout = useCallback(() => {
        clearAllPositions(storageKey);
        setLayouts({});
        setSeed(7);
        requestAnimationFrame(() => control.current?.fit());
    }, [storageKey]);

    const matchIds = useMemo(() => {
        const needle = query.trim().toLowerCase();
        if (!needle) return null;
        const ids = new Set();
        for (const node of graph.nodes) {
            if (
                node.table.name.toLowerCase().includes(needle) ||
                node.table.columns.some((column) => column.name.toLowerCase().includes(needle))
            ) {
                ids.add(node.id);
            }
        }
        return ids;
    }, [graph.nodes, query]);

    const select = useCallback((id, { center = false } = {}) => {
        setSelectedId(id);
        if (id && center) control.current?.centerOn(id);
    }, []);

    const expandBundle = useCallback(
        (bundleId) => {
            const bundle = graph.nodes.find((node) => node.id === bundleId)?.bundle;
            if (!bundle) return;
            setPinned((current) => [...new Set([...current, ...bundle.members])]);
            pendingMove.current = { anchor: bundle.anchor, zoom: 0.7 };
        },
        [graph.nodes],
    );

    const focusOn = useCallback(
        (id, hops) => {
            if (!id) return;
            setFocus((current) => {
                if (current?.id !== id) setPinned([]);
                return { id, hops: hops ?? current?.hops ?? 1 };
            });
            setSelectedId(id);
            // Focusing is a request to read a table, so leave the name-only overview.
            setView((current) => {
                if (current.detailMode !== 'block') return current;
                detailBeforeFocus.current = current.detailMode;
                return { ...current, detailMode: 'auto' };
            });
            pendingMove.current = { anchor: id, zoom: 0.9 };
        },
        [],
    );

    const clearFocus = useCallback(() => {
        setFocus(null);
        setPinned([]);
        if (detailBeforeFocus.current) {
            const previous = detailBeforeFocus.current;
            detailBeforeFocus.current = null;
            setView((current) => ({ ...current, detailMode: previous }));
        }
        pendingMove.current = { fit: true };
    }, []);

    const openTable = useCallback(
        (id) => (graph.nodeById.has(id) ? select(id, { center: true }) : focusOn(id)),
        [graph.nodeById, select, focusOn],
    );

    useEffect(() => {
        const onKeyDown = (event) => {
            const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName);
            if (event.key === 'Escape') {
                if (typing) event.target.blur();
                else if (focus) clearFocus();
                else setSelectedId(null);
                return;
            }
            if (typing) return;
            if (event.key === '/') {
                event.preventDefault();
                document.getElementById('table-search')?.focus();
            } else if (event.key === 'f') {
                control.current?.fit();
            } else if (event.key === 'e' && selectedId) {
                focusOn(selectedId);
            } else if (event.key === '+' || event.key === '=') {
                control.current?.zoomTo(control.current.scale() * 1.2);
            } else if (event.key === '-') {
                control.current?.zoomTo(control.current.scale() / 1.2);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [focus, selectedId, focusOn, clearFocus]);

    const bundled = (graph.bundles ?? []).reduce((sum, bundle) => sum + bundle.count, 0);
    const counts = {
        total: schema.stats.tableCount,
        shown: graph.nodes.length - (graph.bundles?.length ?? 0),
        edges: graph.edges.filter((edge) => !edge.bundle).length,
        hubs: graph.hubs.size,
        bundles: graph.bundles?.length ?? 0,
        bundled,
        pinned: pinned.length,
    };

    return (
        <div className="layout">
            <TopBar
                schema={schema}
                connection={connection}
                databases={databases}
                database={database}
                view={view}
                onView={updateView}
                prefs={prefs}
                onPrefs={onPrefs}
                onDetailMode={(mode) => {
                    // The overview is built to fit. The detailed levels are not - 110
                    // full cards fit at 13% - so they open at reading zoom on the
                    // selection, or on the busiest table if nothing is selected.
                    pendingMove.current =
                        mode === 'block'
                            ? { fit: true }
                            : {
                                  anchor:
                                      selectedId ??
                                      [...graph.nodes].sort((a, b) => b.relationCount - a.relationCount)[0]?.id,
                                  zoom: 0.9,
                              };
                    updateView({ detailMode: mode });
                }}
                counts={counts}
                onUnpin={pinned.length ? () => setPinned([]) : null}
                focus={focus}
                focusTable={focus ? schema.tables.find((table) => table.id === focus.id) : null}
                onFocusHops={(hops) => {
                    pendingMove.current = { anchor: focus.id, zoom: 0.9 };
                    setFocus((current) => ({ ...current, hops }));
                }}
                onClearFocus={clearFocus}
                onDatabase={onDatabase}
                onRefresh={onRefresh}
                onDisconnect={onDisconnect}
                onAutoLayout={() => relayout(seed + 1)}
                onResetLayout={resetLayout}
                onFit={() => control.current?.fit()}
                loading={loading}
            />

            <div className="workspace">
                {prefs.sidebar && (
                    <Sidebar
                        schema={schema}
                        graph={graph}
                        query={query}
                        onQuery={setQuery}
                        selectedId={selectedId}
                        onSelect={openTable}
                        onFocus={focusOn}
                        scopedSchemas={view.schemas ?? schema.schemas}
                        onToggleSchema={(name) => {
                            const scoped = view.schemas ?? schema.schemas;
                            const next = scoped.includes(name)
                                ? scoped.filter((entry) => entry !== name)
                                : [...scoped, name];
                            updateView({ schemas: next.length ? next : schema.schemas });
                        }}
                    />
                )}

                <Diagram
                    graph={graph}
                    positions={layout.positions}
                    clusters={focus ? [] : layout.clusters}
                    onPositionsChange={handlePositions}
                    selectedId={selectedId}
                    onSelect={select}
                    onFocus={focusOn}
                    onExpandBundle={expandBundle}
                    matchIds={matchIds}
                    showLabels={view.showLabels}
                    showMinimap={prefs.minimap}
                    detail={detail}
                    onZoomDetail={setZoomDetail}
                    onToggleCollapse={(id) => setCollapsed((current) => ({ ...current, [id]: !current[id] }))}
                    onExpandRows={(id) => setExpanded((current) => ({ ...current, [id]: true }))}
                    controlRef={control}
                    fitToken={fitToken}
                    layoutKey={layoutId}
                />

                {prefs.inspector && selectedId && (
                    <Inspector
                        schema={schema}
                        graph={graph}
                        tableId={selectedId}
                        focus={focus}
                        onFocus={focusOn}
                        onPin={(ids) => setPinned((current) => [...new Set([...current, ...ids])])}
                        onSelect={openTable}
                        onClose={() => setSelectedId(null)}
                    />
                )}
            </div>
        </div>
    );
}
