import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Marker, Polyline, Popup, Tooltip, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import { Button } from './Button';
import { getErrorMessage } from '../services/api';
import { fiberRouteApi } from '../services/endpoints';
import { fetchRoadRoute, polylineLength, formatLength } from '../services/osrm';
import { toast } from '../stores/toastStore';
import { confirm } from '../stores/confirmStore';
import type { FiberMap, FiberPoint, FiberRoute, FiberRouteInput, FiberWaypoint } from '../types';

type EditorMode = 'idle' | 'draw' | 'autoroute' | 'edit';

export interface FiberRouteEditorProps {
  /** Live fiber-map data (points are used as snap targets). */
  data: FiberMap;
  /** Called after a route is created / updated / deleted so the page can reload. */
  onChanged: () => void;
}

/** Imperative API exposed to the parent page (right-click cable pulling). */
export interface FiberRouteEditorHandle {
  /** Enter draw mode with the first vertex already anchored at this coordinate. */
  startDrawFrom: (start: FiberWaypoint) => void;
  /** Append a vertex to the current draft (used by the map context menu). */
  addPointFromMap: (wp: FiberWaypoint) => void;
  /** True while a draft is being drawn / edited. */
  isDrawing: () => boolean;
}

// Distinct palette so multiple routes stay readable on the map.
const ROUTE_COLORS = ['#7c3aed', '#db2777', '#0891b2', '#ea580c', '#4d7c0f', '#9333ea'];

// How close (in screen pixels) a click must be to a marker to snap onto it.
const SNAP_PIXELS = 18;

/** Human-readable node kind used in the snap toast. */
const KIND_LABEL: Record<FiberPoint['kind'], string> = {
  OLT: 'OLT',
  ODP: 'ODP',
  CLIENT: 'Pelanggan',
};

/** Captures the Leaflet map instance so the editor can use pixel maths. */
function MapRefCapture({ onReady }: { onReady: (map: L.Map) => void }) {
  const map = useMap();
  useEffect(() => {
    onReady(map);
  }, [map, onReady]);
  return null;
}

// A small square vertex handle used while editing a route.
function vertexIcon(color: string, index: number) {
  return L.divIcon({
    className: 'fiber-vertex',
    html: `<span style="
      display:flex;align-items:center;justify-content:center;width:16px;height:16px;
      border-radius:50%;background:#fff;border:2px solid ${color};color:${color};
      font-size:9px;font-weight:700;">${index + 1}</span>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8],
  });
}

// A tiny "+" handle placed on the middle of each draft segment; clicking it
// inserts a new vertex there so an already-drawn path can be refined without
// starting over (point-by-point editing).
function midpointIcon(color: string) {
  return L.divIcon({
    className: 'fiber-midpoint',
    html: `<span style="
      display:flex;align-items:center;justify-content:center;width:14px;height:14px;
      border-radius:50%;background:#fff;border:1px dashed ${color};color:${color};
      font-size:11px;line-height:1;font-weight:700;">+</span>`,
    iconSize: [14, 14],
    iconAnchor: [7, 7],
  });
}

/**
 * Captures map clicks + mouse moves while the editor is in an active mode.
 *
 * IMPORTANT: a click that physically started inside the floating editor panel
 * must never add a vertex. The panel sits *inside* the map container, so a
 * mousedown on a transparent part of it would otherwise fall through to
 * Leaflet and be reported as a map click. We therefore track whether the
 * gesture began inside a UI overlay (anything carrying `data-map-ui`) and
 * ignore the resulting click.
 */
