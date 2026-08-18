/**
 * The scale controls: scope, detail level, focus, hub suppression and the stub
 * chips that stand in for dropped edges. Uses a miniature two-schema database.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyse, buildGraph, detailForZoom, layoutKindFor, neighbourhood } from '../src/lib/graph.js';

const column = (name, extra = {}) => ({
    name,
    type: 'bigint',
    nullable: false,
    default: null,
    enumValues: null,
    comment: null,
    isPrimary: false,
    isUnique: false,
    foreignKeys: [],
    ...extra,
});

const table = (id, columns, kind = 'table') => {
    const [schema, name] = id.split('.');
    return {
        id,
        schema,
        name,
        kind,
        columns,
        indexes: [],
        primaryKey: columns.filter((entry) => entry.isPrimary).map((entry) => entry.name),
        rowEstimate: 0,
        sizeBytes: 0,
        comment: null,
    };
};

const relation = (name, from, fromColumn, to) => ({
    id: `${from}.${name}`,
    name,
    from: { table: from, columns: [fromColumn] },
    to: { table: to, columns: ['id'] },
    onDelete: 'CASCADE',
    onUpdate: 'NO ACTION',
    optional: false,
    selfReference: from === to,
});

/**
 * app.orders -> app.customers -> shared.persons (a hub), plus app.lines ->
 * app.orders, app.notes -> shared.persons and a schema-less loner.
 */
function fixture() {
    const tables = [
        table('shared.persons', [column('id', { isPrimary: true }), column('name'), column('email')]),
        table('app.customers', [column('id', { isPrimary: true }), column('person_id'), column('tier')]),
        table('app.orders', [column('id', { isPrimary: true }), column('customer_id'), column('total')]),
        table('app.lines', [column('id', { isPrimary: true }), column('order_id'), column('qty')]),
        table('app.notes', [column('id', { isPrimary: true }), column('person_id'), column('body')]),
        table('app.audit', [column('id', { isPrimary: true }), column('person_id'), column('action')]),
        table('app.loner', [column('id', { isPrimary: true }), column('label')]),
    ];
    const relations = [
        relation('customers_person_fk', 'app.customers', 'person_id', 'shared.persons'),
        relation('orders_customer_fk', 'app.orders', 'customer_id', 'app.customers'),
        relation('lines_order_fk', 'app.lines', 'order_id', 'app.orders'),
        relation('notes_person_fk', 'app.notes', 'person_id', 'shared.persons'),
        relation('audit_person_fk', 'app.audit', 'person_id', 'shared.persons'),
    ];
    // Mark the foreign key columns the way introspection would.
    for (const entry of relations) {
        const owner = tables.find((candidate) => candidate.id === entry.from.table);
        owner.columns
            .find((candidate) => candidate.name === entry.from.columns[0])
            .foreignKeys.push({ constraint: entry.name, table: entry.to.table, column: 'id' });
    }
    return {
        engine: 'postgres',
        database: 'test',
        schemas: ['app', 'shared'],
        tables,
        relations,
        stats: { tableCount: tables.length, columnCount: 19, relationCount: relations.length },
    };
}

const schema = fixture();
const ids = (graph) => graph.nodes.map((node) => node.id).sort();
const nodeOf = (graph, id) => graph.nodes.find((node) => node.id === id);

test('zoom only ever picks between the two levels that share a layout', () => {
    assert.equal(detailForZoom(0.2), 'keys');
    assert.equal(detailForZoom(0.6), 'keys');
    assert.equal(detailForZoom(1), 'full');
    // Never `block`: that level has its own layout, and deriving it from zoom
    // while fitting derives zoom from the layout is a feedback loop.
    for (const zoom of [0.05, 0.3, 0.5, 0.79, 0.8, 2.5]) {
        assert.notEqual(detailForZoom(zoom), 'block');
    }
    // Dead band: once at `full` you keep it a little below the entry point.
    assert.equal(detailForZoom(0.75, 'full'), 'full');
    assert.equal(detailForZoom(0.75, 'keys'), 'keys');
    assert.equal(detailForZoom(0.71, 'full'), 'keys');

    assert.equal(layoutKindFor('block'), 'block');
    assert.equal(layoutKindFor('keys'), 'detail');
    assert.equal(layoutKindFor('full'), 'detail');
});

