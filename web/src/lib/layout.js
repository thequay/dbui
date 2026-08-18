/**
 * Automatic diagram layout, in two modes.
 *
 *   detail  cards at full size: force-directed inside each schema (springs
 *           along foreign keys, repulsion, then rectangle separation), the
 *           schemas shelf-packed. What you read when zoomed in.
 *   block   name-only cards: a tight grid per schema. A 116-table schema is
 *           ~2000x1200 instead of ~4500x4000, which is the difference between
 *           an overview you can read and one you can't.
 *   focus   layered columns: the focused table, then each hop to its right.
 *
 * Both are deterministic: same schema and seed, same picture.
 */
const GROUP_GAP = 64;
const NODE_GAP = 42;
const BLOCK_GAP = 16;
const GRID = 10;

const mulberry32 = (seed) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const sizeOf = (node, mode) => {
    if (mode === 'block') return { width: node.blockWidth, height: node.blockHeight };
    // `drawn` is what is on screen right now; `detail` is the slot reserved for a
    // card at full detail, so switching detail level can never cause an overlap.
    if (mode === 'drawn') return { width: node.width, height: node.height };
    return { width: node.layoutWidth, height: node.layoutHeight };
};

/** Shelf-packs boxes left to right, wrapping at maxWidth. */
function packBoxes(boxes, maxWidth, gap) {
    let rowX = 0;
    let rowY = 0;
    let rowHeight = 0;
    let widest = 0;
    for (const box of boxes) {
        if (rowX > 0 && rowX + box.width > maxWidth) {
            rowX = 0;
            rowY += rowHeight + gap;
            rowHeight = 0;
        }
        box.x = rowX;
        box.y = rowY;
        rowX += box.width + gap;
        rowHeight = Math.max(rowHeight, box.height);
        widest = Math.max(widest, rowX - gap);
    }
    return { width: widest, height: rowY + rowHeight };
}

function connectedComponents(nodes, edges) {
    const parent = new Map(nodes.map((node) => [node.id, node.id]));
    const find = (id) => {
        while (parent.get(id) !== id) {
            parent.set(id, parent.get(parent.get(id)));
            id = parent.get(id);
        }
        return id;
    };
    for (const edge of edges) {
        if (!parent.has(edge.from.table) || !parent.has(edge.to.table)) continue;
        const a = find(edge.from.table);
        const b = find(edge.to.table);
        if (a !== b) parent.set(a, b);
    }
    const groups = new Map();
    for (const node of nodes) {
        const root = find(node.id);
        if (!groups.has(root)) groups.set(root, []);
        groups.get(root).push(node);
    }
    return [...groups.values()].sort((a, b) => b.length - a.length);
}

function seedPositions(group, adjacency, random, mode) {
    const ranks = new Map();
    const ordered = [...group].sort((a, b) => (adjacency.get(b.id)?.size || 0) - (adjacency.get(a.id)?.size || 0));
    ranks.set(ordered[0].id, 0);
    const queue = [ordered[0].id];
    const inGroup = new Set(group.map((node) => node.id));
    while (queue.length) {
        const id = queue.shift();
        for (const next of adjacency.get(id) || []) {
            if (ranks.has(next) || !inGroup.has(next)) continue;
            ranks.set(next, ranks.get(id) + 1);
            queue.push(next);
        }
    }
    const byRank = new Map();
    for (const node of group) {
        const rank = ranks.get(node.id) ?? 0;
        if (!byRank.has(rank)) byRank.set(rank, []);
        byRank.get(rank).push(node);
    }
    const positions = new Map();
    for (const [rank, members] of byRank) {
        const total = members.reduce((sum, node) => sum + sizeOf(node, mode).height + 60, 0);
        let y = -total / 2;
        for (const node of members) {
            positions.set(node.id, {
                x: rank * 300 + (random() - 0.5) * 40,
                y: y + (random() - 0.5) * 40,
                vx: 0,
                vy: 0,
            });
            y += sizeOf(node, mode).height + 60;
        }
    }
    return positions;
}

/**
 * Repulsion over a spatial hash rather than every pair: at 344 tables the
 * naive version is 59k pairs per iteration, this is roughly 9 neighbours each.
 */
