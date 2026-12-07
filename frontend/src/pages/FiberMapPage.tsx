import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, TileLayer, Marker, Polyline, Popup, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { fiberMapApi, fiberOdpApi } from '../services/endpoints';
import { getErrorMessage } from '../services/api';
import type { FiberEdge, FiberMap, FiberOdp, FiberPoint, FiberPointKind } from '../types';
import { FiberRouteEditor, type FiberRouteEditorHandle } from '../components/FiberRouteEditor';
import { PageHeader, Spinner } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { FiberContextMenu, type ContextMenuAction, type ContextMenuState } from '../components/FiberContextMenu';
import { FiberOdpModal } from '../components/FiberOdpModal';
import { toast } from '../stores/toastStore';
import { confirm } from '../stores/confirmStore';
import clsx from 'clsx';

// ---------------------------------------------------------------------
// Marker styling per node kind
// ---------------------------------------------------------------------
const KIND_COLOR: Record<FiberPointKind, string> = {
  OLT: '#2563eb', // blue-600
  ODP: '#059669', // emerald-600
  CLIENT: '#f59e0b', // amber-500
};

const KIND_LABEL: Record<FiberPointKind, string> = {
  OLT: 'OLT / Router',
  ODP: 'ODP',
  CLIENT: 'Pelanggan',
};

/** Build a small pin-style divIcon so we don't depend on Leaflet's bundled PNG assets. */
function buildIcon(kind: FiberPointKind, status?: string) {
  const color = KIND_COLOR[kind];
  const ring =
    status === 'ISOLATED'
      ? '#dc2626'
      : status === 'INACTIVE'
        ? '#64748b'
        : status === 'ACTIVE'
          ? '#16a34a'
          : '#ffffff';
  const size = kind === 'CLIENT' ? 22 : 26;
  return L.divIcon({
    className: 'fiber-map-marker',
    html: `<span style="
      display:block;width:${size}px;height:${size}px;border-radius:50% 50% 50% 0;
      transform:rotate(-45deg);background:${color};border:3px solid ${ring};
      box-shadow:0 1px 4px rgba(0,0,0,.4);"></span>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size],
    popupAnchor: [0, -size],
  });
}

// ---------------------------------------------------------------------
// Imperative helpers bound to the Leaflet map instance
// ---------------------------------------------------------------------
function MapController({ data }: { data: FiberMap | null }) {
  const map = useMap();

  // Fit the viewport to the network bounds whenever the data changes.
  useEffect(() => {
    if (!data?.bounds) return;
    const { minLat, minLng, maxLat, maxLng } = data.bounds;
    if (minLat === maxLat && minLng === maxLng) {
      map.setView([minLat, minLng], 16);
      return;
    }
    map.fitBounds(
      [
        [minLat, minLng],
        [maxLat, maxLng],
      ],
      { padding: [40, 40] },
    );
  }, [data, map]);

  // Leaflet needs a size recalculation whenever the container's box changes
  // (window resize, sidebar toggle, layout switch, ...).
  useEffect(() => {
    const container = map.getContainer();
    const invalidate = () => map.invalidateSize();
    const timer = window.setTimeout(invalidate, 200);
    window.addEventListener('resize', invalidate);
    const observer = new ResizeObserver(invalidate);
    observer.observe(container);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', invalidate);
      observer.disconnect();
    };
  }, [map]);

  return null;
}

/** Programmatically fly to a point (used by the sidebar location list). */
function FlyToPoint({ target }: { target: FiberPoint | null }) {
  const map = useMap();
  useEffect(() => {
    if (target) map.flyTo([target.lat, target.lng], 18, { duration: 0.8 });
  }, [target, map]);
  return null;
}

/**
 * Listens for right-click (and long-press, for touch devices) anywhere on the
 * map and reports the click position in BOTH container pixels (to place the
 * menu overlay) and geographic coordinates (to act on).
 */
function ContextMenuTrigger({
  active,
  onOpen,
}: {
  active: boolean;
  onOpen: (state: ContextMenuState) => void;
}) {
  const map = useMap();
  const timer = useRef<number | null>(null);

  const openAt = useCallback(
    (lat: number, lng: number) => {
      const pt = map.latLngToContainerPoint([lat, lng]);
      onOpen({ x: pt.x, y: pt.y, lat, lng });
    },
    [map, onOpen],
  );

  useMapEvents({
    contextmenu(e) {
      if (!active) return;
      // Stop the browser's own context menu from appearing over the map.
      e.originalEvent.preventDefault();
      openAt(e.latlng.lat, e.latlng.lng);
    },
  });

  // Touch devices have no right-click: emulate it with a 550ms long-press.
  useEffect(() => {
    if (!active) return;
    const container = map.getContainer();

    const clear = () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      clear();
      timer.current = window.setTimeout(() => {
        const rect = container.getBoundingClientRect();
        const latlng = map.containerPointToLatLng(
          L.point(touch.clientX - rect.left, touch.clientY - rect.top),
        );
        openAt(latlng.lat, latlng.lng);
      }, 550);
    };

    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchend', clear);
    container.addEventListener('touchmove', clear);
    return () => {
      clear();
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchend', clear);
      container.removeEventListener('touchmove', clear);
    };
  }, [active, map, openAt]);

  return null;
}

/** Marker style for a manually placed ODP (square-ish cabinet pin). */
function buildOdpIcon(editing: boolean) {
  return L.divIcon({
    className: 'fiber-odp-marker',
    html: `<span style="
      display:flex;align-items:center;justify-content:center;width:24px;height:24px;
      border-radius:6px;transform:rotate(45deg);
      background:${editing ? '#f97316' : '#059669'};
      border:3px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,.45);
      font-size:10px;color:#fff;font-weight:800;">ODP</span>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -14],
  });
}