test('analyse counts relationships over the whole schema', () => {
    const { degree, linked } = analyse(schema);
    assert.equal(degree.get('shared.persons'), 3);
    assert.equal(degree.get('app.orders'), 2);
    assert.equal(degree.get('app.loner'), undefined);
    assert.deepEqual([...linked.get('app.orders')].sort(), ['app.customers', 'app.lines']);
});

test('neighbourhood walks outwards one hop at a time', () => {
    const { linked } = analyse(schema);
    assert.deepEqual([...neighbourhood(linked, 'app.orders', 1).keys()].sort(), [
        'app.customers',
        'app.lines',
        'app.orders',
    ]);
    assert.deepEqual([...neighbourhood(linked, 'app.orders', 2).keys()].sort(), [
        'app.customers',
        'app.lines',
        'app.orders',
        'shared.persons',
    ]);
    assert.equal(neighbourhood(linked, 'app.orders', 2).get('shared.persons'), 2, 'two hops away');
});

test('detail level decides how many rows a card draws, but never its layout slot', () => {
    const options = { analysis: analyse(schema) };
    const full = nodeOf(buildGraph(schema, { ...options, detail: 'full' }), 'app.orders');
    const keys = nodeOf(buildGraph(schema, { ...options, detail: 'keys' }), 'app.orders');
    const block = nodeOf(buildGraph(schema, { ...options, detail: 'block' }), 'app.orders');

    assert.deepEqual(full.rows.map((row) => row.name), ['id', 'customer_id', 'total']);
    assert.deepEqual(keys.rows.map((row) => row.name), ['id', 'customer_id'], 'only key columns');
    assert.deepEqual(block.rows, [], 'name only');
    assert.ok(block.height < keys.height && keys.height < full.height);

    // The reserved slot is the same at every level, so cards cannot collide.
    assert.equal(block.layoutHeight, full.layoutHeight);
    assert.equal(keys.layoutHeight, full.layoutHeight);
    assert.ok(block.blockHeight < block.layoutHeight);
});

test('row cap keeps a wide table from becoming a skyscraper', () => {
    const wide = table(
        'app.wide',
        Array.from({ length: 40 }, (_, index) => column(`c${index}`, { isPrimary: index === 0 })),
    );
    const big = { ...schema, tables: [...schema.tables, wide] };
    const node = nodeOf(buildGraph(big, { detail: 'full', rowCap: 10 }), 'app.wide');
    assert.equal(node.rows.length, 10);
    assert.equal(node.hiddenCount, 30);
    assert.ok(node.capped);

    const opened = nodeOf(buildGraph(big, { detail: 'full', rowCap: 10, expanded: { 'app.wide': true } }), 'app.wide');
    assert.equal(opened.rows.length, 40);
    assert.equal(opened.hiddenCount, 0);
});

test('scoping to one schema hides the rest and leaves stub chips behind', () => {
    const graph = buildGraph(schema, { detail: 'full', visibleSchemas: ['app'] });
    assert.deepEqual(ids(graph), [
        'app.audit',
        'app.customers',
        'app.lines',
        'app.loner',
        'app.notes',
        'app.orders',
    ]);
    assert.equal(graph.hidden.tables, 1);

    // The two foreign keys into shared.persons are not drawn as wires...
    assert.ok(!graph.edges.some((edge) => edge.to.table === 'shared.persons'));
    // ...they become chips on the cards that own them.
    const customers = nodeOf(graph, 'app.customers');
    assert.deepEqual(customers.stubs.chips.map((chip) => chip.qualified), ['shared.persons']);
    assert.equal(customers.stubs.chips[0].column, 'person_id');
    assert.equal(customers.stubs.chips[0].offScreen, true);
    assert.equal(nodeOf(graph, 'app.notes').stubs.chips.length, 1);
    assert.equal(nodeOf(graph, 'app.orders').stubs.chips.length, 0, 'in-scope references stay as edges');
});

