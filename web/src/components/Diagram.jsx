import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import TableNode from './TableNode.jsx';
import BundleNode from './BundleNode.jsx';
import Edge from './Edge.jsx';
import Minimap from './Minimap.jsx';
import { diagramBounds } from '../lib/layout.js';
import { detailForZoom } from '../lib/graph.js';

const MIN_SCALE = 0.05;
const MAX_SCALE = 2.5;
const CULL_ABOVE = 120; // nodes; below this, drawing everything costs less than culling
const TWEEN_ABOVE = 200; // nodes; above this, snap instead of animating a reflow
const TWEEN_MS = 280;

const clampScale = (scale) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/**
 * Positions animate when the layout is swapped underneath (block <-> detail),
 * but must land immediately while a card is being dragged.
 */
function useSettledPositions(target, tweenKey, animate) {
    const [current, setCurrent] = useState(target);
    const frame = useRef(0);
    const key = useRef(tweenKey);
    const latest = useRef(current);
    latest.current = current;

    useEffect(() => {
        if (key.current === tweenKey || !animate) {
            key.current = tweenKey;
            setCurrent(target);
            return undefined;
        }
        key.current = tweenKey;
        const from = latest.current;
        const started = performance.now();
        const step = (now) => {
            const t = Math.min(1, (now - started) / TWEEN_MS);
            const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
            const next = {};
            for (const [id, position] of Object.entries(target)) {
                const start = from[id] || position;
                next[id] = {
                    x: start.x + (position.x - start.x) * eased,
                    y: start.y + (position.y - start.y) * eased,
                };
            }
            setCurrent(next);
            if (t < 1) frame.current = requestAnimationFrame(step);
        };
        frame.current = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame.current);
    }, [target, tweenKey, animate]);

    return current;
}

/** Nodes and edges. Kept apart from the viewport so panning never re-renders them. */
const Content = memo(function Content({
    graph,
    positions,
    clusters,
    selectedId,
    hoverId,
    matchIds,
    showLabels,
    detail,
    cullBox,
    onSelect,
    onFocus,
    onExpandBundle,
    onToggleCollapse,
    onExpandRows,
    onNodePointerDown,
}) {
    const focusId = hoverId || selectedId;
    const related = focusId ? graph.linked.get(focusId) : null;

    const nodeState = (id) => {
        const classes = [];
        if (matchIds && !matchIds.has(id)) classes.push('faded');
        if (matchIds?.has(id)) classes.push('match');
        if (id === selectedId) classes.push('selected');
        if (focusId && id !== focusId && !related?.has(id)) classes.push('dim');
        else if (focusId && related?.has(id)) classes.push('related');
        return classes.join(' ');
    };

    const edgeState = (edge) => {
        const classes = edge.hub ? ['hub'] : [];
        if (focusId) classes.push(edge.from.table === focusId || edge.to.table === focusId ? 'active' : 'dim');
        return classes.join(' ');
    };

    // A table with this many drawn wires gets bus routing instead of a fan.
    const FAN_THRESHOLD = 5;
    const fanNodes = new Map();
    for (const edge of graph.edges) {
        fanNodes.set(edge.from.table, (fanNodes.get(edge.from.table) || 0) + 1);
        fanNodes.set(edge.to.table, (fanNodes.get(edge.to.table) || 0) + 1);
    }
    const fanFor = (edge) => {
        const from = fanNodes.get(edge.from.table) || 0;
        const to = fanNodes.get(edge.to.table) || 0;
        if (Math.max(from, to) < FAN_THRESHOLD) return null;
        return from >= to ? edge.from.table : edge.to.table;
    };

    const onScreen = (node, position) =>
        !cullBox ||
        (position.x < cullBox.right &&
            position.x + node.width > cullBox.left &&
            position.y < cullBox.bottom &&
            position.y + node.height > cullBox.top);

    return (
        <>
            {clusters.length > 1 && (
                <g className="clusters">
                    {clusters.map((cluster) => (
                        <g key={cluster.schema}>
                            <rect
                                className="cluster-frame"
                                x={cluster.x - 26}
                                y={cluster.y - 44}
                                width={cluster.width + 52}
                                height={cluster.height + 70}
                                rx="10"
                            />
                            <text className="cluster-label" x={cluster.x - 14} y={cluster.y - 22}>
                                {`${cluster.schema} · ${cluster.count}`}
                            </text>
                        </g>
                    ))}
                </g>
            )}

            <g className="edges">
                {graph.edges.map((edge) => (
                    <Edge
                        key={edge.id}
                        edge={edge}
                        sourceNode={graph.nodeById.get(edge.from.table)}
                        targetNode={graph.nodeById.get(edge.to.table)}
                        positions={positions}
                        state={edgeState(edge)}
                        showLabel={showLabels}
                        fanId={fanFor(edge)}
                        onSelect={onSelect}
                    />
                ))}
            </g>

            <g className="nodes">
                {graph.nodes.map((node) => {
                    const position = positions[node.id];
                    if (!position || !onScreen(node, position)) return null;
                    if (node.bundle) {
                        return (
                            <BundleNode
                                key={node.id}
                                node={node}
                                x={position.x}
                                y={position.y}
                                state={nodeState(node.id)}
                                onExpand={onExpandBundle}
                                onSelect={onSelect}
                                onPointerDown={onNodePointerDown}
                            />
                        );
                    }
                    return (
                        <TableNode
                            key={node.id}
                            node={node}
                            x={position.x}
                            y={position.y}
                            state={nodeState(node.id)}
                            detail={detail}
                            onSelect={onSelect}
                            onFocus={onFocus}
                            onToggleCollapse={onToggleCollapse}
                            onExpandRows={onExpandRows}
                            onPointerDown={onNodePointerDown}
                        />
                    );
                })}
            </g>
        </>
    );
});

