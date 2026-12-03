import { useEffect, useRef, useState } from 'react';
import { Circle, Group, Layer, Line, Rect, Text, Wedge } from 'react-konva';
import { DEFAULT_GRID_SIZE } from '../../shared/events.js';
import {
  AOE_SHAPES,
  getAoeCoveredCells,
  getAoeGeometry,
  snapAoeTarget,
} from '../../shared/aoe.js';
import { upsertAoeShape } from '../net/socket.js';
import { canvasStore, useCanvas } from './canvasStore.js';
import { historyStore } from './historyStore.js';
import { screenToMap } from './viewport.js';

const CELL_FILL = 'rgba(148, 163, 184, 0.36)';
const CELL_FILL_DRAFT = 'rgba(148, 163, 184, 0.25)';
const CELL_STROKE = 'rgba(203, 213, 225, 0.42)';

function snapHalfGrid(pt, gridSize, snap) {
  if (!snap) {
    return { x: Math.round(pt.x), y: Math.round(pt.y) };
  }
  const half = gridSize / 2;
  return {
    x: Math.round(pt.x / half) * half,
    y: Math.round(pt.y / half) * half,
  };
}

function AoeShapeGraphic({
  shape,
  gridSize,
  viewportScale,
  selected,
  isDraft,
  interactive,
  onCursor,
}) {
  const [liveShape, setLiveShape] = useState(null);
  const [hovered, setHovered] = useState(false);
  const dragCleanupRef = useRef(null);

  useEffect(() => {
    return () => {
      if (dragCleanupRef.current) {
        dragCleanupRef.current();
        dragCleanupRef.current = null;
      }
    };
  }, []);

  const activeShape = liveShape || shape;
  const geom = getAoeGeometry(activeShape, gridSize);
  const cells = getAoeCoveredCells(activeShape, gridSize);
  const invScale = 1 / (viewportScale || 1);
  const labelScale = Math.max(0.45, Math.min(1.5, invScale));

  const startBodyMove = (event) => {
    if (!interactive || isDraft || event.evt.button !== 0) return;
    event.cancelBubble = true;
    canvasStore.getState().selectAoe(shape.id);

    const stage = event.target.getStage();
    const container = stage?.container();
    if (!container) return;

    if (dragCleanupRef.current) {
      dragCleanupRef.current();
      dragCleanupRef.current = null;
    }

    const rect = container.getBoundingClientRect();
    const startMap = screenToMap(canvasStore.getState().viewport, {
      x: event.evt.clientX - rect.left,
      y: event.evt.clientY - rect.top,
    });
    const startOrigin = { ...shape.origin };
    const startTarget = { ...shape.target };
    let moved = false;
    let latest = shape;

    const onMove = (ev) => {
      const box = container.getBoundingClientRect();
      const mapPt = screenToMap(canvasStore.getState().viewport, {
        x: ev.clientX - box.left,
        y: ev.clientY - box.top,
      });
      const dx = mapPt.x - startMap.x;
      const dy = mapPt.y - startMap.y;
      if (!moved && Math.hypot(dx * viewportScale, dy * viewportScale) <= 3) {
        return;
      }
      moved = true;
      onCursor?.('grabbing');
      const useSnap = canvasStore.getState().snap && !ev.altKey;
      const nextOrigin = snapHalfGrid(
        { x: startOrigin.x + dx, y: startOrigin.y + dy },
        gridSize,
        useSnap,
      );
      const stepX = nextOrigin.x - startOrigin.x;
      const stepY = nextOrigin.y - startOrigin.y;
      latest = {
        ...shape,
        origin: nextOrigin,
        target: {
          x: Math.round((startTarget.x + stepX) * 10) / 10,
          y: Math.round((startTarget.y + stepY) * 10) / 10,
        },
      };
      setLiveShape(latest);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      dragCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      setLiveShape(null);
      onCursor?.('default');
      if (moved) {
        historyStore.getState().push({
          type: 'aoe:upsert',
          label: 'AOE move',
          before: shape,
          after: latest,
        });
        void upsertAoeShape(latest);
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const startResizeDrag = (event) => {
    if (!interactive || isDraft) return;
    event.cancelBubble = true;
    event.evt?.preventDefault?.();
    event.evt?.stopPropagation?.();

    const stage = event.target.getStage();
    const container = stage?.container();
    if (!container) return;

    if (dragCleanupRef.current) {
      dragCleanupRef.current();
      dragCleanupRef.current = null;
    }

    let latest = shape;
    onCursor?.('grabbing');

    const onMove = (ev) => {
      const box = container.getBoundingClientRect();
      const mapPt = screenToMap(canvasStore.getState().viewport, {
        x: ev.clientX - box.left,
        y: ev.clientY - box.top,
      });
      const useSnap = canvasStore.getState().snap && !ev.altKey;
      const nextTarget = snapAoeTarget(shape.type, shape.origin, mapPt, gridSize, {
        snap: useSnap,
      });
      latest = {
        ...shape,
        target: nextTarget,
      };
      setLiveShape(latest);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      dragCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      setLiveShape(null);
      onCursor?.('default');
      if (
        latest.target.x !== shape.target.x ||
        latest.target.y !== shape.target.y
      ) {
        historyStore.getState().push({
          type: 'aoe:upsert',
          label: 'AOE resize',
          before: shape,
          after: latest,
        });
        void upsertAoeShape(latest);
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const startSquareRotate = (event) => {
    if (!interactive || isDraft || shape.type !== AOE_SHAPES.SQUARE) return;
    event.cancelBubble = true;
    event.evt?.preventDefault?.();
    event.evt?.stopPropagation?.();

    const stage = event.target.getStage();
    const container = stage?.container();
    if (!container) return;

    if (dragCleanupRef.current) {
      dragCleanupRef.current();
      dragCleanupRef.current = null;
    }

    let latest = shape;
    const center = geom.center;
    onCursor?.('grabbing');

    const onMove = (ev) => {
      const box = container.getBoundingClientRect();
      const mapPt = screenToMap(canvasStore.getState().viewport, {
        x: ev.clientX - box.left,
        y: ev.clientY - box.top,
      });
      let deg =
        ((Math.atan2(mapPt.y - center.y, mapPt.x - center.x) * 180) / Math.PI +
          90 +
          360) %
        360;
      deg = ev.shiftKey ? (Math.round(deg / 15) * 15) % 360 : Math.round(deg) % 360;
      latest = {
        ...shape,
        rotation: deg,
      };
      setLiveShape(latest);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      dragCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      setLiveShape(null);
      onCursor?.('default');
      if (latest.rotation !== shape.rotation) {
        historyStore.getState().push({
          type: 'aoe:upsert',
          label: 'AOE rotate',
          before: shape,
          after: latest,
        });
        void upsertAoeShape(latest);
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const strokeColor = selected
    ? '#adfcf9'
    : hovered
      ? '#e2e8f0'
      : 'rgba(203, 213, 225, 0.78)';
  const strokeWidth = (selected ? 2.2 : 1.5) * invScale;
  const caption = `${geom.label} · ${cells.length} sq`;
  const pillW = Math.max(82, caption.length * 6.5 + 16);
  const labelPos =
    geom.type === AOE_SHAPES.SQUARE
      ? { x: geom.center.x, y: geom.center.y - geom.side / 2 - 26 * labelScale }
      : geom.type === AOE_SHAPES.CIRCLE
        ? { x: geom.center.x, y: geom.center.y - geom.radius - 26 * labelScale }
        : {
            x: activeShape.target.x,
            y: activeShape.target.y - 26 * labelScale,
          };

  const rotRad = geom.type === AOE_SHAPES.SQUARE ? geom.rotationRad : 0;
  const rotateBadgePos =
    geom.type === AOE_SHAPES.SQUARE
      ? {
          x: geom.center.x + (geom.side / 2 + 22 * invScale) * Math.sin(rotRad),
          y: geom.center.y - (geom.side / 2 + 22 * invScale) * Math.cos(rotRad),
        }
      : null;

  return (
    <Group>
      {/* Greyed-out covered grid cells */}
      {cells.map((cell) => (
        <Rect
          key={`${cell.col}:${cell.row}`}
          x={cell.x}
          y={cell.y}
          width={gridSize}
          height={gridSize}
          fill={isDraft ? CELL_FILL_DRAFT : CELL_FILL}
          stroke={CELL_STROKE}
          strokeWidth={1 * invScale}
          listening={false}
          perfectDrawEnabled={false}
        />
      ))}

      {/* Outline & interactive hit shape */}
      {geom.type === AOE_SHAPES.CIRCLE && (
        <Circle
          x={geom.center.x}
          y={geom.center.y}
          radius={Math.max(4, geom.radius)}
          fill="rgba(148, 163, 184, 0.08)"
          stroke={strokeColor}
          strokeWidth={strokeWidth}
          dash={selected || isDraft ? [6 * invScale, 4 * invScale] : undefined}
          listening={interactive && !isDraft}
          onMouseDown={startBodyMove}
          onMouseEnter={() => {
            setHovered(true);
            if (interactive && !isDraft) onCursor?.('move');
          }}
          onMouseLeave={() => {
            setHovered(false);
            if (interactive && !isDraft) onCursor?.('default');
          }}
        />
      )}

      {geom.type === AOE_SHAPES.SQUARE && (
        <Rect
          x={geom.center.x}
          y={geom.center.y}
          width={Math.max(4, geom.side)}
          height={Math.max(4, geom.side)}
          offsetX={Math.max(4, geom.side) / 2}
          offsetY={Math.max(4, geom.side) / 2}
          rotation={geom.rotation}
          fill="rgba(148, 163, 184, 0.08)"
          stroke={strokeColor}
          strokeWidth={strokeWidth}
          dash={selected || isDraft ? [6 * invScale, 4 * invScale] : undefined}
          listening={interactive && !isDraft}
          onMouseDown={startBodyMove}
          onMouseEnter={() => {
            setHovered(true);
            if (interactive && !isDraft) onCursor?.('move');
          }}
          onMouseLeave={() => {
            setHovered(false);
            if (interactive && !isDraft) onCursor?.('default');
          }}
        />
      )}

      {geom.type === AOE_SHAPES.CONE && (
        <Wedge
          x={geom.origin.x}
          y={geom.origin.y}
          radius={Math.max(4, geom.length)}
          angle={geom.angleDeg}
          rotation={geom.directionDeg - geom.angleDeg / 2}
          fill="rgba(148, 163, 184, 0.08)"
          stroke={strokeColor}
          strokeWidth={strokeWidth}
          dash={selected || isDraft ? [6 * invScale, 4 * invScale] : undefined}
          listening={interactive && !isDraft}
          onMouseDown={startBodyMove}
          onMouseEnter={() => {
            setHovered(true);
            if (interactive && !isDraft) onCursor?.('move');
          }}
          onMouseLeave={() => {
            setHovered(false);
            if (interactive && !isDraft) onCursor?.('default');
          }}
        />
      )}

      {/* Origin point marker */}
      <Circle
        x={activeShape.origin.x}
        y={activeShape.origin.y}
        radius={4 * invScale}
        fill={selected ? '#adfcf9' : '#cbd5e1'}
        stroke="#081824"
        strokeWidth={1.5 * invScale}
        listening={false}
      />

      {/* Resize / Aim Handle on selected placed AOE shape */}
      {selected && !isDraft && interactive && (
        <>
          <Line
            points={[
              activeShape.origin.x,
              activeShape.origin.y,
              activeShape.target.x,
              activeShape.target.y,
            ]}
            stroke="rgba(173, 252, 249, 0.45)"
            strokeWidth={1.2 * invScale}
            dash={[4 * invScale, 4 * invScale]}
            listening={false}
          />
          <Circle
            x={activeShape.target.x}
            y={activeShape.target.y}
            radius={7 * invScale}
            hitStrokeWidth={12}
            fill="#adfcf9"
            stroke="#081824"
            strokeWidth={2 * invScale}
            onMouseDown={startResizeDrag}
            onTouchStart={startResizeDrag}
            onMouseEnter={(e) => {
              e.cancelBubble = true;
              onCursor?.('nwse-resize');
            }}
            onMouseLeave={(e) => {
              e.cancelBubble = true;
              onCursor?.('default');
            }}
          />
          {rotateBadgePos && (
            <Circle
              x={rotateBadgePos.x}
              y={rotateBadgePos.y}
              radius={6.5 * invScale}
              hitStrokeWidth={10}
              fill="#ffd57a"
              stroke="#081824"
              strokeWidth={1.8 * invScale}
              onMouseDown={startSquareRotate}
              onTouchStart={startSquareRotate}
              onMouseEnter={(e) => {
                e.cancelBubble = true;
                onCursor?.('grab');
              }}
              onMouseLeave={(e) => {
                e.cancelBubble = true;
                onCursor?.('default');
              }}
            />
          )}
        </>
      )}

      {/* Floating size & cell-count label */}
      {(isDraft || selected || hovered) && (
        <Group
          x={labelPos.x - (pillW * labelScale) / 2}
          y={labelPos.y}
          scaleX={labelScale}
          scaleY={labelScale}
          listening={false}
        >
          <Rect
            width={pillW}
            height={20}
            cornerRadius={10}
            fill="rgba(10, 22, 32, 0.92)"
            stroke={selected ? '#adfcf9' : 'rgba(203, 213, 225, 0.6)'}
            strokeWidth={1.2}
          />
          <Text
            text={caption}
            x={0}
            y={4}
            width={pillW}
            align="center"
            fontSize={11}
            fontStyle="bold"
            fill="#eefcf9"
          />
        </Group>
      )}
    </Group>
  );
}

/**
 * Renders persistent Area of Effect shapes (Cone, Square, Circle) and shades affected grid cells grey.
 */
export default function AoeLayer({
  gridSize = DEFAULT_GRID_SIZE,
  draftShape = null,
  interactive = true,
  onCursor,
}) {
  const aoeShapes = useCanvas((state) => state.aoeShapes);
  const selectedAoeId = useCanvas((state) => state.selectedAoeId);
  const viewportScale = useCanvas((state) => state.viewport.scale);

  if ((!aoeShapes || aoeShapes.length === 0) && !draftShape) return null;

  return (
    <Layer listening={interactive}>
      {(aoeShapes || []).map((shape) => (
        <AoeShapeGraphic
          key={shape.id}
          shape={shape}
          gridSize={gridSize}
          viewportScale={viewportScale}
          selected={selectedAoeId === shape.id}
          isDraft={false}
          interactive={interactive}
          onCursor={onCursor}
        />
      ))}
      {draftShape && (
        <AoeShapeGraphic
          key="aoe-draft"
          shape={draftShape}
          gridSize={gridSize}
          viewportScale={viewportScale}
          selected
          isDraft
          interactive={false}
          onCursor={onCursor}
        />
      )}
    </Layer>
  );
}
