/**
 * Edge geometry: where a relationship leaves the child table, where it lands on
 * the parent, and the crow's-foot notation at each end.
 *
 * Control points are horizontal, so the curve's tangent at both endpoints is
 * horizontal too - which means the markers only ever need to face left or right.
 */
import { HEADER_H, ROW_H } from './graph.js';

const STUB = 14;

const rowCenter = (node, rowIndex) =>
    rowIndex >= 0 ? HEADER_H + rowIndex * ROW_H + ROW_H / 2 : HEADER_H / 2;

/**
 * Bus routing for a table with many wires: leave the card, join one vertical
 * trunk, branch off horizontally at the target's row. Every wire of that table
 * shares the trunk, so 12 relationships read as one line with 12 branches
 * instead of 12 lines radiating out of a point.
 */
export function busGeometry(edge, sourceNode, targetNode, positions, fanId) {
    const source = positions[sourceNode.id];
    const target = positions[targetNode.id];
    if (!source || !target) return null;

    const sourceY = source.y + rowCenter(sourceNode, edge.sourceRow);
    const targetY = target.y + rowCenter(targetNode, edge.targetRow);
    const fromHub = sourceNode.id === fanId;

    const hub = fromHub
        ? { node: sourceNode, position: source, y: sourceY }
        : { node: targetNode, position: target, y: targetY };
    const leaf = fromHub
        ? { node: targetNode, position: target, y: targetY }
        : { node: sourceNode, position: source, y: sourceY };

    const leafOnRight =
        leaf.position.x + leaf.node.width / 2 >= hub.position.x + hub.node.width / 2;
    const dir = leafOnRight ? 1 : -1;
    const hubX = leafOnRight ? hub.position.x + hub.node.width : hub.position.x;
    const leafX = leafOnRight ? leaf.position.x : leaf.position.x + leaf.node.width;
    const trunkX = hubX + dir * 46;

    const path = `M ${hubX} ${hub.y} L ${trunkX} ${hub.y} L ${trunkX} ${leaf.y} L ${leafX} ${leaf.y}`;
    const hubEnd = { x: hubX, y: hub.y, dir };
    const leafEnd = { x: leafX, y: leaf.y, dir: -dir };

    return {
        path,
        start: fromHub ? hubEnd : leafEnd,
        end: fromHub ? leafEnd : hubEnd,
        label: { x: trunkX + dir * 7, y: leaf.y, anchor: dir > 0 ? 'start' : 'end' },
    };
}

export function edgeGeometry(edge, sourceNode, targetNode, positions) {
    const source = positions[sourceNode.id];
    const target = positions[targetNode.id];
    if (!source || !target) return null;

    const sourceY = source.y + rowCenter(sourceNode, edge.sourceRow);
    const targetY = target.y + rowCenter(targetNode, edge.targetRow);

    if (edge.selfReference) {
        const x = source.x + sourceNode.width;
        const loop = 56;
        const top = Math.min(sourceY, targetY);
        const bottom = Math.max(sourceY, targetY);
        return {
            path: `M ${x} ${sourceY} C ${x + loop} ${sourceY}, ${x + loop} ${targetY}, ${x} ${targetY}`,
            start: { x, y: sourceY, dir: 1 },
            end: { x, y: targetY, dir: 1 },
            label: { x: x + loop + 6, y: (top + bottom) / 2, anchor: 'start' },
        };
    }

    const sourceCenter = source.x + sourceNode.width / 2;
    const targetCenter = target.x + targetNode.width / 2;
    const sourceRight = targetCenter >= sourceCenter;

    const x1 = sourceRight ? source.x + sourceNode.width : source.x;
    const x2 = sourceRight ? target.x : target.x + targetNode.width;
    const dir1 = sourceRight ? 1 : -1;
    const dir2 = sourceRight ? -1 : 1;

    const startX = x1 + dir1 * STUB;
    const endX = x2 + dir2 * STUB;
    const span = Math.abs(endX - startX);
    const bend = Math.max(60, Math.min(220, span * 0.55));

    const path = [
        `M ${x1} ${sourceY}`,
        `L ${startX} ${sourceY}`,
        `C ${startX + dir1 * bend} ${sourceY}, ${endX + dir2 * bend} ${targetY}, ${endX} ${targetY}`,
        `L ${x2} ${targetY}`,
    ].join(' ');

    // Midpoint of the cubic at t = 0.5.
    const mid = {
        x: (startX + 3 * (startX + dir1 * bend) + 3 * (endX + dir2 * bend) + endX) / 8,
        y: (sourceY + 3 * sourceY + 3 * targetY + targetY) / 8,
    };

    return {
        path,
        start: { x: x1, y: sourceY, dir: dir1 },
        end: { x: x2, y: targetY, dir: dir2 },
        label: mid,
    };
}

/** "Many" side: crow's foot, with a circle when the foreign key is nullable. */
export function crowsFoot({ x, y, dir }, optional) {
    const length = 13;
    const spread = 6.5;
    const tip = x + dir * (optional ? length + 7 : length);
    return {
        lines: [
            `M ${tip} ${y} L ${x} ${y}`,
            `M ${tip} ${y} L ${x} ${y - spread}`,
            `M ${tip} ${y} L ${x} ${y + spread}`,
        ],
        circle: optional ? { cx: x + dir * (length + 11), cy: y, r: 4 } : null,
    };
}

/** "One" side: two ticks across the line. */
export function oneMarker({ x, y, dir }) {
    const first = x + dir * 8;
    const second = x + dir * 13;
    const half = 6;
    return [`M ${first} ${y - half} L ${first} ${y + half}`, `M ${second} ${y - half} L ${second} ${y + half}`];
}
