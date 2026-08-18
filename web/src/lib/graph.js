/**
 * Turns a schema payload into the geometry the diagram draws.
 *
 * Three things keep a 344-table schema readable, and they all live here:
 *
 *   detail   how much of each table is drawn - `block` (name only), `keys`
 *            (key columns) or `full`. Driven by zoom, overridable by hand.
 *   scope    which tables are drawn at all - a set of schemas, optionally
 *            without the unrelated ones. Foreign keys that leave the scope
 *            become stub chips on the card instead of wires across the canvas.
 *   focus    a table plus everything within N foreign-key hops of it, which
 *            ignores scope entirely. This is how you actually read a big schema.
 *   bundles  a degree cap. A hub table can have 100 relationships, and no
 *            arrangement of 100 cards is readable, so a focus view draws the
 *            most relevant handful and folds the remainder into per-schema
 *            bundle nodes carrying a count. Clicking one pins its members, so
 *            the view grows only where it was asked to.
 *
 * Nodes carry two sizes: the one they render at now, and the one the layout
 * reserves for them (`layout*`/`block*`). Keeping those apart is what lets the
 * detail level change without tables ever overlapping.
 */
import { HEADER_FONT, MONO_FONT, measureText } from './measure.js';
import { keyLabel, shortType } from './format.js';

export const HEADER_H = 34;
export const ROW_H = 28;
export const STUB_H = 21;
export const FOOTER_H = 21;
const CELL_PAD = 22;
const MIN_WIDTH = 150;
const BLOCK_MIN_WIDTH = 132;
const MAX_STUB_CHIPS = 3;
const BLOCK_LABEL_MAX = 26;
const BUNDLE_SAMPLES = 3;
const MAX_BUNDLES_PER_ANCHOR = 6;
const MAX_PREFIX_BUNDLES = 3;
const PREFIX_SPLIT_ABOVE = 12;

export const DETAIL_LEVELS = ['block', 'keys', 'full'];

/**
 * Zoom picks between `keys` and `full` only - the two that share a layout, so
 * the cards never move underneath you.
 *
 * `block` is deliberately NOT reachable from zoom: it has its own compact
 * layout, and a level that both follows the zoom and changes the layout size
 * feeds back into the zoom that fitting produces. A small dead band around the
 * threshold keeps the rows from flickering as you scroll across it.
 */
export const detailForZoom = (zoom, current = null) =>
    zoom >= (current === 'full' ? 0.72 : 0.8) ? 'full' : 'keys';

/** `keys` columns are a subset of `full`, so both share one layout. */
export const layoutKindFor = (detail) => (detail === 'block' ? 'block' : 'detail');

const isKeyColumn = (column) => column.isPrimary || column.isUnique || column.foreignKeys?.length > 0;

/** Global degree and adjacency - a hub is a hub whatever the current scope is. */
export function analyse(schema) {
    const degree = new Map();
    const linked = new Map(schema.tables.map((table) => [table.id, new Set()]));
    for (const relation of schema.relations) {
        degree.set(relation.from.table, (degree.get(relation.from.table) || 0) + 1);
        degree.set(relation.to.table, (degree.get(relation.to.table) || 0) + 1);
        if (relation.selfReference) continue;
        linked.get(relation.from.table)?.add(relation.to.table);
        linked.get(relation.to.table)?.add(relation.from.table);
    }
    return { degree, linked };
}

/** Tables within `hops` foreign-key hops of `id`, nearest first. */
export function neighbourhood(linked, id, hops) {
    const depth = new Map([[id, 0]]);
    let frontier = [id];
    for (let hop = 0; hop < hops; hop += 1) {
        const next = [];
        for (const current of frontier) {
            for (const neighbour of linked.get(current) || []) {
                if (depth.has(neighbour)) continue;
                depth.set(neighbour, hop + 1);
                next.push(neighbour);
            }
        }
        frontier = next;
        if (!next.length) break;
    }
    return depth;
}

