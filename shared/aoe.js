/**
 * Pure Area of Effect (AOE) geometry, sanitization, and grid-cell coverage helpers.
 * Runtime-agnostic (safe for both Node socket router and React/Konva renderer).
 */

export const AOE_SHAPES = Object.freeze({
  CONE: 'cone',
  SQUARE: 'square',
  CIRCLE: 'circle',
});

export const DEFAULT_CONE_ANGLE_DEG = 53.13;
export const MAX_AOE_SHAPES = 60;
export const MAX_AOE_COVERED_CELLS = 2500;
const COORD_LIMIT = 100000;
const DEFAULT_COLOR = '#94a3b8';

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function normalizeAngleDiff(deltaRad) {
  let d = deltaRad;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Validates and normalizes an AOE shape descriptor. Returns null if malformed.
 */
export function sanitizeAoeShape(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const type = Object.values(AOE_SHAPES).includes(raw.type) ? raw.type : null;
  if (!type) return null;

  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 64) : '';
  if (!id) return null;

  const ox = Number(raw.origin?.x);
  const oy = Number(raw.origin?.y);
  const tx = Number(raw.target?.x);
  const ty = Number(raw.target?.y);
  if (
    !Number.isFinite(ox) ||
    !Number.isFinite(oy) ||
    !Number.isFinite(tx) ||
    !Number.isFinite(ty)
  ) {
    return null;
  }

  const rawAngle = Number(raw.angleDeg);
  const angleDeg = Number.isFinite(rawAngle)
    ? clamp(rawAngle, 15, 180)
    : DEFAULT_CONE_ANGLE_DEG;

  const rawRot = Number(raw.rotation);
  const rotation = Number.isFinite(rawRot) ? ((rawRot % 360) + 360) % 360 : 0;

  const color =
    typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color.trim())
      ? raw.color.trim()
      : DEFAULT_COLOR;

  const ownerId =
    typeof raw.ownerId === 'string' && raw.ownerId.trim()
      ? raw.ownerId.trim().slice(0, 80)
      : null;
  const ownerName =
    typeof raw.ownerName === 'string' && raw.ownerName.trim()
      ? raw.ownerName.trim().slice(0, 40)
      : null;

  return {
    id,
    type,
    origin: {
      x: Math.round(clamp(ox, -COORD_LIMIT, COORD_LIMIT) * 10) / 10,
      y: Math.round(clamp(oy, -COORD_LIMIT, COORD_LIMIT) * 10) / 10,
    },
    target: {
      x: Math.round(clamp(tx, -COORD_LIMIT, COORD_LIMIT) * 10) / 10,
      y: Math.round(clamp(ty, -COORD_LIMIT, COORD_LIMIT) * 10) / 10,
    },
    angleDeg,
    rotation,
    color,
    ownerId,
    ownerName,
  };
}

export function sanitizeAoeShapes(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (out.length >= MAX_AOE_SHAPES) break;
    const clean = sanitizeAoeShape(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
  }
  return out;
}

/**
 * Computes map-space geometric quantities for rendering & labeling an AOE shape.
 */
export function getAoeGeometry(shape, gridSize = 35) {
  const safeGrid = Number.isFinite(Number(gridSize)) && Number(gridSize) > 0 ? Number(gridSize) : 35;
  const origin = shape?.origin || { x: 0, y: 0 };
  const target = shape?.target || origin;
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;

  if (shape?.type === AOE_SHAPES.CIRCLE) {
    const radius = Math.hypot(dx, dy);
    const feet = Math.max(5, Math.round(radius / safeGrid) * 5);
    return {
      type: AOE_SHAPES.CIRCLE,
      center: origin,
      radius,
      feet,
      label: `${feet} ft Circle`,
    };
  }

  if (shape?.type === AOE_SHAPES.SQUARE) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    const signX = dx < 0 ? -1 : 1;
    const signY = dy < 0 ? -1 : 1;
    const center = {
      x: origin.x + (signX * side) / 2,
      y: origin.y + (signY * side) / 2,
    };
    const rotation = Number.isFinite(Number(shape.rotation))
      ? ((Number(shape.rotation) % 360) + 360) % 360
      : 0;
    const rotationRad = (rotation * Math.PI) / 180;
    const cos = Math.cos(rotationRad);
    const sin = Math.sin(rotationRad);
    const half = side / 2;
    const localCorners = [
      { x: -half, y: -half },
      { x: half, y: -half },
      { x: half, y: half },
      { x: -half, y: half },
    ];
    const corners = localCorners.map((pt) => ({
      x: center.x + pt.x * cos - pt.y * sin,
      y: center.y + pt.x * sin + pt.y * cos,
    }));
    const feet = Math.max(5, Math.round(side / safeGrid) * 5);
    return {
      type: AOE_SHAPES.SQUARE,
      center,
      side,
      signX,
      signY,
      rotation,
      rotationRad,
      corners,
      feet,
      label: `${feet} ft Square`,
    };
  }

  // Cone
  const length = Math.hypot(dx, dy);
  const directionRad = Math.atan2(dy, dx);
  const angleDeg = Number.isFinite(Number(shape?.angleDeg))
    ? clamp(Number(shape.angleDeg), 15, 180)
    : DEFAULT_CONE_ANGLE_DEG;
  const halfAngleRad = (angleDeg * Math.PI) / 360;
  const pLeft = {
    x: origin.x + length * Math.cos(directionRad - halfAngleRad),
    y: origin.y + length * Math.sin(directionRad - halfAngleRad),
  };
  const pRight = {
    x: origin.x + length * Math.cos(directionRad + halfAngleRad),
    y: origin.y + length * Math.sin(directionRad + halfAngleRad),
  };
  const feet = Math.max(5, Math.round(length / safeGrid) * 5);
  return {
    type: AOE_SHAPES.CONE,
    origin,
    length,
    directionRad,
    directionDeg: (directionRad * 180) / Math.PI,
    angleDeg,
    halfAngleRad,
    pLeft,
    pRight,
    feet,
    label: `${feet} ft Cone`,
  };
}

