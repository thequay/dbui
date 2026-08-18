import { useMemo, useState } from 'react';

const OTHER_SIDE = { incoming: 'from', outgoing: 'to' };
const GROUP_ABOVE = 12;

const describe = (relation, direction) =>
    direction === 'outgoing'
        ? `${relation.from.columns.join(', ')} → ${relation.to.table.split('.').pop()}.${relation.to.columns.join(', ')}`
        : `${relation.from.table.split('.').pop()}.${relation.from.columns.join(', ')}`;

const detail = (relation) =>
    [relation.name, relation.onDelete ? `ON DELETE ${relation.onDelete}` : null, relation.optional ? 'nullable' : null]
        .filter(Boolean)
        .join(' / ');

function Row({ relation, direction, onSelect, onPin }) {
    const other = relation[OTHER_SIDE[direction]].table;
    return (
        <li>
            <span className="relation-row">
                <button type="button" onClick={() => onSelect(other)}>
                    {describe(relation, direction)}
                </button>
                {onPin && (
                    <button type="button" className="pin" title="Draw this table" onClick={() => onPin([other])}>
                        draw
                    </button>
                )}
            </span>
            <span className="hint">{detail(relation)}</span>
        </li>
    );
}

/**
 * A table with 98 referrers is a list, not a picture. Past a dozen entries this
 * groups them by the other table's schema, collapsed, with the counts visible
 * and a way to draw a whole group at once.
 */
export default function RelationList({ relations, direction, onSelect, onPin }) {
    const groups = useMemo(() => {
        const bySchema = new Map();
        for (const relation of relations) {
            const schema = relation[OTHER_SIDE[direction]].table.split('.')[0];
            if (!bySchema.has(schema)) bySchema.set(schema, []);
            bySchema.get(schema).push(relation);
        }
        return [...bySchema.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    }, [relations, direction]);

    const [open, setOpen] = useState(() => new Set(groups.length === 1 ? [groups[0][0]] : []));

    if (relations.length <= GROUP_ABOVE) {
        return (
            <ul className="relation-list">
                {relations.map((relation) => (
                    <Row
                        key={relation.id}
                        relation={relation}
                        direction={direction}
                        onSelect={onSelect}
                        onPin={onPin}
                    />
                ))}
            </ul>
        );
    }

    return (
        <div className="relation-groups">
            {groups.map(([schema, members]) => {
                const expanded = open.has(schema);
                return (
                    <section key={schema}>
                        <header>
                            <button
                                type="button"
                                className="group-toggle"
                                onClick={() =>
                                    setOpen((current) => {
                                        const next = new Set(current);
                                        if (next.has(schema)) next.delete(schema);
                                        else next.add(schema);
                                        return next;
                                    })
                                }
                            >
                                <span className="caret">{expanded ? '▾' : '▸'}</span>
                                <span className="mono">{schema}</span>
                                <span className="hint">{members.length}</span>
                            </button>
                            {onPin && (
                                <button
                                    type="button"
                                    className="pin"
                                    title={`Draw all ${members.length} tables`}
                                    onClick={() => onPin(members.map((relation) => relation[OTHER_SIDE[direction]].table))}
                                >
                                    draw all
                                </button>
                            )}
                        </header>
                        {expanded && (
                            <ul className="relation-list">
                                {members.map((relation) => (
                                    <Row
                                        key={relation.id}
                                        relation={relation}
                                        direction={direction}
                                        onSelect={onSelect}
                                        onPin={onPin}
                                    />
                                ))}
                            </ul>
                        )}
                    </section>
                );
            })}
        </div>
    );
}
