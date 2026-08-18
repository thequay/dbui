import { memo } from 'react';
import { busGeometry, crowsFoot, edgeGeometry, oneMarker } from '../lib/routing.js';

/**
 * One foreign key. The child end carries the crow's foot (many), the parent end
 * the double tick (one); a nullable foreign key gets the "zero or many" circle.
 */
function Edge({ edge, sourceNode, targetNode, positions, state, showLabel, fanId, onSelect }) {
    const geometry = fanId
        ? busGeometry(edge, sourceNode, targetNode, positions, fanId)
        : edgeGeometry(edge, sourceNode, targetNode, positions);
    if (!geometry) return null;

    const many = crowsFoot(geometry.start, edge.optional);
    const one = oneMarker(geometry.end);
    const title = edge.bundle
        ? [`${edge.count} tables not drawn individually`, 'Click the card to draw them'].join('\n')
        : [
        edge.name,
        `${edge.from.table}.${edge.from.columns.join(', ')} -> ${edge.to.table}.${edge.to.columns.join(', ')}`,
        edge.optional ? 'nullable (zero or many)' : 'required (one or many)',
        edge.onDelete ? `ON DELETE ${edge.onDelete}` : null,
        edge.onUpdate ? `ON UPDATE ${edge.onUpdate}` : null,
          ]
              .filter(Boolean)
              .join('\n');

    return (
        <g
            className={`edge ${state}${edge.bundle ? ' bundled' : ''}${fanId ? ' bus' : ''}`}
            onClick={(event) => {
                event.stopPropagation();
                onSelect(edge.from.table);
            }}
        >
            <title>{title}</title>
            <path className="edge-hit" d={geometry.path} />
            <path className="edge-line" d={geometry.path} />
            {many.lines.map((line) => (
                <path key={line} className="marker" d={line} />
            ))}
            {many.circle && <circle className="marker-circle" {...many.circle} />}
            {one.map((line) => (
                <path key={line} className="marker" d={line} />
            ))}
            {(showLabel || edge.bundle) && (
                <text
                    className="edge-label"
                    x={geometry.label.x}
                    y={geometry.label.y - 6}
                    textAnchor={geometry.label.anchor || 'middle'}
                >
                    {edge.name}
                </text>
            )}
        </g>
    );
}

export default memo(Edge);