export default function Diagram({
    graph,
    positions,
    clusters = [],
    onPositionsChange,
    selectedId,
    onSelect,
    onFocus,
    onExpandBundle,
    matchIds,
    showLabels,
    showMinimap,
    detail,
    onZoomDetail,
    onToggleCollapse,
    onExpandRows,
    controlRef,
    fitToken,
    layoutKey,
}) {
    const svgRef = useRef(null);
    const wrapRef = useRef(null);
    const [view, setView] = useState({ x: 0, y: 0, k: 1 });
    const [viewport, setViewport] = useState({ width: 0, height: 0 });
    const [hoverId, setHoverId] = useState(null);
    const [panning, setPanning] = useState(false);
    const drag = useRef(null);
    const viewRef = useRef(view);
    viewRef.current = view;

    const settled = useSettledPositions(positions, layoutKey, graph.nodes.length <= TWEEN_ABOVE);

    useEffect(() => {
        const element = wrapRef.current;
        if (!element) return undefined;
        const observer = new ResizeObserver(([entry]) =>
            setViewport({ width: entry.contentRect.width, height: entry.contentRect.height }),
        );
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    // Report the detail level this zoom implies; the owner decides what to do with it.
    const detailRef = useRef(detail);
    detailRef.current = detail;
    useEffect(() => {
        onZoomDetail?.(detailForZoom(view.k, detailRef.current));
    }, [view.k, onZoomDetail]);

    const bounds = useMemo(() => diagramBounds(graph.nodes, settled, detail), [graph.nodes, settled, detail]);

    const fit = useCallback(
        (padding = 60) => {
            const element = wrapRef.current;
            if (!element) return;
            const box = diagramBounds(graph.nodes, positions, detail);
            const width = element.clientWidth;
            const height = element.clientHeight;
            const scale = clampScale(
                Math.min((width - padding * 2) / box.width, (height - padding * 2) / box.height, 1.2),
            );
            setView({
                k: scale,
                x: width / 2 - (box.x + box.width / 2) * scale,
                y: height / 2 - (box.y + box.height / 2) * scale,
            });
        },
        [graph.nodes, positions, detail],
    );

    const centerOn = useCallback(
        (tableId, scale) => {
            const element = wrapRef.current;
            const node = graph.nodeById.get(tableId);
            const position = positions[tableId];
            if (!element || !node || !position) return;
            const k = clampScale(scale ?? Math.max(viewRef.current.k, 0.8));
            setView({
                k,
                x: element.clientWidth / 2 - (position.x + node.width / 2) * k,
                y: element.clientHeight / 2 - (position.y + node.height / 2) * k,
            });
        },
        [graph.nodeById, positions],
    );

    const zoomTo = useCallback((scale) => {
        const element = wrapRef.current;
        if (!element) return;
        const { x, y, k } = viewRef.current;
        const next = clampScale(scale);
        const cx = element.clientWidth / 2;
        const cy = element.clientHeight / 2;
        setView({ k: next, x: cx - ((cx - x) / k) * next, y: cy - ((cy - y) / k) * next });
    }, []);

    const centerWorld = useCallback((worldX, worldY) => {
        const element = wrapRef.current;
        if (!element) return;
        const { k } = viewRef.current;
        setView({ k, x: element.clientWidth / 2 - worldX * k, y: element.clientHeight / 2 - worldY * k });
    }, []);

    useImperativeHandle(controlRef, () => ({ fit, centerOn, zoomTo, scale: () => viewRef.current.k }), [
        fit,
        centerOn,
        zoomTo,
    ]);

    // Fit once a diagram is laid out, and again whenever a different one loads.
    const positioned = graph.nodes.length > 0 && graph.nodes.every((node) => positions[node.id]);
    const fitKey = positioned ? `${fitToken}:${graph.nodes.length}` : null;
    const fittedFor = useRef(null);
    useLayoutEffect(() => {
        if (!fitKey || fittedFor.current === fitKey) return;
        fittedFor.current = fitKey;
        fit();
    }, [fitKey, fit]);

    // Wheel must be non-passive to keep the page from scrolling underneath.
    useEffect(() => {
        const element = wrapRef.current;
        if (!element) return undefined;
        const onWheel = (event) => {
            event.preventDefault();
            const rect = element.getBoundingClientRect();
            const px = event.clientX - rect.left;
            const py = event.clientY - rect.top;
            if (event.shiftKey && !event.ctrlKey) {
                setView((current) => ({ ...current, x: current.x - event.deltaY }));
                return;
            }
            const intensity = event.ctrlKey || event.metaKey ? 0.012 : 0.0018;
            setView((current) => {
                const k = clampScale(current.k * Math.exp(-event.deltaY * intensity));
                const ratio = k / current.k;
                return { k, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio };
            });
        };
        element.addEventListener('wheel', onWheel, { passive: false });
        return () => element.removeEventListener('wheel', onWheel);
    }, []);

    const onNodePointerDown = useCallback(
        (event, node) => {
            if (event.button !== 0) return;
            event.stopPropagation();

            drag.current = {
                type: 'node',
                id: node.id,
                startX: event.clientX,
                startY: event.clientY,
                origin: positions[node.id],
                moved: false,
            };
            event.currentTarget.setPointerCapture?.(event.pointerId);
        },
        [positions],
    );

    const onBackgroundPointerDown = (event) => {
        if (event.button !== 0 && event.button !== 1) return;

        drag.current = {
            type: 'pan',
            startX: event.clientX,
            startY: event.clientY,
            origin: viewRef.current,
            moved: false,
        };
        svgRef.current?.setPointerCapture?.(event.pointerId);
        setPanning(true);
    };

    const onPointerMove = (event) => {
        const current = drag.current;
        if (!current) return;
        const dx = event.clientX - current.startX;
        const dy = event.clientY - current.startY;
        if (!current.moved && Math.hypot(dx, dy) < 3) return;
        current.moved = true;
        if (current.type === 'pan') {
            setView({ ...viewRef.current, x: current.origin.x + dx, y: current.origin.y + dy });
        } else {
            const k = viewRef.current.k;
            onPositionsChange({
                ...positions,
                [current.id]: {
                    x: Math.round((current.origin.x + dx / k) / 5) * 5,
                    y: Math.round((current.origin.y + dy / k) / 5) * 5,
                },
            });
        }
    };

    const onPointerUp = () => {
        drag.current = null;
        setPanning(false);
    };

    // Culling box in world units, snapped so it only changes every half screen.
    const cullBox = useMemo(() => {
        if (graph.nodes.length <= CULL_ABOVE || !viewport.width) return null;
        const margin = 400;
        const snap = 500;
        const left = -view.x / view.k - margin;
        const top = -view.y / view.k - margin;
        return {
            left: Math.floor(left / snap) * snap,
            top: Math.floor(top / snap) * snap,
            right: Math.ceil((left + viewport.width / view.k + margin * 2) / snap) * snap,
            bottom: Math.ceil((top + viewport.height / view.k + margin * 2) / snap) * snap,
        };
    }, [graph.nodes.length, view, viewport]);

    return (
        <div className="diagram" ref={wrapRef}>
            <div
                className="diagram-grid"
                style={{
                    backgroundSize: `${24 * view.k}px ${24 * view.k}px, ${24 * view.k}px ${24 * view.k}px, ${
                        120 * view.k
                    }px ${120 * view.k}px, ${120 * view.k}px ${120 * view.k}px`,
                    backgroundPosition: `${view.x}px ${view.y}px`,
                }}
            />
            <svg
                ref={svgRef}
                className={`diagram-svg${panning ? ' panning' : ''}`}
                onPointerDown={onBackgroundPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onMouseOver={(event) => setHoverId(event.target.closest?.('g.node')?.dataset?.id || null)}
                onMouseOut={() => setHoverId(null)}
                onClick={() => onSelect(null)}
            >
                <g className={`canvas detail-${detail}`} transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
                    <Content
                        graph={graph}
                        positions={settled}
                        clusters={clusters}
                        selectedId={selectedId}
                        hoverId={hoverId}
                        matchIds={matchIds}
                        showLabels={showLabels && view.k > 0.5}
                        detail={detail}
                        cullBox={cullBox}
                        onSelect={onSelect}
                        onFocus={onFocus}
                        onExpandBundle={onExpandBundle}
                        onToggleCollapse={onToggleCollapse}
                        onExpandRows={onExpandRows}
                        onNodePointerDown={onNodePointerDown}
                    />
                </g>
            </svg>

            {showMinimap && (
                <Minimap
                    nodes={graph.nodes}
                    positions={settled}
                    bounds={bounds}
                    view={view}
                    viewport={viewport}
                    detail={detail}
                    onJump={centerWorld}
                />
            )}

            <div className="zoom-controls">
                <span className={`detail-chip ${detail}`} title="Current detail level">
                    {detail === 'block' ? 'overview' : detail}
                </span>
                <button type="button" className="zoom-fit" onClick={() => fit()} title="Fit diagram (F)">
                    Fit
                </button>
                <input
                    type="range"
                    min={MIN_SCALE * 100}
                    max={MAX_SCALE * 100}
                    value={Math.round(view.k * 100)}
                    onChange={(event) => zoomTo(Number(event.target.value) / 100)}
                    aria-label="Zoom"
                />
                <span className="zoom-value">{Math.round(view.k * 100)}%</span>
            </div>
        </div>
    );
}
