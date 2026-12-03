import { useCallback, useEffect, useRef, useState } from 'react';
import Konva from 'konva';
import { Stage, Layer, Line } from 'react-konva';
import { DEFAULT_GRID_SIZE } from '../../shared/events.js';
import { snapAoeTarget } from '../../shared/aoe.js';
import { sessionStore, useSession } from '../store/sessionStore.js';
import {
  deleteAoeShape,
  emitRulerClear,
  emitRulerUpdate,
  updateSceneMap,
  upsertAoeShape,
} from '../net/socket.js';
import { canvasStore, useCanvas } from './canvasStore.js';
import { historyStore } from './historyStore.js';
import { executeHistoryCommand } from './historyExecutor.js';
import { selectTokensInLasso } from './lasso.js';
import { screenToMap, snapPoint } from './viewport.js';
import {
  detectClosedLoop,
  findNearestWallSegment,
  getAllCollisionWalls,
  projectPointOnSegment,
} from './fogVision.js';
import MapLayer from './MapLayer.jsx';
import GridLayer from './GridLayer.jsx';
import AoeLayer from './AoeLayer.jsx';
import TokenLayer from './TokenLayer.jsx';
import FogLayer from './FogLayer.jsx';
import RulerLayer from './RulerLayer.jsx';

// Only the primary mouse button starts a token drag; middle-click always pans.
Konva.dragButtons = [0];

function isTypingTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

/**
 * Live tabletop stage. The stage transform is the single source of zoom/pan;
 * it is applied imperatively from the vanilla canvas store so 60fps panning
 * never re-renders React.
 */
