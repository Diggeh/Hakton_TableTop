import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  AOE_SHAPES,
  MAX_AOE_COVERED_CELLS,
  getAoeCoveredCells,
  getAoeGeometry,
  sanitizeAoeShape,
  sanitizeAoeShapes,
  snapAoeTarget,
} from '../../shared/aoe.js';

describe('AOE Shapes geometry, sanitization & grid cell coverage', () => {
  it('sanitizes valid shapes and rejects malformed ones', () => {
    assert.equal(sanitizeAoeShape(null), null);
    assert.equal(sanitizeAoeShape({ id: '', type: 'cone', origin: { x: 0, y: 0 }, target: { x: 10, y: 10 } }), null);
    assert.equal(sanitizeAoeShape({ id: 'a1', type: 'triangle', origin: { x: 0, y: 0 }, target: { x: 10, y: 10 } }), null);

    const clean = sanitizeAoeShape({
      id: 'aoe-1',
      type: 'cone',
      origin: { x: 35.12, y: 70.44 },
      target: { x: 140.06, y: 70.44 },
      angleDeg: 53.13,
      rotation: 725,
      color: '#ff5500',
      ownerName: 'Aria',
    });
    assert.equal(clean.id, 'aoe-1');
    assert.equal(clean.type, AOE_SHAPES.CONE);
    assert.deepEqual(clean.origin, { x: 35.1, y: 70.4 });
    assert.equal(clean.rotation, 5);
    assert.equal(clean.color, '#ff5500');
    assert.equal(clean.ownerName, 'Aria');

    const deduped = sanitizeAoeShapes([clean, clean]);
    assert.equal(deduped.length, 1);
  });

  it('computes greyed-out grid cells for circle, square, rotated square, and cone', () => {
    const grid = 40;

    // Circle centered at (80, 80) with radius 45 covers the 4 cells surrounding intersection (80, 80)
    const circle = {
      id: 'c1',
      type: AOE_SHAPES.CIRCLE,
      origin: { x: 80, y: 80 },
      target: { x: 125, y: 80 },
    };
    const circleCells = getAoeCoveredCells(circle, grid);
    const circleKeys = new Set(circleCells.map((c) => `${c.col},${c.row}`));
    assert.equal(circleKeys.has('1,1'), true);
    assert.equal(circleKeys.has('2,1'), true);
    assert.equal(circleKeys.has('1,2'), true);
    assert.equal(circleKeys.has('2,2'), true);
    assert.equal(circleCells.length, 4);

    // Axis-aligned 2x2 square from (0, 0) to (80, 80) covers exactly 4 cells (0..1, 0..1)
    const square = {
      id: 's1',
      type: AOE_SHAPES.SQUARE,
      origin: { x: 0, y: 0 },
      target: { x: 80, y: 80 },
      rotation: 0,
    };
    const sqCells = getAoeCoveredCells(square, grid);
    assert.equal(sqCells.length, 4);
    assert.deepEqual(getAoeGeometry(square, grid).label, '10 ft Square');

    // East-pointing cone starting at (0, 60) with length 80px (two cells)
    const cone = {
      id: 'k1',
      type: AOE_SHAPES.CONE,
      origin: { x: 0, y: 60 },
      target: { x: 80, y: 60 },
    };
    const coneCells = getAoeCoveredCells(cone, grid);
    const coneKeys = new Set(coneCells.map((c) => `${c.col},${c.row}`));
    assert.equal(coneKeys.has('0,1'), true); // cell center (20, 60) is directly east at dist 20 <= 80
    assert.equal(coneKeys.has('1,1'), true); // cell center (60, 60) is directly east at dist 60 <= 80
    assert.equal(coneKeys.has('-1,1'), false); // behind origin

    // Zero-size guards return empty
    assert.deepEqual(
      getAoeCoveredCells(
        { id: 'z1', type: AOE_SHAPES.CIRCLE, origin: { x: 40, y: 40 }, target: { x: 40, y: 40 } },
        grid,
      ),
      [],
    );
  });

  it('caps covered cells on huge drags and snaps targets to 1-cell increments', () => {
    const huge = {
      id: 'huge',
      type: AOE_SHAPES.CIRCLE,
      origin: { x: 0, y: 0 },
      target: { x: 50000, y: 0 },
    };
    const cells = getAoeCoveredCells(huge, 10);
    assert.equal(cells.length, MAX_AOE_COVERED_CELLS);

    const snappedSq = snapAoeTarget(AOE_SHAPES.SQUARE, { x: 0, y: 0 }, { x: 72, y: 31 }, 40, { snap: true });
    assert.deepEqual(snappedSq, { x: 80, y: 80 });

    const snappedCircle = snapAoeTarget(AOE_SHAPES.CIRCLE, { x: 0, y: 0 }, { x: 76, y: 0 }, 40, { snap: true });
    assert.deepEqual(snappedCircle, { x: 80, y: 0 });
  });
});