function repel(group, positions, mode, strength) {
    const cell = 340;
    const buckets = new Map();
    for (const node of group) {
        const position = positions.get(node.id);
        const key = `${Math.floor(position.x / cell)}:${Math.floor(position.y / cell)}`;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(node);
    }
    for (const node of group) {
        const a = positions.get(node.id);
        const sizeA = sizeOf(node, mode);
        const cx = Math.floor(a.x / cell);
        const cy = Math.floor(a.y / cell);
        for (let dx = -1; dx <= 1; dx += 1) {
            for (let dy = -1; dy <= 1; dy += 1) {
                for (const other of buckets.get(`${cx + dx}:${cy + dy}`) || []) {
                    if (other.id === node.id) continue;
                    const b = positions.get(other.id);
                    const sizeB = sizeOf(other, mode);
                    const ox = a.x + sizeA.width / 2 - (b.x + sizeB.width / 2);
                    const oy = a.y + sizeA.height / 2 - (b.y + sizeB.height / 2);
                    const distanceSq = ox * ox + oy * oy || 1;
                    const reach = (sizeA.width + sizeB.width + sizeA.height + sizeB.height) * 0.85;
                    if (distanceSq > reach * reach) continue;
                    const distance = Math.sqrt(distanceSq);
                    const push = ((reach * reach) / distanceSq) * strength;
                    a.vx += (ox / distance) * push;
                    a.vy += (oy / distance) * push;
                }
            }
        }
    }
}

function relax(group, edges, positions, mode, iterations) {
    const members = new Set(group.map((node) => node.id));
    const sizes = new Map(group.map((node) => [node.id, sizeOf(node, mode)]));
    const local = edges.filter(
        (edge) => members.has(edge.from.table) && members.has(edge.to.table) && !edge.selfReference,
    );

    for (let step = 0; step < iterations; step += 1) {
        const cooling = 1 - step / iterations;

        for (const edge of local) {
            const a = positions.get(edge.from.table);
            const b = positions.get(edge.to.table);
            const sizeA = sizes.get(edge.from.table);
            const sizeB = sizes.get(edge.to.table);
            const dx = b.x + sizeB.width / 2 - (a.x + sizeA.width / 2);
            const dy = b.y + sizeB.height / 2 - (a.y + sizeA.height / 2);
            const distance = Math.hypot(dx, dy) || 1;
            const ideal = (sizeA.width + sizeB.width) / 2 + (mode === 'block' ? 60 : 110);
            const force = ((distance - ideal) / distance) * 0.12 * cooling;
            a.vx += dx * force;
            a.vy += dy * force;
            b.vx -= dx * force;
            b.vy -= dy * force;
        }

        repel(group, positions, mode, 0.9 * cooling);

        for (const node of group) {
            const position = positions.get(node.id);
            position.x += Math.max(-40, Math.min(40, position.vx));
            position.y += Math.max(-40, Math.min(40, position.vy));
            position.vx *= 0.55;
            position.vy *= 0.55;
        }
    }
}

function separate(group, positions, mode, passes = 60) {
    for (let pass = 0; pass < passes; pass += 1) {
        let moved = false;
        for (let i = 0; i < group.length; i += 1) {
            for (let j = i + 1; j < group.length; j += 1) {
                const a = positions.get(group[i].id);
                const b = positions.get(group[j].id);
                const sizeA = sizeOf(group[i], mode);
                const sizeB = sizeOf(group[j], mode);
                const overlapX =
                    Math.min(a.x + sizeA.width + NODE_GAP, b.x + sizeB.width + NODE_GAP) - Math.max(a.x, b.x);
                const overlapY =
                    Math.min(a.y + sizeA.height + NODE_GAP, b.y + sizeB.height + NODE_GAP) - Math.max(a.y, b.y);
                if (overlapX <= 0 || overlapY <= 0) continue;
                moved = true;
                if (overlapX < overlapY) {
                    const shift = (overlapX / 2) * (a.x < b.x ? -1 : 1);
                    a.x += shift;
                    b.x -= shift;
                } else {
                    const shift = (overlapY / 2) * (a.y < b.y ? -1 : 1);
                    a.y += shift;
                    b.y -= shift;
                }
            }
        }
        if (!moved) break;
    }
}