export default function MapStage({ width, height, role, onDeleteSelection }) {
  const map = useSession((state) => state.map);
  const currentUser = useSession((state) => state.currentUser);
  const stageRef = useRef(null);
  const panRef = useRef(null);
  const spaceRef = useRef(false);
  const fittedForMap = useRef(null);

  const isDM = role === 'DM' || role === 'dm' || currentUser?.role === 'dm' || currentUser?.role === 'DM';

  const gridVisible = useCanvas((state) => state.gridVisible);
  const selectTool = useCanvas((state) => state.selectTool);
  const rulerMode = useCanvas((state) => state.rulerMode);
  const rulerShareWithTable = useCanvas((state) => state.rulerShareWithTable);
  const aoeToolShape = useCanvas((state) => state.aoeToolShape);
  const viewportScale = useCanvas((state) => state.viewport.scale);
  const fogTool = useCanvas((state) => state.fogTool);
  const fogShapes = useCanvas((state) => state.fogShapes);
  const walls = useCanvas((state) => state.walls);
  const fogSyncTimerRef = useRef(null);
  const rulerDraftRef = useRef(null);
  const aoeDraftRef = useRef(null);
  const panCleanupRef = useRef(null);
  const [panMode, setPanMode] = useState(false);
  const [draftShape, setDraftShape] = useState(null);
  const [lassoDraft, setLassoDraft] = useState(null);
  const [rulerDraft, setRulerDraft] = useState(null);
  const [aoeDraft, setAoeDraft] = useState(null);
  const [polygonDraft, setPolygonDraft] = useState([]);
  const [mouseMapPos, setMouseMapPos] = useState(null);

  const pushFogHistory = useCallback((before, after, label = 'fog edit') => {
    if (!before || !after) return;
    historyStore.getState().push({
      type: 'fog:change',
      label,
      before,
      after,
    });
  }, []);

  const handleFinishPolygon = useCallback(() => {
    if (polygonDraft.length >= 6) {
      const store = canvasStore.getState();
      const before = { fogShapes: store.fogShapes, walls: store.walls };
      store.addFogShape({
        type: 'polygon',
        points: polygonDraft,
      });
      const afterState = canvasStore.getState();
      pushFogHistory(
        before,
        { fogShapes: afterState.fogShapes, walls: afterState.walls },
        'fog polygon',
      );
      setPolygonDraft([]);
    }
  }, [polygonDraft, pushFogHistory]);

  const setCursor = useCallback((cursor) => {
    const container = stageRef.current?.container();
    if (container) container.style.cursor = cursor;
  }, []);

  // Keep the Konva stage transform in sync with the vanilla viewport store.
  useEffect(() => {
    let previous = canvasStore.getState().viewport;

    const apply = () => {
      const stage = stageRef.current;
      if (!stage) return;
      const { viewport } = canvasStore.getState();
      stage.scale({ x: viewport.scale, y: viewport.scale });
      stage.position({ x: viewport.x, y: viewport.y });
      stage.batchDraw();
    };

    apply();
    const unsubscribe = canvasStore.subscribe((state) => {
      if (state.viewport !== previous) {
        previous = state.viewport;
        apply();
      }
    });
    return unsubscribe;
  }, []);

  // Center each newly loaded scene at 100% zoom so default 35px cells render at 1:1 scale.
  useEffect(() => {
    if (!width || !height) return;
    const store = canvasStore.getState();
    store.setViewportSize({ width, height });
    if (!map) return;
    const mapW = map.width || 1920;
    const mapH = map.height || 1080;
    store.setMapSize({
      width: mapW,
      height: mapH,
    });
    if (fittedForMap.current !== map.id) {
      fittedForMap.current = map.id;
      store.setViewport({
        x: Math.round((width - mapW) / 2),
        y: Math.round((height - mapH) / 2),
        scale: 1,
      });
    }
  }, [width, height, map]);

  // Persist Fog of War & wall/door edits to SQLite for the active scene (DM only).
  useEffect(() => {
    if (!map?.id || !isDM) return undefined;
    const nextScene = {
      fogShapes: Array.isArray(fogShapes) ? fogShapes : [],
      walls: Array.isArray(walls) ? walls : [],
    };
    const serverScene = {
      fogShapes: Array.isArray(map.sceneData?.fogShapes) ? map.sceneData.fogShapes : [],
      walls: Array.isArray(map.sceneData?.walls) ? map.sceneData.walls : [],
    };
    if (JSON.stringify(nextScene) === JSON.stringify(serverScene)) return undefined;

    if (fogSyncTimerRef.current) clearTimeout(fogSyncTimerRef.current);
    fogSyncTimerRef.current = setTimeout(() => {
      fogSyncTimerRef.current = null;
      void updateSceneMap({ id: map.id, sceneData: nextScene });
    }, 180);
    return () => {
      if (fogSyncTimerRef.current) {
        clearTimeout(fogSyncTimerRef.current);
        fogSyncTimerRef.current = null;
      }
    };
  }, [fogShapes, walls, isDM, map?.id, map?.sceneData]);

  // Cleanup any window-level pan listener on unmount
  useEffect(() => {
    return () => {
      if (panCleanupRef.current) {
        panCleanupRef.current();
        panCleanupRef.current = null;
      }
    };
  }, []);

  // Reset draft when switching fog or selection tools
  useEffect(() => {
    setDraftShape(null);
    setPolygonDraft([]);
  }, [fogTool]);

  useEffect(() => {
    if (
      (selectTool === 'lasso' || selectTool === 'ruler' || selectTool === 'aoe') &&
      !fogTool &&
      !panMode
    ) {
      setCursor('crosshair');
    } else if (!panMode && !panRef.current) {
      setCursor('default');
      setLassoDraft(null);
      if (rulerDraftRef.current) {
        rulerDraftRef.current = null;
        setRulerDraft(null);
        emitRulerClear();
      }
      if (aoeDraftRef.current) {
        aoeDraftRef.current = null;
        setAoeDraft(null);
      }
    }
  }, [selectTool, fogTool, panMode, setCursor]);

  const broadcastRulerDraft = useCallback(
    (points) => {
      if (!Array.isArray(points) || points.length < 2) return;
      emitRulerUpdate({
        points,
        mode: rulerMode,
        feetPerCell: 5,
        color: isDM ? '#adfcf9' : '#ffd57a',
        shared: isDM ? rulerShareWithTable : true,
      });
    },
    [isDM, rulerMode, rulerShareWithTable],
  );

  // Sync DM share toggle immediately if toggled mid-drag
  useEffect(() => {
    if (rulerDraftRef.current?.points?.length >= 2) {
      broadcastRulerDraft(rulerDraftRef.current.points);
    }
  }, [rulerShareWithTable, rulerMode, broadcastRulerDraft]);

  // Keyboard: Ctrl+Z/Y Undo/Redo, space pans, +/- zooms, 0 fits, Enter finishes polygon, Escape clears selection/tool, Delete removes selection/AOE.
  useEffect(() => {
    const onKeyDown = (event) => {
      if (isTypingTarget(event.target)) return;
      if (
        typeof document !== 'undefined' &&
        document.querySelector('.modal-backdrop, .notes-confirm-backdrop')
      ) {
        return;
      }

      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === 'z') {
          event.preventDefault();
          if (event.shiftKey) {
            void historyStore.getState().redo(executeHistoryCommand);
          } else {
            void historyStore.getState().undo(executeHistoryCommand);
          }
          return;
        }
        if (key === 'y') {
          event.preventDefault();
          void historyStore.getState().redo(executeHistoryCommand);
          return;
        }
      }

      if (event.code === 'Space') {
        if (event.target?.tagName === 'BUTTON') return;
        event.preventDefault();
        if (rulerDraftRef.current) {
          if (event.repeat) return;
          const cur = rulerDraftRef.current.points;
          const tail = cur[cur.length - 1];
          const next = [...cur, { ...tail }];
          rulerDraftRef.current = { points: next };
          setRulerDraft({ points: next });
          broadcastRulerDraft(next);
          return;
        }
        if (canvasStore.getState().draggingIds.length > 0) return;
        if (!spaceRef.current) {
          spaceRef.current = true;
          setPanMode(true);
          setCursor('grab');
        }
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) return;

      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        canvasStore.getState().zoomBy(1.2);
      } else if (event.key === '-') {
        event.preventDefault();
        canvasStore.getState().zoomBy(1 / 1.2);
      } else if (event.key === '0') {
        event.preventDefault();
        canvasStore.getState().fit();
      } else if (event.key === 'Enter' && polygonDraft.length >= 6) {
        event.preventDefault();
        handleFinishPolygon();
      } else if (event.key === 'Escape') {
        canvasStore.getState().clearSelection();
        setDraftShape(null);
        setLassoDraft(null);
        if (rulerDraftRef.current) {
          rulerDraftRef.current = null;
          setRulerDraft(null);
          emitRulerClear();
        }
        if (aoeDraftRef.current) {
          aoeDraftRef.current = null;
          setAoeDraft(null);
        }
        setPolygonDraft([]);
        canvasStore.getState().setSelectTool('select');
        if (canvasStore.getState().fogTool) {
          canvasStore.getState().setFogTool(null);
        }
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        const selectedAoeId = canvasStore.getState().selectedAoeId;
        if (selectedAoeId) {
          const shape = canvasStore
            .getState()
            .aoeShapes.find((s) => s.id === selectedAoeId);
          event.preventDefault();
          if (shape) {
            historyStore.getState().push({
              type: 'aoe:delete',
              label: 'AOE shape',
              shape,
            });
          }
          void deleteAoeShape(selectedAoeId);
          return;
        }
        if (role === 'DM' && onDeleteSelection) {
          event.preventDefault();
          onDeleteSelection();
        }
      }
    };

    const onKeyUp = (event) => {
      if (event.code !== 'Space') return;
      spaceRef.current = false;
      setPanMode(false);
      if (!panRef.current) {
        setCursor(
          selectTool === 'lasso' || selectTool === 'ruler' || selectTool === 'aoe'
            ? 'crosshair'
            : 'default',
        );
      }
    };

    const onBlur = () => {
      spaceRef.current = false;
      setPanMode(false);
      if (!panRef.current) {
        setCursor(
          selectTool === 'lasso' || selectTool === 'ruler' || selectTool === 'aoe'
            ? 'crosshair'
            : 'default',
        );
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [broadcastRulerDraft, handleFinishPolygon, onDeleteSelection, polygonDraft, role, selectTool, setCursor]);

  const finalizeAoeDraft = useCallback(
    (gridSizePx) => {
      const current = aoeDraftRef.current;
      aoeDraftRef.current = null;
      setAoeDraft(null);
      if (!current) return;
      const dist = Math.hypot(
        current.target.x - current.origin.x,
        current.target.y - current.origin.y,
      );
      if (dist >= Math.max(8, gridSizePx * 0.4)) {
        const finalShape = {
          ...current,
          id:
            globalThis.crypto?.randomUUID?.()
              ? `aoe_${globalThis.crypto.randomUUID()}`
              : `aoe_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        };
        historyStore.getState().push({
          type: 'aoe:upsert',
          label: `${finalShape.type} AOE`,
          before: null,
          after: finalShape,
        });
        void upsertAoeShape(finalShape);
        canvasStore.getState().selectAoe(finalShape.id);
      }
    },
    [],
  );

  const handleMouseDown = (event) => {
    const stage = stageRef.current;
    if (!stage) return;
    const native = event.evt;
    const lockedTokenId = native.__haktonLockedTokenId || null;
    const isEmpty = event.target === stage;
    const isMiddle = native.button === 1;

    const pointer = stage.getPointerPosition();
    if (!pointer) return;

    // AOE Shapes click-and-drag tool (available to both DM and Players)
    if (
      selectTool === 'aoe' &&
      !fogTool &&
      native.button === 0 &&
      !spaceRef.current
    ) {
      native.preventDefault();
      const mapPt = screenToMap(canvasStore.getState().viewport, pointer);
      const grid = map?.gridSize || DEFAULT_GRID_SIZE;
      const snapEnabled = canvasStore.getState().snap && !native.altKey;
      const half = grid / 2;
      const origin = snapEnabled
        ? {
            x: Math.round(mapPt.x / half) * half,
            y: Math.round(mapPt.y / half) * half,
          }
        : { x: Math.round(mapPt.x), y: Math.round(mapPt.y) };
      const draft = {
        id: 'aoe-draft',
        type: aoeToolShape,
        origin,
        target: origin,
        rotation: 0,
        ownerId: currentUser?.id ?? null,
        ownerName: currentUser?.displayName ?? null,
      };
      aoeDraftRef.current = draft;
      setAoeDraft(draft);
      setCursor('crosshair');

      const onWinUp = () => {
        window.removeEventListener('mouseup', onWinUp);
        if (aoeDraftRef.current) {
          finalizeAoeDraft(grid);
          setCursor(spaceRef.current ? 'grab' : 'crosshair');
        }
      };
      window.addEventListener('mouseup', onWinUp);
      return;
    }

    // DM Fog & Wall manual drawing tools
    if (
      isDM &&
      fogTool &&
      fogTool !== 'erase' &&
      native.button === 0 &&
      !spaceRef.current
    ) {
      native.preventDefault();
      const mapPt = screenToMap(canvasStore.getState().viewport, pointer);

      if (fogTool === 'polygon') {
        if (polygonDraft.length >= 6) {
          const firstX = polygonDraft[0];
          const firstY = polygonDraft[1];
          if (Math.hypot(mapPt.x - firstX, mapPt.y - firstY) < 22) {
            handleFinishPolygon();
            return;
          }
        }
        // Ensure side length is not too small (minimum 12px)
        if (polygonDraft.length >= 2) {
          const prevX = polygonDraft[polygonDraft.length - 2];
          const prevY = polygonDraft[polygonDraft.length - 1];
          if (Math.hypot(mapPt.x - prevX, mapPt.y - prevY) < 12) {
            return;
          }
        }
        setPolygonDraft((prev) => [...prev, mapPt.x, mapPt.y]);
        return;
      }

      if (fogTool === 'door') {
        const store = canvasStore.getState();
        const nearExistingDoor = store.walls.some(
          (w) =>
            w.isDoor &&
            Math.hypot(
              mapPt.x - (w.p1.x + w.p2.x) / 2,
              mapPt.y - (w.p1.y + w.p2.y) / 2,
            ) <= 14,
        );
        if (nearExistingDoor) return;

        const allWalls = getAllCollisionWalls(store.walls, store.fogShapes);
        const solidWalls = allWalls.filter((w) => !w.isDoor);
        const nearest = findNearestWallSegment(mapPt, solidWalls, 48);
        if (nearest) {
          const p1 = { x: Math.round(nearest.point.x), y: Math.round(nearest.point.y) };
          setDraftShape({
            type: 'door',
            p1,
            p2: p1,
            anchorWall: nearest.wall,
          });
        } else {
          const snap = store.snap;
          const grid = map?.gridSize || DEFAULT_GRID_SIZE;
          const startPt = snap ? snapPoint(mapPt, grid) : { x: Math.round(mapPt.x), y: Math.round(mapPt.y) };
          setDraftShape({
            type: 'door',
            p1: startPt,
            p2: startPt,
            anchorWall: null,
          });
        }
        return;
      }

      if (fogTool === 'rect') {
        setDraftShape({
          type: 'rect',
          x: mapPt.x,
          y: mapPt.y,
          width: 0,
          height: 0,
        });
        return;
      }

      if (fogTool === 'circle') {
        setDraftShape({
          type: 'circle',
          x: mapPt.x,
          y: mapPt.y,
          radius: 0,
        });
        return;
      }

      if (fogTool === 'line') {
        setDraftShape({
          type: 'line',
          points: [mapPt.x, mapPt.y],
          strokeWidth: 44,
        });
        return;
      }

      if (fogTool === 'wall') {
        setDraftShape({
          type: 'wall',
          p1: mapPt,
          p2: mapPt,
        });
        return;
      }
    }

    // Right-click while dragging a ruler drops a waypoint
    if (rulerDraftRef.current && native.button === 2) {
      native.preventDefault();
      const cur = rulerDraftRef.current.points;
      const tail = cur[cur.length - 1];
      const next = [...cur, { ...tail }];
      rulerDraftRef.current = { points: next };
      setRulerDraft({ points: next });
      broadcastRulerDraft(next);
      return;
    }

    // Ruler / Measure distance tool (Owlbear-style drag + waypoints)
    if (
      selectTool === 'ruler' &&
      !fogTool &&
      native.button === 0 &&
      !spaceRef.current
    ) {
      native.preventDefault();
      const mapPt = screenToMap(canvasStore.getState().viewport, pointer);
      const grid = map?.gridSize || DEFAULT_GRID_SIZE;
      const startPt =
        canvasStore.getState().snap && !native.altKey
          ? snapPoint(mapPt, grid)
          : { x: Math.round(mapPt.x), y: Math.round(mapPt.y) };
      const initial = { points: [startPt, startPt] };
      rulerDraftRef.current = initial;
      setRulerDraft(initial);
      broadcastRulerDraft(initial.points);
      setCursor('crosshair');
      return;
    }

    // Freehand Lasso multi-select tool
    if (
      selectTool === 'lasso' &&
      !fogTool &&
      isEmpty &&
      native.button === 0 &&
      !spaceRef.current
    ) {
      native.preventDefault();
      const mapPt = screenToMap(canvasStore.getState().viewport, pointer);
      setLassoDraft({
        points: [mapPt.x, mapPt.y],
        additive: Boolean(native.shiftKey),
      });
      setCursor('crosshair');
      return;
    }

    const canStartPan =
      isMiddle ||
      spaceRef.current ||
      (isEmpty && native.button === 0) ||
      (Boolean(lockedTokenId) &&
        native.button === 0 &&
        !fogTool &&
        selectTool === 'select');

    if (!canStartPan) {
      return;
    }

    native.preventDefault();
    if (isEmpty && native.button === 0 && !lockedTokenId) {
      canvasStore.getState().clearSelection();
    }

    if (panCleanupRef.current) {
      panCleanupRef.current();
      panCleanupRef.current = null;
    }

    const panState = {
      startClientX: native.clientX,
      startClientY: native.clientY,
      viewport: canvasStore.getState().viewport,
      lockedTokenId: lockedTokenId && !isMiddle && !spaceRef.current ? lockedTokenId : null,
      additive: Boolean(native.shiftKey),
      moved: !lockedTokenId || isMiddle || spaceRef.current,
    };
    panRef.current = panState;
    if (panState.moved) {
      setCursor('grabbing');
    }

    const onWindowMouseMove = (ev) => {
      const current = panRef.current;
      if (!current) return;
      const dx = ev.clientX - current.startClientX;
      const dy = ev.clientY - current.startClientY;
      if (!current.moved) {
        if (Math.hypot(dx, dy) <= 4) return;
        current.moved = true;
        setCursor('grabbing');
      }
      canvasStore.getState().setViewport({
        x: current.viewport.x + dx,
        y: current.viewport.y + dy,
        scale: current.viewport.scale,
      });
    };

    const cleanupPan = () => {
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
      window.removeEventListener('blur', onWindowMouseUp);
      panCleanupRef.current = null;
    };

    const onWindowMouseUp = () => {
      const finished = panRef.current;
      panRef.current = null;
      cleanupPan();
      setCursor(
        spaceRef.current
          ? 'grab'
          : selectTool === 'lasso' || selectTool === 'ruler' || selectTool === 'aoe'
            ? 'crosshair'
            : 'default',
      );
      if (finished?.lockedTokenId && !finished.moved) {
        canvasStore.getState().selectToken(finished.lockedTokenId, finished.additive);
      }
    };

    panCleanupRef.current = cleanupPan;
    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);
    window.addEventListener('blur', onWindowMouseUp);
  };

  const handleMouseMove = (event) => {
    const stage = stageRef.current;
    if (!stage) return;
    const pointer = stage.getPointerPosition();
    if (!pointer) return;

    const mapPt = screenToMap(canvasStore.getState().viewport, pointer);
    if (fogTool === 'door' || fogTool === 'polygon') setMouseMapPos(mapPt);

    if (aoeDraftRef.current) {
      const grid = map?.gridSize || DEFAULT_GRID_SIZE;
      const altBypass = Boolean(event?.evt?.altKey);
      const nextTarget = snapAoeTarget(
        aoeDraftRef.current.type,
        aoeDraftRef.current.origin,
        mapPt,
        grid,
        { snap: canvasStore.getState().snap && !altBypass },
      );
      const nextDraft = {
        ...aoeDraftRef.current,
        target: nextTarget,
      };
      aoeDraftRef.current = nextDraft;
      setAoeDraft(nextDraft);
      return;
    }

    if (rulerDraftRef.current) {
      const grid = map?.gridSize || DEFAULT_GRID_SIZE;
      const altBypass = Boolean(event?.evt?.altKey);
      const endPt =
        canvasStore.getState().snap && !altBypass
          ? snapPoint(mapPt, grid)
          : { x: Math.round(mapPt.x), y: Math.round(mapPt.y) };
      const prevPts = rulerDraftRef.current.points;
      const nextPts = [...prevPts.slice(0, -1), endPt];
      rulerDraftRef.current = { points: nextPts };
      setRulerDraft({ points: nextPts });
      broadcastRulerDraft(nextPts);
      return;
    }

    if (lassoDraft) {
      setLassoDraft((prev) => {
        if (!prev) return null;
        const pts = prev.points;
        const lastX = pts[pts.length - 2];
        const lastY = pts[pts.length - 1];
        const minStep = 4 / (canvasStore.getState().viewport.scale || 1);
        if (Math.hypot(mapPt.x - lastX, mapPt.y - lastY) < minStep) return prev;
        return { ...prev, points: [...pts, mapPt.x, mapPt.y] };
      });
      return;
    }

    if (draftShape) {
      setDraftShape((prev) => {
        if (!prev) return null;
        if (prev.type === 'rect') {
          return {
            ...prev,
            width: mapPt.x - prev.x,
            height: mapPt.y - prev.y,
          };
        }
        if (prev.type === 'circle') {
          return {
            ...prev,
            radius: Math.hypot(mapPt.x - prev.x, mapPt.y - prev.y),
          };
        }
        if (prev.type === 'line') {
          return {
            ...prev,
            points: [...prev.points, mapPt.x, mapPt.y],
          };
        }
        if (prev.type === 'wall') {
          return {
            ...prev,
            p2: mapPt,
          };
        }
        if (prev.type === 'door') {
          if (prev.anchorWall) {
            const proj = projectPointOnSegment(mapPt, prev.anchorWall.p1, prev.anchorWall.p2);
            return {
              ...prev,
              p2: { x: Math.round(proj.x), y: Math.round(proj.y) },
            };
          }
          const snap = canvasStore.getState().snap;
          const grid = map?.gridSize || DEFAULT_GRID_SIZE;
          const endPt = snap ? snapPoint(mapPt, grid) : { x: Math.round(mapPt.x), y: Math.round(mapPt.y) };
          return {
            ...prev,
            p2: endPt,
          };
        }
        return prev;
      });
      return;
    }

    const pan = panRef.current;
    if (!pan) return;
    canvasStore.getState().setViewport({
      x: pan.viewport.x + (pointer.x - pan.start.x),
      y: pan.viewport.y + (pointer.y - pan.start.y),
      scale: pan.viewport.scale,
    });
  };

  const endPan = (event) => {
    if (aoeDraftRef.current) {
      finalizeAoeDraft(map?.gridSize || DEFAULT_GRID_SIZE);
      setCursor(spaceRef.current ? 'grab' : 'crosshair');
      return;
    }

    if (rulerDraftRef.current) {
      if (event?.evt?.button === 2) return;
      rulerDraftRef.current = null;
      setRulerDraft(null);
      emitRulerClear();
      setCursor(spaceRef.current ? 'grab' : 'crosshair');
      return;
    }

    if (lassoDraft) {
      const current = lassoDraft;
      setLassoDraft(null);
      const store = canvasStore.getState();
      if (current.points.length >= 6) {
        const allTokens = Object.values(sessionStore.getState().tokens || {});
        const matched = selectTokensInLasso(allTokens, current.points, {
          includeMaps: false,
          filterFn: (t) =>
            isDM || (!t.locked && (!t.ownerId || t.ownerId === currentUser?.id)),
        });
        if (current.additive) {
          store.setSelection([...store.selectedIds, ...matched]);
        } else {
          store.setSelection(matched);
        }
      } else if (!current.additive) {
        store.clearSelection();
      }
      store.setSelectTool('select');
      setCursor(spaceRef.current ? 'grab' : 'default');
      return;
    }

    if (draftShape) {
      const current = draftShape;
      setDraftShape(null);
      const store = canvasStore.getState();
      const before = { fogShapes: store.fogShapes, walls: store.walls };
      let added = false;
      let label = 'fog edit';
      if (
        current.type === 'rect' &&
        Math.abs(current.width) > 8 &&
        Math.abs(current.height) > 8
      ) {
        store.addFogShape(current);
        added = true;
        label = 'fog rectangle';
      } else if (current.type === 'circle' && current.radius > 8) {
        store.addFogShape(current);
        added = true;
        label = 'fog circle';
      } else if (current.type === 'line' && current.points.length >= 4) {
        const loop = detectClosedLoop(current.points, 45);
        if (loop.isClosed && Array.isArray(loop.points) && loop.points.length >= 6) {
          store.addFogShape({
            type: 'polygon',
            points: loop.points,
          });
        } else {
          store.addFogShape(current);
        }
        added = true;
        label = 'fog brush';
      } else if (
        current.type === 'wall' &&
        Math.hypot(
          current.p2.x - current.p1.x,
          current.p2.y - current.p1.y,
        ) > 8
      ) {
        store.addWall({
          p1: current.p1,
          p2: current.p2,
          isDoor: false,
          isOpen: false,
        });
        added = true;
        label = 'wall';
      } else if (current.type === 'door') {
        const dist = Math.hypot(
          current.p2.x - current.p1.x,
          current.p2.y - current.p1.y,
        );
        if (dist >= 14) {
          store.addWall({
            p1: current.p1,
            p2: current.p2,
            isDoor: true,
            isOpen: false,
            wallId: current.anchorWall?.id ?? null,
          });
          added = true;
          label = 'door';
        } else if (current.anchorWall) {
          const wall = current.anchorWall;
          const wallLen = Math.hypot(wall.p2.x - wall.p1.x, wall.p2.y - wall.p1.y);
          const ux = (wall.p2.x - wall.p1.x) / (wallLen || 1);
          const uy = (wall.p2.y - wall.p1.y) / (wallLen || 1);
          const half = Math.min(28, wallLen / 2);
          store.addWall({
            p1: { x: Math.round(current.p1.x - ux * half), y: Math.round(current.p1.y - uy * half) },
            p2: { x: Math.round(current.p1.x + ux * half), y: Math.round(current.p1.y + uy * half) },
            isDoor: true,
            isOpen: false,
            wallId: current.anchorWall.id,
          });
          added = true;
          label = 'door';
        }
      }
      if (added) {
        const afterState = canvasStore.getState();
        pushFogHistory(
          before,
          { fogShapes: afterState.fogShapes, walls: afterState.walls },
          label,
        );
      }
    }
  };

  const handleWheel = (event) => {
    event.evt.preventDefault();
    const stage = stageRef.current;
    if (!stage) return;
    const pointer = stage.getPointerPosition();
    if (!pointer) return;

    const delta =
      event.evt.deltaMode === 1 ? event.evt.deltaY * 16 : event.evt.deltaY;
    const factor = Math.exp(-delta * 0.0015);
    canvasStore.getState().zoomAt(pointer, factor);
  };

  const handleDoubleClick = () => {
    if (fogTool === 'polygon' && polygonDraft.length >= 6) {
      handleFinishPolygon();
    }
  };

  const gridSize = map?.gridSize ?? DEFAULT_GRID_SIZE;
  const interactiveTokens =
    selectTool !== 'lasso' && selectTool !== 'ruler' && selectTool !== 'aoe';
  const interactiveAoe = selectTool === 'select' && !fogTool && !panMode;

  return (
    <Stage
      ref={stageRef}
      width={width}
      height={height}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={endPan}
      onContextMenu={(event) => {
        if (selectTool === 'ruler' || rulerDraftRef.current) {
          event.evt.preventDefault();
        }
      }}
      onWheel={handleWheel}
      onDblClick={handleDoubleClick}
    >
      <Layer listening={false}>
        <MapLayer map={map} />
      </Layer>
      <Layer listening={interactiveTokens}>
        <TokenLayer
          map={map}
          gridSize={gridSize}
          role={role}
          panMode={panMode || Boolean(fogTool)}
          onCursor={setCursor}
          filter="maps"
        />
      </Layer>
      <Layer listening={false}>
        {gridVisible && <GridLayer map={map} gridSize={gridSize} />}
      </Layer>
      <AoeLayer
        gridSize={gridSize}
        draftShape={aoeDraft}
        interactive={interactiveAoe}
        onCursor={setCursor}
      />
      <Layer listening={interactiveTokens}>
        <TokenLayer
          map={map}
          gridSize={gridSize}
          role={role}
          panMode={panMode || Boolean(fogTool)}
          onCursor={setCursor}
          filter="tokens"
        />
      </Layer>
      <Layer>
        <FogLayer
          map={map}
          role={role}
          draftShape={draftShape}
          polygonDraft={polygonDraft}
          mouseMapPos={mouseMapPos}
          onFinishPolygon={handleFinishPolygon}
        />
      </Layer>
      <RulerLayer
        localPoints={rulerDraft?.points || null}
        gridSize={gridSize}
        mode={rulerMode}
      />
      {lassoDraft && lassoDraft.points.length >= 4 && (
        <Layer listening={false}>
          <Line
            points={lassoDraft.points}
            closed={lassoDraft.points.length >= 6}
            fill="rgba(173, 252, 249, 0.14)"
            stroke="#adfcf9"
            strokeWidth={1.6 / (viewportScale || 1)}
            dash={[6 / (viewportScale || 1), 4 / (viewportScale || 1)]}
            listening={false}
          />
        </Layer>
      )}
    </Stage>
  );
}
