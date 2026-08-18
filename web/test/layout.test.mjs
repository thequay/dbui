/** Pure-logic tests: type formatting and the two layout modes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { autoLayout, diagramBounds } from '../src/lib/layout.js';
import { formatBytes, formatCount, keyLabel, shortType } from '../src/lib/format.js';

const node = (id, width = 200, height = 120, schema = 'public') => ({
    id,
    table: { schema, name: id.split('.').pop() },
    width,
    height,
    layoutWidth: width,
    layoutHeight: height,
    blockWidth: 140,
    blockHeight: 34,
});

const edge = (from, to) => ({
    id: `${from}->${to}`,
    from: { table: from, columns: ['x_id'] },
    to: { table: to, columns: ['id'] },
    selfReference: from === to,
});

function graphOf(nodes, edges) {
    const linked = new Map(nodes.map((entry) => [entry.id, new Set()]));
    for (const relation of edges) {
        linked.get(relation.from.table)?.add(relation.to.table);
        linked.get(relation.to.table)?.add(relation.from.table);
    }
    return { nodes, edges, linked, nodeById: new Map(nodes.map((entry) => [entry.id, entry])) };
}

const sizeIn = (node, mode) =>
    mode === 'block' ? { width: node.blockWidth, height: node.blockHeight } : { width: node.width, height: node.height };

function assertNoOverlap(nodes, positions, mode = 'detail') {
    for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
            const a = sizeIn(nodes[i], mode);
            const b = sizeIn(nodes[j], mode);
            const pa = positions[nodes[i].id];
            const pb = positions[nodes[j].id];
            const overlap =
                pa.x < pb.x + b.width && pb.x < pa.x + a.width && pa.y < pb.y + b.height && pb.y < pa.y + a.height;
            assert.ok(!overlap, `${nodes[i].id} overlaps ${nodes[j].id} in ${mode} mode`);
        }
    }
}

test('shortType compresses engine type names', () => {
    assert.equal(shortType({ type: 'character varying(255)' }), 'varchar_255');
    assert.equal(shortType({ type: 'timestamp without time zone' }), 'timestamp');
    assert.equal(shortType({ type: 'timestamp with time zone' }), 'timestamptz');
    assert.equal(shortType({ type: 'bigint(20) unsigned' }), 'bigint_20_unsigned');
    assert.equal(shortType({ type: 'numeric(12,2)' }), 'numeric_12_2');
    assert.equal(shortType({ type: 'integer' }), 'int');
    assert.equal(shortType({ type: 'boolean' }), 'bool');
    assert.equal(shortType({ type: 'text[]' }), 'text[]');
    assert.equal(shortType({ type: 'post_status', enumValues: ['a', 'b'] }), 'enum');
});

test('keyLabel marks primary, foreign and unique columns', () => {
    assert.equal(keyLabel({ isPrimary: true }), 'PK');
    assert.equal(keyLabel({ isPrimary: true, foreignKeys: [{}] }), 'PK,FK');
    assert.equal(keyLabel({ isUnique: true }), 'UQ');
    assert.equal(keyLabel({ isPrimary: true, isUnique: true }), 'PK');
    assert.equal(keyLabel({}), '');
});

test('formatters stay compact', () => {
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(2048), '2.0 KB');
    assert.equal(formatBytes(null), null);
    assert.equal(formatCount(999), '999');
    assert.equal(formatCount(1500), '1.5k');
    assert.equal(formatCount(2_400_000), '2.4M');
});

test('detail layout places every node without overlapping any other', () => {
    const nodes = ['users', 'posts', 'comments', 'tags', 'post_tag', 'roles', 'role_user', 'orphan'].map((id) =>
        node(id, 180 + id.length * 6, 90 + id.length * 8),
    );
    const graph = graphOf(nodes, [
        edge('posts', 'users'),
        edge('comments', 'posts'),
        edge('comments', 'users'),
        edge('post_tag', 'posts'),
        edge('post_tag', 'tags'),
        edge('role_user', 'roles'),
        edge('role_user', 'users'),
    ]);
    const { positions } = autoLayout(graph);
    for (const entry of nodes) assert.ok(positions[entry.id], `${entry.id} has a position`);
    assertNoOverlap(nodes, positions);
});

test('block mode packs far tighter than detail mode', () => {
    const nodes = Array.from({ length: 60 }, (_, index) => node(`public.t${index}`, 260, 300));
    const edges = Array.from({ length: 40 }, (_, index) => edge(`public.t${index}`, `public.t${index + 1}`));
    const graph = graphOf(nodes, edges);

    const detail = autoLayout(graph, { mode: 'detail' });
    const block = autoLayout(graph, { mode: 'block' });
    const area = (result, mode) => {
        const bounds = diagramBounds(nodes, result.positions, mode);
        return bounds.width * bounds.height;
    };

    assertNoOverlap(nodes, block.positions, 'block');
    assert.ok(
        area(block, 'block') < area(detail, 'detail') / 4,
        'the overview layout should be at least 4x smaller in area',
    );
});

test('layout groups by schema and reports a cluster per schema', () => {
    const nodes = [
        node('a.one', 200, 120, 'a'),
        node('a.two', 200, 120, 'a'),
        node('b.one', 200, 120, 'b'),
        node('b.two', 200, 120, 'b'),
        node('c.only', 200, 120, 'c'),
    ];
    const graph = graphOf(nodes, [edge('a.one', 'a.two'), edge('b.one', 'b.two'), edge('a.one', 'b.one')]);
    const { positions, clusters } = autoLayout(graph, { mode: 'block' });

    assert.deepEqual(
        clusters.map((cluster) => cluster.schema).sort(),
        ['a', 'b', 'c'],
    );
    assert.deepEqual(
        clusters.map((cluster) => cluster.count).sort(),
        [1, 2, 2],
    );
    // Same-schema tables end up closer to each other than to the other schema.
    const gap = (one, two) => Math.hypot(positions[one].x - positions[two].x, positions[one].y - positions[two].y);
    assert.ok(gap('a.one', 'a.two') < gap('a.one', 'c.only'));
});

test('layout is deterministic for a seed and moves with a new one', () => {
    const nodes = [node('a'), node('b'), node('c')];
    const graph = graphOf(nodes, [edge('a', 'b'), edge('b', 'c')]);
    assert.deepEqual(autoLayout(graph, { seed: 3 }).positions, autoLayout(graph, { seed: 3 }).positions);
    assert.notDeepEqual(autoLayout(graph, { seed: 3 }).positions, autoLayout(graph, { seed: 4 }).positions);
});

test('diagramBounds covers the laid-out nodes and honours block sizes', () => {
    const nodes = [node('a', 100, 50), node('b', 100, 50)];
    const positions = { a: { x: 0, y: 0 }, b: { x: 300, y: 120 } };
    assert.deepEqual(diagramBounds(nodes, positions), { x: 0, y: 0, width: 400, height: 170 });
    assert.deepEqual(diagramBounds(nodes, positions, 'block'), { x: 0, y: 0, width: 440, height: 154 });
    assert.deepEqual(diagramBounds([], {}), { x: 0, y: 0, width: 1, height: 1 });
});