function MapInteraction({
  active,
  onPick,
  onHover,
}: {
  active: boolean;
  onPick: (lat: number, lng: number) => void;
  onHover: (wp: FiberWaypoint) => void;
}) {
  const map = useMap();
  const startedOnOverlay = useRef(false);

  useEffect(() => {
    const container = map.getContainer();
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      startedOnOverlay.current = !!target?.closest('[data-map-ui]');
    };
    // Capture phase so we see the event before Leaflet's own handling.
    container.addEventListener('mousedown', onPointerDown, true);
    return () => container.removeEventListener('mousedown', onPointerDown, true);
  }, [map]);

  useMapEvents({
    click(e) {
      if (!active) return;
      // The gesture began on the editor panel / context menu -> not a map pick.
      if (startedOnOverlay.current) {
        startedOnOverlay.current = false;
        return;
      }
      onPick(e.latlng.lat, e.latlng.lng);
    },
    mousemove(e) {
      if (!active) return;
      onHover([e.latlng.lat, e.latlng.lng]);
    },
  });
  return null;
}

/** Keeps the cursor a crosshair and disables the default grab while drawing. */
function CursorControl({ active }: { active: boolean }) {
  const map = useMap();
  useEffect(() => {
    const container = map.getContainer();
    container.style.cursor = active ? 'crosshair' : '';
    return () => {
      container.style.cursor = '';
    };
  }, [active, map]);
  return null;
}

/** Fit the map to the route currently being edited. */
function FocusOnRoute({ route }: { route: FiberRoute | null }) {
  const map = useMap();
  useEffect(() => {
    if (route && route.waypoints.length > 0) {
      const lats = route.waypoints.map((w) => w[0]);
      const lngs = route.waypoints.map((w) => w[1]);
      map.fitBounds(
        [
          [Math.min(...lats), Math.min(...lngs)],
          [Math.max(...lats), Math.max(...lngs)],
        ],
        { padding: [60, 60], maxZoom: 18 },
      );
    }
  }, [route, map]);
  return null;
}

