import { memo } from 'react';
import { FOOTER_H, HEADER_H, ROW_H, STUB_H } from '../lib/graph.js';
import { formatBytes, formatCount } from '../lib/format.js';

const TEXT_PAD = 11;

function rowTitle(row, table) {
    const column = row.column;
    const parts = [`${table.name}.${column.name}`, column.type];
    if (!column.nullable) parts.push('NOT NULL');
    if (column.default) parts.push(`DEFAULT ${column.default}`);
    if (column.enumValues?.length) parts.push(`enum: ${column.enumValues.join(', ')}`);
    for (const fk of column.foreignKeys || []) parts.push(`-> ${fk.table}.${fk.column} (${fk.constraint})`);
    if (column.comment) parts.push(`"${column.comment}"`);
    return parts.join('\n');
}

function nodeTitle(node) {
    const { table } = node;
    const parts = [`${table.schema}.${table.name} (${table.kind})`];
    const rows = formatCount(table.rowEstimate);
    if (rows !== null) parts.push(`~${rows} rows`);
    const size = formatBytes(table.sizeBytes);
    if (size) parts.push(size);
    parts.push(`${node.relationCount} relationship${node.relationCount === 1 ? '' : 's'}`);
    if (table.comment) parts.push(`"${table.comment}"`);
    return parts.join(' - ');
}

