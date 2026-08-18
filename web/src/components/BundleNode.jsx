import { memo } from 'react';
import { HEADER_H, STUB_H } from '../lib/graph.js';

const TEXT_PAD = 11;

/**
 * A stand-in for tables we chose not to draw: a hub table can have a hundred
 * relationships, so the ones that did not make the cut arrive as one card per
 * schema with a count. Clicking it pins its members, which draws them.
 */
function BundleNode({ node, x, y, state, onExpand, onSelect, onPointerDown }) {
    const { width, height, bundle } = node;
    const title = [
        `${bundle.count} table${bundle.count === 1 ? '' : 's'}${bundle.schema ? ` in ${bundle.schema}` : ''}`,
        `${bundle.relationCount} relationship${bundle.relationCount === 1 ? '' : 's'} with ${bundle.anchor
            .split('.')
            .pop()}`,
        '',
        ...bundle.members.slice(0, 12).map((id) => `  ${id}`),
        bundle.members.length > 12 ? `  ... and ${bundle.members.length - 12} more` : null,
        '',
        'Click to draw them',
    ]
        .filter((line) => line !== null)
        .join('\n');

    return (
        <g
            className={`node bundle ${state}`}
            data-id={node.id}
            transform={`translate(${x} ${y})`}
            onPointerDown={(event) => onPointerDown(event, node)}
            onClick={(event) => {
                event.stopPropagation();
                onExpand(node.id);
            }}
            onDoubleClick={(event) => {
                event.stopPropagation();
                onSelect(bundle.anchor);
            }}
        >
            <title>{title}</title>
            <rect className="bundle-body" width={width} height={height} rx="5" />
            <rect className="bundle-header" width={width} height={HEADER_H} rx="5" />
            <text className="bundle-title" x={TEXT_PAD} y={HEADER_H / 2}>
                {bundle.label}
            </text>
            <text className="bundle-count" x={width - TEXT_PAD} y={HEADER_H / 2}>
                {bundle.count}
            </text>
            {bundle.subtitle && (
                <text className="bundle-sample muted" x={TEXT_PAD} y={HEADER_H + STUB_H / 2}>
                    {bundle.subtitle}
                </text>
            )}

            {bundle.samples.map((name, index) => (
                <text
                    key={name}
                    className="bundle-sample"
                    x={TEXT_PAD}
                    y={HEADER_H + (index + (bundle.subtitle ? 1.5 : 0.5)) * STUB_H}
                >
                    {name}
                </text>
            ))}
            {bundle.hidden > 0 && (
                <text
                    className="bundle-sample muted"
                    x={TEXT_PAD}
                    y={HEADER_H + (bundle.samples.length + (bundle.subtitle ? 1.5 : 0.5)) * STUB_H}
                >
                    {`+ ${bundle.hidden} more`}
                </text>
            )}
            <text className="bundle-action" x={width / 2} y={height - STUB_H / 2}>
                draw these
            </text>
        </g>
    );
}

export default memo(BundleNode);