export const FiberRouteEditor = forwardRef<FiberRouteEditorHandle, FiberRouteEditorProps>(
  function FiberRouteEditor({ data, onChanged }, ref) {
    const [routes, setRoutes] = useState<FiberRoute[]>([]);
  const [mode, setMode] = useState<EditorMode>('idle');
  const [draft, setDraft] = useState<FiberWaypoint[]>([]);
  /** Undone vertices, kept so the user can redo them. */
  const [redoStack, setRedoStack] = useState<FiberWaypoint[]>([]);
  const [hover, setHover] = useState<FiberWaypoint | null>(null);
  const [saving, setSaving] = useState(false);
  const [routing, setRouting] = useState(false);
  const [showRoutes, setShowRoutes] = useState(true);
  const [editTarget, setEditTarget] = useState<FiberRoute | null>(null);

  const [name, setName] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [cableType, setCableType] = useState('G.652D');
  const [coreCount, setCoreCount] = useState('');
  const [color, setColor] = useState(ROUTE_COLORS[0]);

  const loadRoutes = useCallback(async () => {
    try {
      const res = await fiberRouteApi.list();
      setRoutes(res.data.data);
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    void loadRoutes();
  }, [loadRoutes]);

  const points = data.points;
  const active = mode === 'draw' || mode === 'autoroute';

  const resetDraft = () => {
    setDraft([]);
    setHover(null);
    setName('');
    setSourceId('');
    setTargetId('');
    setCoreCount('');
  };

  const startDraw = (m: 'draw' | 'autoroute') => {
    setEditTarget(null);
    resetDraft();
    setMode(m);
  };

  const cancel = () => {
    setMode('idle');
    setEditTarget(null);
    resetDraft();
  };

  const pick = (lat: number, lng: number) => {
    const { wp, point } = snapToNode(lat, lng);
    if (point) toast.info(`Menempel ke ${KIND_LABEL[point.kind]}: ${point.label}`);
    setDraft((d) => [...d, wp]);
  };

  /** Remove the last vertex and remember it for redo. */
  const undo = () =>
    setDraft((d) => {
      if (d.length === 0) return d;
      setRedoStack((s) => [...s, d[d.length - 1]]);
      return d.slice(0, -1);
    });

  /** Restore the most recently undone vertex. */
  const redo = () =>
    setRedoStack((stack) => {
      if (stack.length === 0) {
        toast.info('Tidak ada titik untuk diulang');
        return stack;
      }
      const next = stack[stack.length - 1];
      setDraft((d) => [...d, next]);
      return stack.slice(0, -1);
    });

  /**
   * Snap a coordinate to a nearby network node so a cable can be terminated
   * exactly on an ODP / OLT / client marker instead of a few metres off.
   * `SNAP_PIXELS` is measured in screen pixels, so the tolerance naturally
   * shrinks in real-world metres as the user zooms in.
   */
  const snapToNode = useCallback(
    (lat: number, lng: number): { wp: FiberWaypoint; point: FiberPoint | null } => {
      const map = mapRef.current;
      if (!map) return { wp: [lat, lng], point: null };

      const clickPt = map.latLngToContainerPoint([lat, lng]);
      let best: FiberPoint | null = null;
      let bestDist = SNAP_PIXELS;

      for (const point of points) {
        const pt = map.latLngToContainerPoint([point.lat, point.lng]);
        const dist = clickPt.distanceTo(pt);
        if (dist < bestDist) {
          bestDist = dist;
          best = point;
        }
      }

      if (best) return { wp: [best.lat, best.lng], point: best };
      return { wp: [lat, lng], point: null };
    },
    [points],
  );

  /** Insert a vertex in the middle of segment `index` (index -> index+1). */
  const insertVertexOnSegment = useCallback((index: number, wp: FiberWaypoint) => {
    setDraft((d) => {
      if (index < 0 || index >= d.length - 1) return d;
      const next = [...d];
      next.splice(index + 1, 0, wp);
      return next;
    });
  }, []);

  // Keep a map instance handy for snapping + segment midpoints.
  const mapRef = useRef<L.Map | null>(null);
  const [midpoints, setMidpoints] = useState<FiberWaypoint[]>([]);

  // ---- Imperative API used by the map's right-click context menu -------
  // Let the page start a cable pull from an exact coordinate (e.g. an ODP or
  // a right-clicked spot on the map) without opening the toolbar first.
  useImperativeHandle(
    ref,
    () => ({
      startDrawFrom: (start: FiberWaypoint) => {
        setEditTarget(null);
        setName('');
        setSourceId('');
        setTargetId('');
        setCoreCount('');
        setHover(null);
        setMode('draw');
        setDraft([start]);
        toast.info('Titik awal ditambahkan — klik peta untuk melanjutkan jalur');
      },
      addPointFromMap: (wp: FiberWaypoint) => {
        setDraft((d) => {
          if (d.length === 0) {
            // Nothing in progress yet: treat the click as the route start.
            setMode('draw');
            return [wp];
          }
          return [...d, wp];
        });
      },
      isDrawing: () => mode === 'draw' || mode === 'autoroute' || mode === 'edit',
    }),
    [mode],
  );

  const autoRoute = async () => {
    if (draft.length < 2) {
      toast.error('Tandai minimal 2 titik (awal & akhir) dahulu');
      return;
    }
    setRouting(true);
    try {
      const road = await fetchRoadRoute([draft[0], draft[draft.length - 1]]);
      setDraft(road);
      toast.success('Rute jalan berhasil dibuat, dapat diedit lagi');
    } catch (err) {
      toast.error(`Gagal mengambil rute jalan: ${getErrorMessage(err)}`);
    } finally {
      setRouting(false);
    }
  };

  const beginEdit = (route: FiberRoute) => {
    setMode('edit');
    setEditTarget(route);
    setDraft(route.waypoints);
    setName(route.name);
    setSourceId(route.sourceId);
    setTargetId(route.targetId ?? '');
    setCableType(route.cableType);
    setCoreCount(route.coreCount ? String(route.coreCount) : '');
    setColor(route.color ?? ROUTE_COLORS[0]);
  };

  const moveVertex = (index: number, lat: number, lng: number) =>
    setDraft((d) => d.map((p, i) => (i === index ? ([lat, lng] as FiberWaypoint) : p)));

  const removeVertex = (index: number) =>
    setDraft((d) => (d.length <= 2 ? d : d.filter((_, i) => i !== index)));

  const save = async () => {
    if (draft.length < 2) {
      toast.error('Minimal 2 titik untuk menyimpan jalur');
      return;
    }
    const srcPoint = points.find((p) => p.id === sourceId);
    const tgtPoint = points.find((p) => p.id === targetId);
    const payload: FiberRouteInput = {
      name: name.trim() || `FO-${new Date().toISOString().slice(0, 16)}`,
      sourceType: srcPoint ? (srcPoint.kind as FiberRouteInput['sourceType']) : 'OLT',
      sourceId: sourceId || `${draft[0][0]},${draft[0][1]}`,
      targetType: tgtPoint ? (tgtPoint.kind as FiberRouteInput['targetType']) : 'CUSTOM',
      targetId: targetId || null,
      cableType,
      coreCount: coreCount ? Number(coreCount) : null,
      lengthMeter: polylineLength(draft),
      waypoints: draft,
      color,
      notes: null,
    };

    setSaving(true);
    try {
      if (editTarget) {
        await fiberRouteApi.update(editTarget.id, payload);
        toast.success('Jalur FO diperbarui');
      } else {
        await fiberRouteApi.create(payload);
        toast.success('Jalur FO disimpan');
      }
      cancel();
      await loadRoutes();
      onChanged();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const removeRoute = async (route: FiberRoute) => {
    const ok = await confirm({
      title: 'Hapus jalur FO?',
      description: `Jalur "${route.name}" akan dihapus dari peta fiber optik.`,
      confirmLabel: 'Ya, Hapus',
    });
    if (!ok) return;
    try {
      await fiberRouteApi.remove(route.id);
      toast.success('Jalur FO dihapus');
      if (editTarget?.id === route.id) cancel();
      await loadRoutes();
      onChanged();
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  const pointById = useMemo(() => {
    const m = new Map<string, FiberPoint>();
    points.forEach((p) => m.set(p.id, p));
    return m;
  }, [points]);

  const draftPreview = useMemo<FiberWaypoint[]>(() => {
    if (!active || !hover || draft.length === 0) return draft;
    return [...draft, hover];
  }, [active, hover, draft]);

  const draftColor = mode === 'autoroute' ? '#0891b2' : color;
  const draftLength = draft.length >= 2 ? polylineLength(draft) : 0;
  const editing = mode === 'draw' || mode === 'autoroute' || mode === 'edit';
  const pointLabel = (id: string | null) => (id ? pointById.get(id)?.label ?? id : '');

  // Midpoints of every draft segment, rendered as small "+" handles so the
  // user can click to insert a vertex exactly on that segment (point-by-point
  // editing of an already drawn line).
  useEffect(() => {
    const map = mapRef.current;
    if (!editing || !map) {
      setMidpoints([]);
      return;
    }
    setMidpoints(
      draft.slice(0, -1).map((wp, i) => {
        const next = draft[i + 1];
        // Use the screen midpoint so the handle stays visually centred even
        // with latitude distortion.
        const a = map.latLngToContainerPoint(wp);
        const b = map.latLngToContainerPoint(next);
        const mid = map.containerPointToLatLng(a.add(b).divideBy(2));
        return [mid.lat, mid.lng] as FiberWaypoint;
      }),
    );
  }, [draft, editing]);

  const pointOptions = useMemo(
    () =>
      [...points].sort((a, b) => a.kind.localeCompare(b.kind) || a.label.localeCompare(b.label)),
    [points],
  );

  return (
    <>
      {/* Leaflet layers / interaction (must live inside <MapContainer>) */}
      <MapRefCapture onReady={(m) => (mapRef.current = m)} />
      <MapInteraction active={editing} onPick={pick} onHover={setHover} />
      <CursorControl active={editing} />
      {editTarget && <FocusOnRoute route={editTarget} />}

      {/* Saved routes as polylines with a clickable popup */}
      {showRoutes &&
        routes.map((route) => {
          const isEditing = editTarget?.id === route.id;
          if (isEditing && (mode === 'edit')) return null; // being edited -> draft handles it
          return (
            <Polyline
              key={route.id}
              positions={route.waypoints}
              pathOptions={{
                color: route.color ?? '#7c3aed',
                weight: 3.5,
                opacity: 0.9,
                dashArray: '1 0',
              }}
              eventHandlers={{
                click: () => beginEdit(route),
              }}
            >
              <Tooltip sticky>
                <span className="text-xs">
                  {route.name} • {formatLength(route.lengthMeter)}
                </span>
              </Tooltip>
            </Polyline>
          );
        })}

      {/* Segment midpoints: click to insert a vertex on that segment */}
      {editing &&
        midpoints.map((mp, i) => (
          <Marker
            key={`mid-${i}-${mp[0]}-${mp[1]}`}
            position={mp}
            icon={midpointIcon(draftColor)}
            eventHandlers={{
              click: (e) => {
                // Stop the map click handler from appending a vertex at the end.
                L.DomEvent.stopPropagation(e.originalEvent);
                insertVertexOnSegment(i, mp);
                toast.success(`Titik disisipkan pada segmen #${i + 1}`);
              },
            }}
          />
        ))}

      {/* Live draft polyline + vertices */}
      {editing && draftPreview.length >= 2 && (
        <Polyline
          positions={draftPreview}
          pathOptions={{ color: draftColor, weight: 4, opacity: 0.95 }}
        />
      )}
      {editing &&
        draft.map((wp, i) => (
          <Marker
            key={`v-${i}`}
            position={wp}
            draggable
            icon={vertexIcon(draftColor, i)}
            eventHandlers={{
              dragend: (e) => {
                const ll = (e.target as L.Marker).getLatLng();
                moveVertex(i, ll.lat, ll.lng);
              },
              contextmenu: () => removeVertex(i),
            }}
          >
            <Popup>
              <div className="min-w-[140px] text-xs">
                <p className="font-semibold">Titik #{i + 1}</p>
                <p className="text-slate-500">
                  {wp[0].toFixed(5)}, {wp[1].toFixed(5)}
                </p>
                <button
                  type="button"
                  className="mt-1 text-red-600"
                  onClick={() => removeVertex(i)}
                  disabled={draft.length <= 2}
                >
                  Hapus titik
                </button>
              </div>
            </Popup>
          </Marker>
        ))}

      {/* Floating control panel (rendered as an overlay inside the map).
          `data-map-ui` marks it as a UI surface so map click handlers ignore
          gestures that start here; the wrapper is fully opaque so clicks can
          never fall through to the map underneath. */}
      <div
        data-map-ui
        className="absolute left-2 top-2 z-[1000] max-h-[calc(100%-1rem)] w-[19rem] max-w-[calc(100%-1rem)]"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <div className="flex max-h-[calc(100vh-18rem)] flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
          <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
            <span className="text-sm font-semibold text-slate-800">Editor Jalur FO</span>
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-500">
              <input
                type="checkbox"
                checked={showRoutes}
                onChange={(e) => setShowRoutes(e.target.checked)}
              />
              Tampilkan jalur
            </label>
          </div>

          <div className="space-y-2 overflow-y-auto p-3">
            {!editing && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="primary" type="button" onClick={() => startDraw('draw')}>
                  Gambar Manual
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  type="button"
                  onClick={() => startDraw('autoroute')}
                >
                  Auto Rute Jalan
                </Button>
              </div>
            )}

            {editing && (
              <>
                <p className="rounded bg-slate-50 px-2 py-1.5 text-[11px] text-slate-600">
                  {mode === 'autoroute'
                    ? 'Klik titik Awal & Akhir, lalu tekan "Ikuti Jalan".'
                    : mode === 'edit'
                      ? 'Geser titik untuk memindah, klik-kanan untuk menghapus titik.'
                      : 'Klik pada peta mengikuti lekukan jalan untuk menambah titik.'}
                </p>

                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  <span className="font-medium text-slate-700">{draft.length} titik</span>
                  {draftLength > 0 && (
                    <span className="text-slate-500">• {formatLength(draftLength)}</span>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {mode === 'autoroute' && (
                    <Button
                      size="sm"
                      variant="success"
                      type="button"
                      loading={routing}
                      onClick={() => void autoRoute()}
                    >
                      Ikuti Jalan
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    type="button"
                    onClick={undo}
                    disabled={draft.length === 0}
                  >
                    Undo
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    type="button"
                    onClick={redo}
                    disabled={redoStack.length === 0}
                  >
                    Redo
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    type="button"
                    onClick={() => {
                      setDraft([]);
                      setRedoStack([]);
                    }}
                    disabled={draft.length === 0}
                  >
                    Kosongkan
                  </Button>
                </div>

                <p className="rounded bg-emerald-50 px-2 py-1.5 text-[11px] text-emerald-700">
                  Tip: klik ikon <strong>+</strong> di tengah garis untuk menyisipkan titik, dan
                  koordinat akan otomatis menempel (snap) ke ODP/OLT/pelanggan terdekat.
                </p>
              </>
            )}

            {/* Naming / attach form */}
            {editing && (
              <div className="space-y-2 border-t border-slate-100 pt-2">
                <div>
                  <label className="mb-0.5 block text-[11px] font-medium text-slate-600">
                    Nama jalur
                  </label>
                  <input
                    className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="FO-North-01"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-0.5 block text-[11px] font-medium text-slate-600">
                      Dari (asal)
                    </label>
                    <select
                      className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
                      value={sourceId}
                      onChange={(e) => setSourceId(e.target.value)}
                    >
                      <option value="">— bebas —</option>
                      {pointOptions.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[11px] font-medium text-slate-600">
                      Ke (tujuan)
                    </label>
                    <select
                      className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
                      value={targetId}
                      onChange={(e) => setTargetId(e.target.value)}
                    >
                      <option value="">— bebas —</option>
                      {pointOptions.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="mb-0.5 block text-[11px] font-medium text-slate-600">
                      Kabel
                    </label>
                    <input
                      className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
                      value={cableType}
                      onChange={(e) => setCableType(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[11px] font-medium text-slate-600">
                      Core
                    </label>
                    <input
                      type="number"
                      min={1}
                      className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
                      value={coreCount}
                      onChange={(e) => setCoreCount(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[11px] font-medium text-slate-600">
                      Warna
                    </label>
                    <input
                      type="color"
                      className="h-[26px] w-full rounded border border-slate-300"
                      value={color}
                      onChange={(e) => setColor(e.target.value)}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button
                    size="sm"
                    variant="primary"
                    type="button"
                    loading={saving}
                    onClick={() => void save()}
                  >
                    {editTarget ? 'Perbarui' : 'Simpan'}
                  </Button>
                  {editTarget && (
                    <Button
                      size="sm"
                      variant="danger"
                      type="button"
                      onClick={() => void removeRoute(editTarget)}
                    >
                      Hapus
                    </Button>
                  )}
                  <Button size="sm" variant="secondary" type="button" onClick={cancel}>
                    Batal
                  </Button>
                </div>
              </div>
            )}

            {/* Saved routes list */}
            {!editing && (
              <div className="space-y-1 border-t border-slate-100 pt-2">
                <p className="text-[11px] font-medium text-slate-600">
                  Jalur tersimpan ({routes.length})
                </p>
                {routes.length === 0 ? (
                  <p className="text-[11px] text-slate-400">Belum ada jalur FO yang digambar.</p>
                ) : (
                  <ul className="space-y-1">
                    {routes.map((route) => (
                      <li
                        key={route.id}
                        className="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-slate-50"
                      >
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: route.color ?? '#7c3aed' }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[11px] font-medium text-slate-700">
                            {route.name}
                          </span>
                          <span className="block truncate text-[10px] text-slate-400">
                            {pointLabel(route.sourceId)} → {pointLabel(route.targetId)} •{' '}
                            {formatLength(route.lengthMeter)}
                          </span>
                        </span>
                        <button
                          type="button"
                          className="text-[11px] text-blue-600 hover:underline"
                          onClick={() => beginEdit(route)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="text-[11px] text-red-600 hover:underline"
                          onClick={() => void removeRoute(route)}
                        >
                          Hapus
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
  },
);