test('unrelated tables can be dropped, and views with them', () => {
    const withView = {
        ...schema,
        tables: [...schema.tables, table('app.a_view', [column('id')], 'view')],
        stats: { ...schema.stats, tableCount: schema.tables.length + 1 },
    };
    assert.ok(ids(buildGraph(withView, { detail: 'block' })).includes('app.loner'));
    assert.ok(!ids(buildGraph(withView, { detail: 'block', showUnrelated: false })).includes('app.loner'));
    assert.ok(ids(buildGraph(withView, { detail: 'block' })).includes('app.a_view'));
    assert.ok(!ids(buildGraph(withView, { detail: 'block', showViews: false })).includes('app.a_view'));
});

test('hub edges can be folded into chips, and focus overrides that', () => {
    const options = { detail: 'full', hubThreshold: 3 };
    const plain = buildGraph(schema, options);
    assert.deepEqual([...plain.hubs], ['shared.persons'], 'only persons crosses the threshold');
    assert.equal(plain.edges.filter((edge) => edge.to.table === 'shared.persons').length, 3);

    const folded = buildGraph(schema, { ...options, hideHubEdges: true });
    assert.equal(folded.edges.filter((edge) => edge.to.table === 'shared.persons').length, 0);
    assert.equal(nodeOf(folded, 'app.customers').stubs.chips[0].hub, true);
    assert.equal(nodeOf(folded, 'app.customers').stubs.chips[0].offScreen, false, 'still on screen, just not wired');
    assert.equal(nodeOf(folded, 'shared.persons').stubs.inCount, 3);

    // Folding a wire away must not move the tables: the layout still sees it.
    assert.equal(folded.layoutEdges.filter((edge) => edge.to.table === 'shared.persons').length, 3);
    assert.ok(folded.linked.get('app.customers').has('shared.persons'));

    // Focusing a table is a request to see its relationships - draw them.
    const focused = buildGraph(schema, { ...options, hideHubEdges: true, focus: { id: 'shared.persons', hops: 1 } });
    assert.equal(focused.edges.filter((edge) => edge.to.table === 'shared.persons').length, 3);
});

test('focus draws a neighbourhood and ignores the schema scope', () => {
    const one = buildGraph(schema, { detail: 'full', visibleSchemas: ['app'], focus: { id: 'shared.persons', hops: 1 } });
    assert.deepEqual(ids(one), ['app.audit', 'app.customers', 'app.notes', 'shared.persons']);
    assert.equal(nodeOf(one, 'shared.persons').focusDepth, 0);
    assert.equal(nodeOf(one, 'app.customers').focusDepth, 1);

    const two = buildGraph(schema, { detail: 'full', visibleSchemas: ['app'], focus: { id: 'shared.persons', hops: 2 } });
    assert.ok(ids(two).includes('app.orders'), 'two hops reaches orders');
    assert.ok(!ids(two).includes('app.lines'), 'but not three hops away');
    assert.ok(!ids(two).includes('app.loner'));
});

test('relationship counts stay global even when the view is scoped', () => {
    const graph = buildGraph(schema, { detail: 'full', visibleSchemas: ['app'], hubThreshold: 3 });
    assert.equal(nodeOf(graph, 'app.customers').relationCount, 2);
    assert.equal(nodeOf(graph, 'shared.persons') ?? null, null, 'the hub itself is out of scope');
    assert.equal(graph.hidden.relations, 3, 'the three cross-schema keys are not drawn');
});

/** A table with far more neighbours than the cap: 1 focus + 40 referrers. */
function hubFixture() {
    const persons = table('core.persons', [column('id', { isPrimary: true }), column('name')]);
    const tables = [persons];
    const relations = [];
    const add = (id, index) => {
        const owner = table(id, [column('id', { isPrimary: true }), column('person_id')]);
        tables.push(owner);
        const name = `${id.split('.').pop()}_person_fk`;
        relations.push(relation(name, id, 'person_id', 'core.persons'));
        owner.columns[1].foreignKeys.push({ constraint: name, table: 'core.persons', column: 'id' });
        return index;
    };
    // 20 in core under three name prefixes, 12 in company, 8 in payroll.
    for (let i = 0; i < 8; i += 1) add(`core.audit_${i}`, i);
    for (let i = 0; i < 7; i += 1) add(`core.access_${i}`, i);
    for (let i = 0; i < 5; i += 1) add(`core.doc_${i}`, i);
    for (let i = 0; i < 12; i += 1) add(`company.employees_${i}`, i);
    for (let i = 0; i < 8; i += 1) add(`payroll.payslips_${i}`, i);

    return {
        engine: 'postgres',
        database: 'test',
        schemas: ['core', 'company', 'payroll'],
        tables,
        relations,
        stats: { tableCount: tables.length, columnCount: tables.length * 2, relationCount: relations.length },
    };
}