/**
 * Returns grid cells whose centers fall inside the AOE shape so they can be greyed out.
 */
export function getAoeCoveredCells(shape, gridSize = 35) {
  if (!shape || !shape.origin || !shape.target) return [];
  const safeGrid = Number.isFinite(Number(gridSize)) && Number(gridSize) > 0 ? Number(gridSize) : 35;
  const geom = getAoeGeometry(shape, safeGrid);
  const eps = 1e-4;

  let minX;
  let maxX;
  let minY;
  let maxY;

  if (geom.type === AOE_SHAPES.CIRCLE) {
    if (geom.radius < 1) return [];
    minX = geom.center.x - geom.radius;
    maxX = geom.center.x + geom.radius;
    minY = geom.center.y - geom.radius;
    maxY = geom.center.y + geom.radius;
  } else if (geom.type === AOE_SHAPES.SQUARE) {
    if (geom.side < 1) return [];
    const xs = geom.corners.map((c) => c.x);
    const ys = geom.corners.map((c) => c.y);
    minX = Math.min(...xs);
    maxX = Math.max(...xs);
    minY = Math.min(...ys);
    maxY = Math.max(...ys);
  } else {
    if (geom.length < 1) return [];
    minX = geom.origin.x - geom.length;
    maxX = geom.origin.x + geom.length;
    minY = geom.origin.y - geom.length;
    maxY = geom.origin.y + geom.length;
  }

  const colStart = Math.floor(minX / safeGrid);
  const colEnd = Math.floor(maxX / safeGrid);
  const rowStart = Math.floor(minY / safeGrid);
  const rowEnd = Math.floor(maxY / safeGrid);

  const cells = [];
  const cosNeg = geom.type === AOE_SHAPES.SQUARE ? Math.cos(-geom.rotationRad) : 1;
  const sinNeg = geom.type === AOE_SHAPES.SQUARE ? Math.sin(-geom.rotationRad) : 0;

  for (let row = rowStart; row <= rowEnd; row += 1) {
    const cy = (row + 0.5) * safeGrid;
    for (let col = colStart; col <= colEnd; col += 1) {
      if (cells.length >= MAX_AOE_COVERED_CELLS) return cells;
      const cx = (col + 0.5) * safeGrid;

      let inside = false;
      if (geom.type === AOE_SHAPES.CIRCLE) {
        inside = Math.hypot(cx - geom.center.x, cy - geom.center.y) <= geom.radius + eps;
      } else if (geom.type === AOE_SHAPES.SQUARE) {
        const dx = cx - geom.center.x;
        const dy = cy - geom.center.y;
        const lx = dx * cosNeg - dy * sinNeg;
        const ly = dx * sinNeg + dy * cosNeg;
        const half = geom.side / 2 + eps;
        inside = Math.abs(lx) <= half && Math.abs(ly) <= half;
      } else {
        const vx = cx - geom.origin.x;
        const vy = cy - geom.origin.y;
        const dist = Math.hypot(vx, vy);
        if (dist > eps && dist <= geom.length + eps) {
          const ang = Math.atan2(vy, vx);
          const diff = Math.abs(normalizeAngleDiff(ang - geom.directionRad));
          inside = diff <= geom.halfAngleRad + eps;
        }
      }

      if (inside) {
        cells.push({
          col,
          row,
          x: col * safeGrid,
          y: row * safeGrid,
        });
      }
    }
  }

  return cells;
}

/**
 * Snaps an AOE target coordinate during drag creation/resizing so sizes align to 5 ft grid increments.
 */
export function snapAoeTarget(type, origin, rawTarget, gridSize = 35, { snap = true } = {}) {
  const safeGrid = Number.isFinite(Number(gridSize)) && Number(gridSize) > 0 ? Number(gridSize) : 35;
  if (!snap) {
    return {
      x: Math.round(rawTarget.x),
      y: Math.round(rawTarget.y),
    };
  }

  const dx = rawTarget.x - origin.x;
  const dy = rawTarget.y - origin.y;

  if (type === AOE_SHAPES.SQUARE) {
    const rawSide = Math.max(Math.abs(dx), Math.abs(dy));
    const snappedSide = Math.max(safeGrid, Math.round(rawSide / safeGrid) * safeGrid);
    const signX = dx < 0 ? -1 : 1;
    const signY = dy < 0 ? -1 : 1;
    return {
      x: Math.round((origin.x + signX * snappedSide) * 10) / 10,
      y: Math.round((origin.y + signY * snappedSide) * 10) / 10,
    };
  }

  // Cone & circle snap length/radius along drag angle to 1-cell increments
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return { x: Math.round(origin.x), y: Math.round(origin.y) };
  const snappedDist = Math.max(safeGrid, Math.round(dist / safeGrid) * safeGrid);
  const angle = Math.atan2(dy, dx);
  return {
    x: Math.round((origin.x + Math.cos(angle) * snappedDist) * 10) / 10,
    y: Math.round((origin.y + Math.sin(angle) * snappedDist) * 10) / 10,
  };
}