const boundsOfGroup = (group, positions, mode) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of group) {
        const position = positions.get(node.id);
        const size = sizeOf(node, mode);
        minX = Math.min(minX, position.x);
        minY = Math.min(minY, position.y);
        maxX = Math.max(maxX, position.x + size.width);
        maxY = Math.max(maxY, position.y + size.height);
    }
    return { minX, minY, width: maxX - minX, height: maxY - minY };
};

/**
 * Name-only cards packed into rows of roughly equal width, aiming at 4:3.
 * Rows share a height but not a width - a uniform grid would let the single
 * longest table name set the width of every cell in the schema.
 */
function gridArrange(group, positions) {
    const rowHeight = Math.max(...group.map((node) => node.blockHeight)) + BLOCK_GAP;
    const totalWidth = group.reduce((sum, node) => sum + node.blockWidth + BLOCK_GAP, 0);
    const rows = Math.max(1, Math.round(Math.sqrt((totalWidth * 3) / (rowHeight * 4))));
    const targetWidth = Math.max(
        Math.max(...group.map((node) => node.blockWidth)),
        Math.ceil(totalWidth / rows),
    );

    let x = 0;
    let y = 0;
    let widest = 0;
    for (const node of group) {
        const width = node.blockWidth + BLOCK_GAP;
        if (x > 0 && x + width > targetWidth) {
            x = 0;
            y += rowHeight;
        }
        positions.set(node.id, { x, y });
        x += width;
        widest = Math.max(widest, x - BLOCK_GAP);
    }
    return { width: widest, height: y + rowHeight - BLOCK_GAP };
}

/**
 * Focus views are laid out in layers, left to right: the focused table, then
 * everything one hop away, then two. Each layer is a column (split into several
 * when it is tall), so the picture reads like a list of what a table touches
 * rather than a starburst around it. Bundle cards sit at the end of their layer.
 */
function layeredArrange(nodes) {
    // Focus detail level is decided by how many cards the view draws, never by
    // the zoom, so sizing this layout to the drawn card cannot feed back on itself.
    const size = (node) => sizeOf(node, 'drawn');
    const DEPTH_GAP = 200;
    const SUB_GAP = 60;
    const ROW_GAP = 34;
    const TARGET_ASPECT = 1.15;

    const byDepth = new Map();
    for (const node of nodes) {
        const depth = node.focusDepth ?? 1;
        if (!byDepth.has(depth)) byDepth.set(depth, []);
        byDepth.get(depth).push(node);
    }

    const positions = new Map();
    let x = 0;

    for (const depth of [...byDepth.keys()].sort((a, b) => a - b)) {
        const layer = [...byDepth.get(depth)].sort((a, b) => {
            // Bundles sit nearest the anchor so their aggregate wires stay short;
            // then the busiest tables, then alphabetical.
            if (Boolean(a.bundle) !== Boolean(b.bundle)) return a.bundle ? -1 : 1;
            if (a.bundle && b.bundle) return b.bundle.count - a.bundle.count;
            return b.relationCount - a.relationCount || a.table.name.localeCompare(b.table.name);
        });

        // Pick a column count that leaves the layer roughly screen-shaped rather
        // than a single tall stack or a long horizontal smear.
        const stacked = layer.reduce((sum, node) => sum + size(node).height + ROW_GAP, -ROW_GAP);
        const meanWidth = layer.reduce((sum, node) => sum + size(node).width + SUB_GAP, 0) / layer.length;
        const columnCount = Math.max(1, Math.min(layer.length, Math.round(Math.sqrt((stacked * TARGET_ASPECT) / meanWidth))));
        const budget = stacked / columnCount;

        const columns = [[]];
        let used = 0;
        for (const node of layer) {
            const height = size(node).height;
            const current = columns[columns.length - 1];
            if (current.length && columns.length < columnCount && used + height / 2 > budget) {
                columns.push([node]);
                used = height;
            } else {
                current.push(node);
                used += height + ROW_GAP;
            }
        }

        let columnX = x;
        for (const column of columns) {
            if (!column.length) continue;
            const total = column.reduce((sum, node) => sum + size(node).height + ROW_GAP, -ROW_GAP);
            let y = -total / 2;
            for (const node of column) {
                positions.set(node.id, { x: columnX, y });
                y += size(node).height + ROW_GAP;
            }
            columnX += Math.max(...column.map((node) => size(node).width)) + SUB_GAP;
        }
        x = columnX - SUB_GAP + DEPTH_GAP;
    }
    return positions;
}

