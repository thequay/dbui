import { memo } from 'react';

const WIDTH = 208;
const HEIGHT = 148;

/** Whole-diagram thumbnail with the viewport rectangle; click or drag to move. */
function Minimap({ nodes, positions, bounds, view, viewport, detail, onJump }) {
    if (!nodes.length || !viewport.width) return null;

    const scale = Math.min(WIDTH / bounds.width, HEIGHT / bounds.height);
    const offsetX = (WIDTH - bounds.width * scale) / 2;
    const offsetY = (HEIGHT - bounds.height * scale) / 2;
    const toMap = (x, y) => ({ x: (x - bounds.x) * scale + offsetX, y: (y - bounds.y) * scale + offsetY });

    // The world rectangle currently on screen.
    const world = {
        x: -view.x / view.k,
        y: -view.y / view.k,
        width: viewport.width / view.k,
        height: viewport.height / view.k,
    };
    const topLeft = toMap(world.x, world.y);

    const jump = (event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        onJump(
            bounds.x + (event.clientX - rect.left - offsetX) / scale,
            bounds.y + (event.clientY - rect.top - offsetY) / scale,
        );
    };

    return (
        <div className="minimap">
            <svg
                width={WIDTH}
                height={HEIGHT}
                onPointerDown={(event) => {
                    event.currentTarget.setPointerCapture(event.pointerId);
                    jump(event);
                }}
                onPointerMove={(event) => {
                    if (event.buttons === 1) jump(event);
                }}
            >
                {nodes.map((node) => {
                    const position = positions[node.id];
                    if (!position) return null;
                    const point = toMap(position.x, position.y);
                    const size = detail === 'block' ? { width: node.blockWidth, height: node.blockHeight } : node;
                    return (
                        <rect
                            key={node.id}
                            className={`minimap-node${node.hub ? ' hub' : ''}`}
                            x={point.x}
                            y={point.y}
                            width={Math.max(1.5, size.width * scale)}
                            height={Math.max(1.5, size.height * scale)}
                        />
                    );
                })}
                <rect
                    className="minimap-view"
                    x={topLeft.x}
                    y={topLeft.y}
                    width={world.width * scale}
                    height={world.height * scale}
                />
            </svg>
        </div>
    );
}

export default memo(Minimap);