export function FiberMapPage() {
  const [data, setData] = useState<FiberMap | null>(null);
  const [loading, setLoading] = useState(true);
  const [visible, setVisible] = useState<Record<FiberPointKind, boolean>>({
    OLT: true,
    ODP: true,
    CLIENT: true,
  });
  const [flyTarget, setFlyTarget] = useState<FiberPoint | null>(null);
  const [query, setQuery] = useState('');
  const mapKey = useRef(0);

  // ---- Manually placed ODPs + right-click context menu ----
  const [odps, setOdps] = useState<FiberOdp[]>([]);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [odpModal, setOdpModal] = useState<{
    open: boolean;
    lat: number;
    lng: number;
    editing: FiberOdp | null;
  }>({ open: false, lat: 0, lng: 0, editing: null });
  const routeEditorRef = useRef<FiberRouteEditorHandle | null>(null);

  const loadOdps = useCallback(async () => {
    try {
      const res = await fiberOdpApi.list();
      setOdps(res.data.data);
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fiberMapApi.get();
      setData(res.data.data);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    void loadOdps();
  }, [load, loadOdps]);

  const pointById = useMemo(() => {
    const map = new Map<string, FiberPoint>();
    data?.points.forEach((p) => map.set(p.id, p));
    return map;
  }, [data]);

  const visiblePoints = useMemo(
    () => (data ? data.points.filter((p) => visible[p.kind]) : []),
    [data, visible],
  );

  const edges = useMemo(() => {
    if (!data) return [];
    return data.edges
      .map((edge) => {
        const from = pointById.get(edge.source);
        const to = pointById.get(edge.target);
        if (!from || !to) return null;
        return { ...edge, from, to };
      })
      .filter((e): e is FiberEdge & { from: FiberPoint; to: FiberPoint } => e !== null)
      .filter((e) => visible[e.from.kind] && visible[e.to.kind]);
  }, [data, pointById, visible]);

  const center = useMemo<[number, number]>(() => {
    if (data?.bounds) {
      return [
        (data.bounds.minLat + data.bounds.maxLat) / 2,
        (data.bounds.minLng + data.bounds.maxLng) / 2,
      ];
    }
    return [-6.914744, 107.60981];
  }, [data]);

  const toggle = (kind: FiberPointKind) => {
    setVisible((v) => {
      const next = { ...v, [kind]: !v[kind] };
      // If all are turned off, avoid an empty map by keeping the last one on.
      return next;
    });
  };

  const flyTo = (point: FiberPoint) => setFlyTarget({ ...point });
  const fitAll = () => {
    mapKey.current += 1;
    setFlyTarget(null);
    void load();
    void loadOdps();
  };

  // ---- ODP actions -----------------------------------------------------
  const openCreateOdp = (lat: number, lng: number) =>
    setOdpModal({ open: true, lat, lng, editing: null });

  const openEditOdp = (odp: FiberOdp) =>
    setOdpModal({ open: true, lat: odp.lat, lng: odp.lng, editing: odp });

  const removeOdp = async (odp: FiberOdp) => {
    const ok = await confirm({
      title: 'Hapus ODP?',
      description: `ODP "${odp.name}" akan dihapus dari peta. ODP yang masih memiliki pelanggan tertaut tidak dapat dihapus.`,
      confirmLabel: 'Ya, Hapus',
    });
    if (!ok) return;
    try {
      await fiberOdpApi.remove(odp.id);
      toast.success('ODP dihapus');
      await load();
      await loadOdps();
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  /** Start drawing a new FO route that begins at the right-clicked point. */
  const startRouteFrom = (lat: number, lng: number) => {
    routeEditorRef.current?.startDrawFrom([lat, lng]);
    toast.info('Mode tarik kabel aktif — klik peta untuk melanjutkan jalur ke rumah pelanggan');
  };

  // Actions shown by the right-click / long-press menu on the map.
  const menuActions: ContextMenuAction[] = menu
    ? [
        {
          key: 'odp',
          label: 'Tambah ODP di sini',
          hint: 'Letakkan titik distribusi baru',
          icon: '🟢',
          onClick: () => openCreateOdp(menu.lat, menu.lng),
        },
        {
          key: 'route',
          label: 'Mulai kabel FO dari sini',
          hint: 'Tarik jalur ke rumah client',
          icon: '🧵',
          onClick: () => startRouteFrom(menu.lat, menu.lng),
        },
        {
          key: 'point',
          label: 'Tambah titik ke jalur aktif',
          hint: 'Hanya saat sedang menggambar',
          icon: '➕',
          onClick: () => routeEditorRef.current?.addPointFromMap([menu.lat, menu.lng]),
        },
        {
          key: 'copy',
          label: 'Salin koordinat',
          icon: '📋',
          onClick: () => {
            const text = `${menu.lat.toFixed(6)}, ${menu.lng.toFixed(6)}`;
            void navigator.clipboard?.writeText(text);
            toast.success(`Koordinat disalin: ${text}`);
          },
        },
      ]
    : [];

  // Only the kinds currently visible on the map are listed below it, and the
  // search box narrows the list by label / detail / coordinates.
  const listedPoints = useMemo(() => {
    const points = data?.points.filter((p) => visible[p.kind]) ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return points;
    return points.filter((p) =>
      [p.label, p.detail, KIND_LABEL[p.kind], p.lat.toFixed(5), p.lng.toFixed(5)]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(q)),
    );
  }, [data, visible, query]);

  return (
    <div>
      <PageHeader
        title="Peta Jaringan (Maps)"
        subtitle="Lokasi ODP & pelanggan beserta jalur kabel fiber optic (FO) pada peta geografis"
        actions={
          <>
            <Button variant="secondary" onClick={fitAll} loading={loading}>
              Muat Ulang
            </Button>
          </>
        }
      />

      {loading && !data ? (
        <div className="card">
          <Spinner label="Memuat peta jaringan..." />
        </div>
      ) : !data || data.points.length === 0 ? (
        <div className="card">
          <p className="py-10 text-center text-sm text-slate-500">
            Belum ada data jaringan untuk ditampilkan pada peta.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {/* ---------------- Map + controls ---------------- */}
          <div className="card overflow-hidden p-0">
            <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="text-slate-500">Tampilkan:</span>
                {(Object.keys(KIND_LABEL) as FiberPointKind[]).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => toggle(kind)}
                    className={clsx(
                      'inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-medium transition-colors',
                      visible[kind]
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-400 line-through',
                    )}
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: KIND_COLOR[kind] }}
                    />
                    {KIND_LABEL[kind]}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-3 text-xs text-slate-500">
                <span>
                  <strong className="text-slate-800">{data.summary.odp}</strong> ODP
                </span>
                <span>
                  <strong className="text-slate-800">{data.summary.client}</strong> Pelanggan
                </span>
                <span>
                  <strong className="text-slate-800">{data.summary.olt}</strong> OLT
                </span>
              </div>
            </div>

            <div className="relative">
              <MapContainer
                key={mapKey.current}
                center={center}
                zoom={14}
                scrollWheelZoom
                style={{
                  height: 'clamp(420px, calc(100vh - 15rem), 900px)',
                  width: '100%',
                }}
              >
                <TileLayer
                  attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                  url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
                <MapController data={data} />
                <FlyToPoint target={flyTarget} />
                <ContextMenuTrigger
                  active={!odpModal.open}
                  onOpen={setMenu}
                />

                {/* FO cable routes — drawn waypoints when available, else straight line */}
                {edges.map((edge) => (
                  <Polyline
                    key={edge.id}
                    positions={
                      edge.waypoints && edge.waypoints.length >= 2
                        ? edge.waypoints
                        : [
                            [edge.from.lat, edge.from.lng],
                            [edge.to.lat, edge.to.lng],
                          ]
                    }
                    pathOptions={{
                      color:
                        edge.color ?? (edge.to.kind === 'CLIENT' ? '#f59e0b' : '#059669'),
                      weight: edge.waypoints ? 3 : 2.5,
                      opacity: 0.8,
                    }}
                  />
                ))}

                {/* Nodes */}
                {visiblePoints.map((point) => (
                  <Marker
                    key={point.id}
                    position={[point.lat, point.lng]}
                    icon={buildIcon(point.kind, point.status)}
                  >
                    <Popup>
                      <div className="min-w-[160px]">
                        <p className="text-sm font-semibold text-slate-900">{point.label}</p>
                        <p className="mb-1 text-xs text-slate-500">{KIND_LABEL[point.kind]}</p>
                        {point.detail && (
                          <p className="text-xs text-slate-600">{point.detail}</p>
                        )}
                        <p className="mt-1 text-[11px] text-slate-400">
                          {point.lat.toFixed(5)}, {point.lng.toFixed(5)}
                        </p>
                      </div>
                    </Popup>
                  </Marker>
                ))}

                {/* Manually placed ODPs (stored in the FiberOdp table) */}
                {odps.map((odp) => (
                  <Marker
                    key={odp.id}
                    position={[odp.lat, odp.lng]}
                    icon={buildOdpIcon(
                      odpModal.editing !== null && odpModal.editing.id === odp.id,
                    )}
                    draggable
                    eventHandlers={{
                      dragend: async (e) => {
                        const { lat, lng } = (e.target as L.Marker).getLatLng();
                        try {
                          await fiberOdpApi.update(odp.id, { lat, lng });
                          toast.success(`Posisi ${odp.name} dipindahkan`);
                          await load();
                          await loadOdps();
                        } catch (err) {
                          toast.error(getErrorMessage(err));
                          await loadOdps();
                        }
                      },
                    }}
                  >
                    <Popup>
                      <div className="min-w-[180px]">
                        <p className="text-sm font-semibold text-slate-900">{odp.name}</p>
                        <p className="mb-1 text-xs text-slate-500">
                          ODP • {odp._count?.customers ?? 0} pelanggan
                          {odp.capacity ? ` • kapasitas ${odp.capacity} port` : ''}
                        </p>
                        {odp.notes && <p className="text-xs text-slate-600">{odp.notes}</p>}
                        <p className="mt-1 font-mono text-[11px] text-slate-400">
                          {odp.lat.toFixed(5)}, {odp.lng.toFixed(5)}
                        </p>
                        <div className="mt-2 flex gap-1.5">
                          <button
                            type="button"
                            className="rounded bg-slate-900 px-2 py-1 text-[11px] font-medium text-white"
                            onClick={() => openEditOdp(odp)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="rounded bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white"
                            onClick={() => {
                              routeEditorRef.current?.startDrawFrom([odp.lat, odp.lng]);
                              toast.info('Mode tarik kabel aktif — klik peta menuju rumah pelanggan');
                            }}
                          >
                            Tarik Kabel
                          </button>
                          <button
                            type="button"
                            className="rounded bg-red-600 px-2 py-1 text-[11px] font-medium text-white"
                            onClick={() => void removeOdp(odp)}
                          >
                            Hapus
                          </button>
                        </div>
                      </div>
                    </Popup>
                  </Marker>
                ))}

                {/* Manual FO route editor (draw + OSRM auto-route + edit) */}
                <FiberRouteEditor ref={routeEditorRef} data={data} onChanged={load} />
              </MapContainer>

              <FiberContextMenu state={menu} actions={menuActions} onClose={() => setMenu(null)} />
            </div>
          </div>

          <FiberOdpModal
            open={odpModal.open}
            lat={odpModal.lat}
            lng={odpModal.lng}
            editing={odpModal.editing}
            onClose={() => setOdpModal((s) => ({ ...s, open: false }))}
            onSaved={() => {
              void load();
              void loadOdps();
            }}
          />

          {/* ---------------- Location list (below the map) ---------------- */}
          <div className="card p-0">
            <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Daftar Lokasi</h2>
                <p className="text-xs text-slate-500">
                  Klik lokasi untuk menyorot pada peta • {listedPoints.length} dari{' '}
                  {data.points.length} lokasi
                </p>
              </div>
              <div className="relative w-full sm:w-72">
                <svg
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z"
                  />
                </svg>
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Cari lokasi / pelanggan..."
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-700 outline-none transition-colors placeholder:text-slate-400 focus:border-brand-400 focus:bg-white focus:ring-2 focus:ring-brand-100"
                />
              </div>
            </div>

            {listedPoints.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-slate-500">
                Tidak ada lokasi yang cocok dengan pencarian.
              </p>
            ) : (
              <ul className="grid max-h-[60vh] grid-cols-1 gap-2 overflow-y-auto p-3 sm:grid-cols-2 xl:grid-cols-3">
                {listedPoints.map((point) => (
                  <li key={point.id}>
                    <button
                      type="button"
                      onClick={() => flyTo(point)}
                      className="flex w-full items-center gap-3 rounded-lg border border-slate-100 px-3 py-2.5 text-left transition-colors hover:border-brand-200 hover:bg-brand-50/60"
                    >
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: KIND_COLOR[point.kind] }}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-800">
                          {point.label}
                        </span>
                        <span className="block truncate text-xs text-slate-500">
                          {point.detail ?? KIND_LABEL[point.kind]}
                        </span>
                        <span className="block truncate text-[11px] text-slate-400">
                          {KIND_LABEL[point.kind]} • {point.lat.toFixed(5)}, {point.lng.toFixed(5)}
                        </span>
                      </span>
                      {point.kind === 'CLIENT' && <Badge status={point.status} />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}