export function autoLayout(graph, { seed = 7, mode = 'detail', maxRowWidth = 3600 } = {}) {
    const { nodes, linked } = graph;
    // Lay out against every relation, including hub wires the canvas is hiding.
    const edges = graph.layoutEdges ?? graph.edges;
    if (!nodes.length) return { positions: {}, clusters: [] };

    if (mode === 'focus') {
        const placed = layeredArrange(nodes);
        separate(nodes, placed, 'drawn');
        const bounds = boundsOfGroup(nodes, placed, 'drawn');
        return {
            positions: Object.fromEntries(
                [...placed].map(([id, position]) => [
                    id,
                    {
                        x: Math.round((position.x - bounds.minX) / GRID) * GRID,
                        y: Math.round((position.y - bounds.minY) / GRID) * GRID,
                    },
                ]),
            ),
            clusters: [],
        };
    }

    const random = mulberry32(seed);
    const bySchema = new Map();
    for (const node of nodes) {
        if (!bySchema.has(node.table.schema)) bySchema.set(node.table.schema, []);
        bySchema.get(node.table.schema).push(node);
    }
    const schemaGroups = [...bySchema.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));

    const positions = new Map();
    const boxes = [];

    for (const [schemaName, members] of schemaGroups) {
        const local = new Map();
        let size;

        if (mode === 'block') {
            size = gridArrange(members, local);
        } else {
            // Lay out each connected piece, then pack the pieces together.
            const parts = connectedComponents(members, edges);
            const partBoxes = [];
            for (const part of parts) {
                const partPositions =
                    part.length === 1
                        ? new Map([[part[0].id, { x: 0, y: 0, vx: 0, vy: 0 }]])
                        : seedPositions(part, linked, random, mode);
                if (part.length > 1) {
                    const iterations = part.length <= 60 ? 400 : part.length <= 150 ? 300 : 200;
                    relax(part, edges, partPositions, mode, iterations);
                    separate(part, partPositions, mode);
                }
                const bounds = boundsOfGroup(part, partPositions, mode);
                partBoxes.push({ part, partPositions, bounds, width: bounds.width, height: bounds.height });
            }
            const packed = packBoxes(partBoxes, maxRowWidth, GROUP_GAP);
            for (const box of partBoxes) {
                for (const node of box.part) {
                    const position = box.partPositions.get(node.id);
                    local.set(node.id, {
                        x: position.x - box.bounds.minX + box.x,
                        y: position.y - box.bounds.minY + box.y,
                    });
                }
            }
            size = packed;
        }

        boxes.push({ schema: schemaName, members, local, width: size.width, height: size.height, count: members.length });
    }

    const packed = packBoxes(boxes, Math.max(maxRowWidth, boxes[0]?.width ?? 0), GROUP_GAP * 2);
    const clusters = [];
    for (const box of boxes) {
        for (const node of box.members) {
            const position = box.local.get(node.id);
            positions.set(node.id, {
                x: Math.round((position.x + box.x) / GRID) * GRID,
                y: Math.round((position.y + box.y) / GRID) * GRID,
            });
        }
        clusters.push({
            schema: box.schema,
            count: box.count,
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
        });
    }

    return { positions: Object.fromEntries(positions), clusters, size: packed };
}

/** Bounding box of laid-out nodes, used for fit-to-screen and the minimap. */
export function diagramBounds(nodes, positions, mode = 'detail') {
    if (!nodes.length) return { x: 0, y: 0, width: 1, height: 1 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of nodes) {
        const position = positions[node.id];
        if (!position) continue;
        const size = mode === 'block' ? { width: node.blockWidth, height: node.blockHeight } : node;
        minX = Math.min(minX, position.x);
        minY = Math.min(minY, position.y);
        maxX = Math.max(maxX, position.x + size.width);
        maxY = Math.max(maxY, position.y + size.height);
    }
    if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 1, height: 1 };
    return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}