function TableNode({ node, x, y, state, detail, onSelect, onFocus, onToggleCollapse, onExpandRows, onPointerDown }) {
    const { width, height, cols, rows, table, stubs } = node;
    const noPrimaryKey = table.kind === 'table' && table.primaryKey.length === 0;
    const stubTop = HEADER_H + rows.length * ROW_H + node.footerH;

    const stubLines = detail === 'block' ? [] : [
        ...stubs.chips.map((chip) => ({
            key: chip.name,
            className: chip.hub ? 'to-hub' : '',
            label: `\u2192 ${chip.label}`,
            title: `${chip.column} -> ${chip.qualified} (${chip.name}) - click to focus`,
            target: chip.table,
        })),
        ...(stubs.extraChips > 0
            ? [
                  {
                      key: '__extra',
                      className: 'muted',
                      label: `\u2192 +${stubs.extraChips} more`,
                      title: `${stubs.extraChips} further references outside this view`,
                  },
              ]
            : []),
        ...(stubs.inCount > 0
            ? [
                  {
                      key: '__in',
                      className: 'muted',
                      label: `\u2190 ${stubs.inCount} ref${stubs.inCount === 1 ? '' : 's'}`,
                      title: `${stubs.inCount} table${stubs.inCount === 1 ? '' : 's'} outside this view reference it`,
                  },
              ]
            : []),
    ].map((line, index) => ({ ...line, y: stubTop + index * STUB_H }));

    return (
        <g
            className={`node ${state}${node.hub ? ' hub' : ''}${detail === 'block' ? ' block' : ''}`}
            data-id={node.id}
            transform={`translate(${x} ${y})`}
            onPointerDown={(event) => onPointerDown(event, node)}
            onClick={(event) => {
                event.stopPropagation();
                onSelect(node.id);
            }}
            onDoubleClick={(event) => {
                event.stopPropagation();
                onFocus(node.id);
            }}
        >
            <title>{nodeTitle(node)}</title>
            <rect className="node-body" width={width} height={height} rx="5" />

            {rows.map((row, index) => (
                <g key={row.name} className={`node-row ${index % 2 ? 'odd' : 'even'}`}>
                    <title>{rowTitle(row, table)}</title>
                    <rect x="1" y={HEADER_H + index * ROW_H} width={width - 2} height={ROW_H} />
                    <line
                        className="cell-divider"
                        x1={cols.type}
                        x2={cols.type}
                        y1={HEADER_H + index * ROW_H}
                        y2={HEADER_H + (index + 1) * ROW_H}
                    />
                    {cols.keys > 0 && (
                        <line
                            className="cell-divider"
                            x1={cols.type + cols.name}
                            x2={cols.type + cols.name}
                            y1={HEADER_H + index * ROW_H}
                            y2={HEADER_H + (index + 1) * ROW_H}
                        />
                    )}
                    <text
                        className={`cell-type${row.column.enumValues?.length ? ' enum' : ''}`}
                        x={TEXT_PAD}
                        y={HEADER_H + index * ROW_H + ROW_H / 2}
                    >
                        {row.type}
                    </text>
                    <text
                        className={`cell-name${row.column.isPrimary ? ' pk' : ''}`}
                        x={cols.type + TEXT_PAD}
                        y={HEADER_H + index * ROW_H + ROW_H / 2}
                    >
                        {row.name}
                    </text>
                    {row.keys && (
                        <text
                            className="cell-key"
                            x={cols.type + cols.name + TEXT_PAD}
                            y={HEADER_H + index * ROW_H + ROW_H / 2}
                        >
                            {row.keys}
                        </text>
                    )}
                    {index > 0 && (
                        <line
                            className="row-divider"
                            x1="1"
                            x2={width - 1}
                            y1={HEADER_H + index * ROW_H}
                            y2={HEADER_H + index * ROW_H}
                        />
                    )}
                </g>
            ))}

            {node.hiddenCount > 0 && (
                <g
                    className="node-footer"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                        event.stopPropagation();
                        if (node.capped) onExpandRows(node.id);
                    }}
                >
                    <title>{node.capped ? 'Show all columns' : `${node.hiddenCount} more columns`}</title>
                    <rect x="1" y={HEADER_H + rows.length * ROW_H} width={width - 2} height={FOOTER_H} />
                    <text x={TEXT_PAD} y={HEADER_H + rows.length * ROW_H + FOOTER_H / 2}>
                        {`+ ${node.hiddenCount} more`}
                    </text>
                </g>
            )}

            {/* Foreign keys that leave the scope: a chip beats a wire across the canvas. */}
            {stubLines.map((line) => (
                <g
                    key={line.key}
                    className={`node-stub ${line.className}`}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                        if (!line.target) return;
                        event.stopPropagation();
                        onFocus(line.target);
                    }}
                >
                    <title>{line.title}</title>
                    <rect x="1" y={line.y} width={width - 2} height={STUB_H} />
                    <text x={TEXT_PAD} y={line.y + STUB_H / 2}>
                        {line.label}
                    </text>
                </g>
            ))}

            <rect className="node-header" width={width} height={HEADER_H} rx="5" />
            <text className={`node-title ${table.kind === 'table' ? '' : 'view'}`} x={width / 2} y={HEADER_H / 2}>
                {detail === 'block' ? node.blockLabel : table.name}
            </text>

            {detail !== 'block' && (
                <g
                    className="node-collapse"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                        event.stopPropagation();
                        onToggleCollapse(node.id);
                    }}
                >
                    <title>{node.collapsed ? 'Show columns' : 'Hide columns'}</title>
                    <rect x="4" y="4" width={HEADER_H - 8} height={HEADER_H - 8} rx="4" />
                    <path
                        d={
                            node.collapsed
                                ? `M 11 ${HEADER_H / 2 - 3} l 4 4 l 4 -4`
                                : `M 11 ${HEADER_H / 2 + 1} l 4 -4 l 4 4`
                        }
                    />
                </g>
            )}

            {node.relationCount > 0 && (
                <g className={`node-badge${node.hub ? ' hub' : ''}`}>
                    <title>{`${node.relationCount} relationship${node.relationCount === 1 ? '' : 's'}${
                        node.hub ? ' - hub table' : ''
                    }`}</title>
                    <circle cx={width - 2} cy="1" r={node.relationCount > 99 ? 11 : 9} />
                    <text x={width - 2} y="1">
                        {node.relationCount}
                    </text>
                </g>
            )}
            {noPrimaryKey && (
                <g className="node-warning">
                    <title>No primary key</title>
                    <circle cx="4" cy={height - 4} r="5" />
                </g>
            )}
        </g>
    );
}

export default memo(TableNode);