function measureRows(rows, table) {
    const typeW = Math.max(0, ...rows.map((row) => measureText(row.type, MONO_FONT))) + CELL_PAD;
    const nameW = Math.max(0, ...rows.map((row) => measureText(row.name, MONO_FONT))) + CELL_PAD;
    const keyW = rows.some((row) => row.keys)
        ? Math.max(...rows.map((row) => measureText(row.keys, MONO_FONT))) + CELL_PAD
        : 0;
    const headerW = measureText(table.name, HEADER_FONT) + 68;
    const bodyW = typeW + nameW + keyW;
    const width = Math.max(MIN_WIDTH, headerW, bodyW);
    return {
        width: Math.round(width),
        cols: {
            type: Math.round(typeW),
            name: Math.round(nameW + (width - bodyW)),
            keys: Math.round(keyW),
        },
    };
}

const toRow = (column, compactTypes) => ({
    column,
    name: column.name,
    type: compactTypes ? shortType(column) : column.type,
    keys: keyLabel(column),
});

export function buildGraph(schema, options = {}) {
    const {
        detail = 'full',
        visibleSchemas = null,
        showViews = true,
        showUnrelated = true,
        compactTypes = true,
        collapsed = {},
        expanded = {},
        focus = null,
        hubThreshold = 20,
        hideHubEdges = false,
        rowCap = 22,
        analysis = null,
        maxNeighbours = 12,
        pinned = [],
    } = options;

    const { degree, linked: linkedAll } = analysis ?? analyse(schema);
    const hubs = new Set([...degree].filter(([, count]) => count >= hubThreshold).map(([id]) => id));
    const byId = new Map(schema.tables.map((table) => [table.id, table]));
    const kindAllowed = (table) => Boolean(table) && (showViews || table.kind === 'table');

    // --- what is on screen -------------------------------------------------
    let visibleIds;
    let focusDepth = null;
    let bundles = [];
    if (focus?.id && byId.has(focus.id)) {
        focusDepth = neighbourhood(linkedAll, focus.id, focus.hops ?? 1);
        const inRange = [...focusDepth.keys()].filter((id) => kindAllowed(byId.get(id)));
        const pinnedSet = new Set(pinned.filter((id) => focusDepth.has(id)));

        // Nearest first, then the structurally important, then alphabetical.
        const ranked = inRange
            .filter((id) => id !== focus.id && !pinnedSet.has(id))
            .sort(
                (a, b) =>
                    focusDepth.get(a) - focusDepth.get(b) ||
                    (degree.get(b) || 0) - (degree.get(a) || 0) ||
                    a.localeCompare(b),
            );

        visibleIds = new Set([focus.id, ...pinnedSet, ...ranked.slice(0, Math.max(0, maxNeighbours))]);
        const withheld = ranked.slice(Math.max(0, maxNeighbours));

        if (withheld.length) {
            // Each withheld table belongs to exactly one anchor: the drawn table
            // closest to the focus that references it.
            const anchorOf = new Map();
            for (const id of withheld) {
                let best = null;
                for (const neighbour of linkedAll.get(id) || []) {
                    if (!visibleIds.has(neighbour)) continue;
                    const depth = focusDepth.get(neighbour) ?? Infinity;
                    if (!best || depth < best.depth || (depth === best.depth && neighbour < best.id)) {
                        best = { id: neighbour, depth };
                    }
                }
                anchorOf.set(id, best?.id ?? focus.id);
            }

            const grouped = new Map();
            for (const [id, anchor] of anchorOf) {
                if (!grouped.has(anchor)) grouped.set(anchor, []);
                grouped.get(anchor).push(id);
            }

            for (const [anchor, members] of grouped) {
                // One bundle per schema, unless a schema brings so many that its
                // name prefixes are the more useful split (audit_*, invoice_*).
                const bySchema = new Map();
                for (const id of members) {
                    const table = byId.get(id);
                    if (!bySchema.has(table.schema)) bySchema.set(table.schema, []);
                    bySchema.get(table.schema).push(id);
                }

                let groups = [];
                for (const [schemaName, ids] of bySchema) {
                    if (ids.length <= PREFIX_SPLIT_ABOVE) {
                        groups.push({ schema: schemaName, label: schemaName, ids });
                        continue;
                    }
                    // A schema that brings dozens of tables splits by name prefix
                    // (audit_*, invoice_*), with the tail kept inside that
                    // schema rather than dumped into a nameless "other".
                    const byPrefix = new Map();
                    for (const id of ids) {
                        const prefix = byId.get(id).name.split('_')[0];
                        if (!byPrefix.has(prefix)) byPrefix.set(prefix, []);
                        byPrefix.get(prefix).push(id);
                    }
                    const prefixGroups = [...byPrefix.entries()].sort(
                        (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
                    );
                    const kept = prefixGroups.slice(0, MAX_PREFIX_BUNDLES).filter(([, group]) => group.length > 1);
                    const tail = prefixGroups.filter((entry) => !kept.includes(entry)).flatMap(([, group]) => group);
                    for (const [prefix, prefixIds] of kept) {
                        groups.push({ schema: schemaName, label: `${prefix}_*`, ids: prefixIds });
                    }
                    if (tail.length) {
                        groups.push({
                            schema: schemaName,
                            label: kept.length ? `${schemaName} (rest)` : schemaName,
                            ids: tail,
                        });
                    }
                }

                groups.sort((a, b) => b.ids.length - a.ids.length || a.label.localeCompare(b.label));
                if (groups.length > MAX_BUNDLES_PER_ANCHOR) {
                    const kept = groups.slice(0, MAX_BUNDLES_PER_ANCHOR - 1);
                    const rest = groups.slice(MAX_BUNDLES_PER_ANCHOR - 1);
                    const schemas = [...new Set(rest.map((group) => group.schema))];
                    kept.push({
                        schema: schemas.length === 1 ? schemas[0] : null,
                        label: schemas.length === 1 ? schemas[0] : `${schemas.length} more schemas`,
                        ids: rest.flatMap((group) => group.ids),
                    });
                    groups = kept;
                }

                for (const group of groups) {
                    bundles.push({
                        id: `bundle:${anchor}:${group.schema ?? 'other'}:${group.label}`,
                        anchor,
                        schema: group.schema,
                        label: group.label,
                        members: group.ids.sort((a, b) => a.localeCompare(b)),
                        depth: (focusDepth.get(anchor) ?? 0) + 1,
                    });
                }
            }
        }
    } else {
        visibleIds = new Set(
            schema.tables
                .filter(
                    (table) =>
                        kindAllowed(table) &&
                        (!visibleSchemas || visibleSchemas.includes(table.schema)) &&
                        (showUnrelated || (degree.get(table.id) || 0) > 0),
                )
                .map((table) => table.id),
        );
    }

    // --- edges, and the stubs that stand in for the ones we drop -----------
    const edges = [];
    /**
     * Every relation between two visible tables, including the hub ones we do not
     * draw. Hiding a wire must not change where the tables sit, or folding hub
     * edges away would scatter everything that referenced the hub.
     */
    const layoutEdges = [];
    const stubs = new Map();
    const stubFor = (id) => {
        if (!stubs.has(id)) stubs.set(id, { out: [], inCount: 0, suppressed: 0 });
        return stubs.get(id);
    };

    for (const relation of schema.relations) {
        const fromVisible = visibleIds.has(relation.from.table);
        const toVisible = visibleIds.has(relation.to.table);
        if (!fromVisible && !toVisible) continue;

        const touchesHub = hubs.has(relation.from.table) || hubs.has(relation.to.table);
        const suppressed = hideHubEdges && touchesHub && !focus && !relation.selfReference;

        if (fromVisible && toVisible) layoutEdges.push(relation);
        if (fromVisible && toVisible && !suppressed) {
            edges.push({ ...relation, hub: touchesHub });
            continue;
        }
        if (fromVisible) {
            const stub = stubFor(relation.from.table);
            stub.out.push({
                name: relation.name,
                table: relation.to.table,
                label: relation.to.table.split('.').pop(),
                qualified: relation.to.table,
                column: relation.from.columns[0],
                hub: hubs.has(relation.to.table),
                offScreen: !toVisible,
            });
            if (suppressed) stub.suppressed += 1;
        }
        if (toVisible) {
            const stub = stubFor(relation.to.table);
            stub.inCount += 1;
            if (suppressed) stub.suppressed += 1;
        }
    }

    // --- cards -------------------------------------------------------------
    const tables = [...visibleIds]
        .map((id) => byId.get(id))
        .sort((a, b) => a.schema.localeCompare(b.schema) || a.name.localeCompare(b.name));

    const nodes = tables.map((table) => {
        const stub = stubs.get(table.id) ?? { out: [], inCount: 0, suppressed: 0 };
        const chips = stub.out.slice(0, MAX_STUB_CHIPS);
        const extraChips = stub.out.length - chips.length;
        const stubLines = chips.length + (extraChips > 0 ? 1 : 0) + (stub.inCount > 0 ? 1 : 0);
        const stubHeight = stubLines * STUB_H;

        const isCollapsed = Boolean(collapsed[table.id]);
        const cap = expanded[table.id] ? Number.POSITIVE_INFINITY : rowCap;

        const source =
            detail === 'block' || isCollapsed ? [] : detail === 'keys' ? table.columns.filter(isKeyColumn) : table.columns;
        const shown = source.slice(0, cap);
        const rows = shown.map((column) => toRow(column, compactTypes));
        // At overview level a card is deliberately name-only: the columns are not
        // "hidden", they are simply not part of this level.
        const hiddenCount = detail === 'block' ? 0 : table.columns.length - shown.length;
        const footerH = hiddenCount > 0 ? FOOTER_H : 0;
        const geometry = rows.length ? measureRows(rows, table) : measureRows([], table);

        // The slot the layout reserves: the card at full detail, so no detail
        // level can ever make two cards overlap.
        const layoutColumns = table.columns.slice(0, cap);
        const layoutRows = layoutColumns.map((column) => toRow(column, compactTypes));
        const layoutGeometry = layoutRows.length ? measureRows(layoutRows, table) : geometry;
        const layoutFooterH = table.columns.length > layoutColumns.length ? FOOTER_H : 0;

        // One 43-character table name would otherwise set the width of every
        // cell in the overview grid, so the block label is truncated.
        const blockLabel =
            table.name.length > BLOCK_LABEL_MAX ? `${table.name.slice(0, BLOCK_LABEL_MAX - 1)}\u2026` : table.name;
        const blockWidth = Math.max(BLOCK_MIN_WIDTH, measureText(blockLabel, HEADER_FONT) + 46);

        return {
            id: table.id,
            table,
            blockLabel,
            rows,
            hiddenCount,
            collapsed: isCollapsed,
            expanded: Boolean(expanded[table.id]),
            capped: table.columns.length > rowCap && !expanded[table.id],
            stubs: { chips, extraChips, inCount: stub.inCount, suppressed: stub.suppressed },
            hub: hubs.has(table.id),
            relationCount: degree.get(table.id) || 0,
            focusDepth: focusDepth?.get(table.id) ?? null,
            width: detail === 'block' ? blockWidth : Math.max(geometry.width, blockWidth),
            height:
                detail === 'block' ? HEADER_H : HEADER_H + rows.length * ROW_H + footerH + stubHeight,
            cols: geometry.cols,
            stubHeight,
            footerH,
            layoutWidth: Math.max(layoutGeometry.width, blockWidth),
            layoutHeight: HEADER_H + layoutRows.length * ROW_H + layoutFooterH + stubHeight,
            blockWidth,
            blockHeight: HEADER_H,
        };
    });

    // --- bundle cards and the single edge each one carries ------------------
    const bundleNodes = bundles.map((bundle) => {
        const memberNames = bundle.members.map((id) => byId.get(id).name);
        const samples = memberNames.slice(0, BUNDLE_SAMPLES);
        const relationCount = schema.relations.filter(
            (relation) =>
                (relation.from.table === bundle.anchor && bundle.members.includes(relation.to.table)) ||
                (relation.to.table === bundle.anchor && bundle.members.includes(relation.from.table)),
        ).length;

        const subtitle = bundle.schema && bundle.schema !== bundle.label ? bundle.schema : null;
        const lines = samples.length + (memberNames.length > samples.length ? 1 : 0) + (subtitle ? 1 : 0);
        const width = Math.max(
            172,
            measureText(bundle.label, HEADER_FONT) + 74,
            ...samples.map((name) => measureText(name, MONO_FONT) + 44),
        );
        const height = HEADER_H + STUB_H * (lines + 1);

        return {
            id: bundle.id,
            bundle: {
                ...bundle,
                subtitle: bundle.schema && bundle.schema !== bundle.label ? bundle.schema : null,
                samples,
                count: bundle.members.length,
                relationCount,
                hidden: memberNames.length - samples.length,
            },
            // A synthetic table keeps every consumer (layout, minimap, sidebar) working.
            table: {
                id: bundle.id,
                schema: bundle.schema ?? byId.get(bundle.anchor).schema,
                name: bundle.label,
                kind: 'bundle',
                columns: [],
                indexes: [],
                primaryKey: [],
                rowEstimate: null,
                sizeBytes: null,
                comment: null,
            },
            blockLabel: bundle.label,
            rows: [],
            hiddenCount: 0,
            collapsed: false,
            expanded: false,
            capped: false,
            stubs: { chips: [], extraChips: 0, inCount: 0, suppressed: 0 },
            hub: false,
            relationCount: bundle.members.length,
            focusDepth: bundle.depth,
            width: Math.round(width),
            height,
            cols: { type: 0, name: Math.round(width), keys: 0 },
            stubHeight: 0,
            footerH: 0,
            layoutWidth: Math.round(width),
            layoutHeight: height,
            blockWidth: Math.round(width),
            blockHeight: HEADER_H,
        };
    });

    for (const node of bundleNodes) {
        const { bundle } = node;
        edges.push({
            id: `edge:${bundle.id}`,
            name: `${bundle.count} table${bundle.count === 1 ? '' : 's'}`,
            bundle: true,
            count: bundle.count,
            from: { table: bundle.id, columns: [] },
            to: { table: bundle.anchor, columns: [] },
            onDelete: null,
            onUpdate: null,
            optional: false,
            selfReference: false,
            hub: false,
        });
    }
    nodes.push(...bundleNodes);

    const nodeById = new Map(nodes.map((node) => [node.id, node]));

    // Anchor each wire on the row that owns the foreign key, where that row is
    // drawn; -1 means "attach to the header" (collapsed card, hidden column,
    // overview level, or a bundle).
    for (const edge of edges) {
        if (edge.bundle) {
            edge.sourceRow = -1;
            edge.targetRow = -1;
            continue;
        }
        const source = nodeById.get(edge.from.table);
        const target = nodeById.get(edge.to.table);
        edge.sourceRow = source ? source.rows.findIndex((row) => row.name === edge.from.columns[0]) : -1;
        edge.targetRow = target ? target.rows.findIndex((row) => row.name === edge.to.columns[0]) : -1;
    }

    // Adjacency follows the relations, not the drawn wires: a hub neighbour is
    // still a neighbour for layout and for highlighting.
    const linked = new Map(nodes.map((node) => [node.id, new Set()]));
    for (const edge of layoutEdges) {
        if (edge.selfReference) continue;
        linked.get(edge.from.table)?.add(edge.to.table);
        linked.get(edge.to.table)?.add(edge.from.table);
    }

    const visibleEdges = new Set(edges.filter((edge) => !edge.bundle).map((edge) => edge.id));
    return {
        nodes,
        nodeById,
        edges,
        layoutEdges,
        bundles: bundleNodes.map((node) => node.bundle),
        linked,
        linkedAll,
        degree,
        hubs,
        detail,
        schemasShown: [...new Set(nodes.map((node) => node.table.schema))].sort(),
        hidden: {
            // Bundle cards are not tables, so they do not count as drawn ones.
            tables: schema.tables.length - tables.length,
            relations: schema.relations.length - visibleEdges.size,
        },
    };
}

/** Edges touching a table, split by direction. */
export function relationsFor(schema, tableId) {
    return {
        outgoing: schema.relations.filter((relation) => relation.from.table === tableId),
        incoming: schema.relations.filter((relation) => relation.to.table === tableId),
    };
}