const hub = hubFixture();
const focusHub = (options = {}) =>
    buildGraph(hub, { detail: 'keys', focus: { id: 'core.persons', hops: 1 }, maxNeighbours: 12, ...options });

test('a focus view never draws more neighbour cards than the cap', () => {
    const graph = focusHub();
    const drawn = graph.nodes.filter((node) => !node.bundle);
    assert.equal(drawn.length, 13, 'the focused table plus twelve neighbours');
    assert.ok(drawn.some((node) => node.id === 'core.persons'));
    assert.ok(graph.bundles.length > 0, 'the rest arrive as bundles');
    assert.equal(graph.hidden.tables, hub.tables.length - drawn.length);
});

test('every withheld table lands in exactly one bundle', () => {
    const graph = focusHub();
    const drawn = new Set(graph.nodes.filter((node) => !node.bundle).map((node) => node.id));
    const bundled = graph.bundles.flatMap((bundle) => bundle.members);
    assert.equal(new Set(bundled).size, bundled.length, 'no table is bundled twice');
    assert.equal(drawn.size + bundled.length, hub.tables.length);
    for (const id of bundled) assert.ok(!drawn.has(id), `${id} is bundled, so it is not drawn`);
});

test('bundles group by schema, splitting a crowded schema by name prefix', () => {
    const graph = focusHub({ maxNeighbours: 2 });
    const labels = graph.bundles.map((bundle) => bundle.label);
    // core brings 20 withheld tables, so it splits into audit_*/access_*/doc_*.
    assert.ok(labels.some((label) => label.startsWith('audit')), `expected an audit_* bundle in ${labels}`);
    // A schema under the split threshold stays whole.
    assert.ok(labels.includes('payroll'), `expected a payroll bundle in ${labels}`);
    for (const bundle of graph.bundles) {
        assert.equal(bundle.anchor, 'core.persons');
        assert.equal(bundle.count, bundle.members.length);
        assert.ok(bundle.relationCount >= bundle.count, 'counts the relations it stands for');
        assert.ok(bundle.samples.length <= 3);
    }
});

test('each bundle carries one aggregate edge to its anchor', () => {
    const graph = focusHub();
    for (const bundle of graph.bundles) {
        const edges = graph.edges.filter((edge) => edge.bundle && edge.from.table === bundle.id);
        assert.equal(edges.length, 1);
        assert.equal(edges[0].to.table, 'core.persons');
        assert.equal(edges[0].count, bundle.count);
        assert.equal(edges[0].sourceRow, -1, 'aggregate wires attach at the header');
    }
    // Bundle wires are not counted as real relations.
    assert.equal(graph.edges.filter((edge) => !edge.bundle).length, 12);
});

test('expanding a bundle draws its members and shrinks what is folded', () => {
    const before = focusHub();
    const target = before.bundles[0];
    const after = focusHub({ pinned: target.members });
    const drawn = new Set(after.nodes.filter((node) => !node.bundle).map((node) => node.id));
    for (const id of target.members) assert.ok(drawn.has(id), `${id} is drawn once pinned`);
    assert.ok(!after.bundles.some((bundle) => bundle.id === target.id), 'that bundle is gone');
    const foldedBefore = before.bundles.reduce((sum, bundle) => sum + bundle.count, 0);
    const foldedAfter = after.bundles.reduce((sum, bundle) => sum + bundle.count, 0);
    assert.equal(foldedAfter, foldedBefore - target.count);
});

test('the cap only applies to focus views', () => {
    const scoped = buildGraph(hub, { detail: 'keys', maxNeighbours: 3 });
    assert.equal(scoped.nodes.length, hub.tables.length, 'a scoped view draws its whole scope');
    assert.equal(scoped.bundles.length, 0);
});
