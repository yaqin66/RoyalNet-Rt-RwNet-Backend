import { useEffect, useMemo, useRef, useState } from 'react';
import { dashboardApi } from '../services/endpoints';
import { getErrorMessage } from '../services/api';
import type { NetworkEdge, NetworkMap as NetworkMapData, NetworkNode, NetworkNodeKind } from '../types';
import { toast } from '../stores/toastStore';

// ---- Layout constants -----------------------------------------------------
const COLUMN_X: Record<NetworkNodeKind, number> = {
  SERVER: 90,
  OLT: 340,
  ODP: 640,
  CLIENT: 960,
};
const CANVAS_HEIGHT = 560;
const TOP_PAD = 60;
const BOTTOM_PAD = 60;

// ---- Visual styling per node kind ----------------------------------------
const KIND_STYLE: Record<NetworkNodeKind, { fill: string; stroke: string; icon: string }> = {
  SERVER: { fill: '#1e293b', stroke: '#0f172a', icon: '🖥️' },
  OLT: { fill: '#2563eb', stroke: '#1d4ed8', icon: '📡' },
  ODP: { fill: '#0891b2', stroke: '#0e7490', icon: '🔀' },
  CLIENT: { fill: '#10b981', stroke: '#059669', icon: '🏠' },
};

const KIND_LABEL: Record<NetworkNodeKind, string> = {
  SERVER: 'Server',
  OLT: 'OLT / Router',
  ODP: 'ODP',
  CLIENT: 'Client',
};

const STATUS_COLOR: Record<string, string> = {
  ACTIVE: '#10b981',
  ISOLATED: '#f59e0b',
  INACTIVE: '#94a3b8',
};

interface PositionedNode extends NetworkNode {
  x: number;
  y: number;
}

/** Group nodes by kind and lay them out vertically in columns (tiers). */
function layoutNodes(nodes: NetworkNode[]): PositionedNode[] {
  const kinds: NetworkNodeKind[] = ['SERVER', 'OLT', 'ODP', 'CLIENT'];
  const positioned: PositionedNode[] = [];

  for (const kind of kinds) {
    const group = nodes.filter((n) => n.kind === kind);
    const usable = CANVAS_HEIGHT - TOP_PAD - BOTTOM_PAD;
    const step = group.length > 1 ? usable / (group.length - 1) : 0;
    group.forEach((node, index) => {
      positioned.push({
        ...node,
        x: COLUMN_X[kind],
        y: group.length === 1 ? CANVAS_HEIGHT / 2 : TOP_PAD + step * index,
      });
    });
  }
  return positioned;
}

/** Smooth cubic Bézier so FO routes look like curved fiber patches. */
function edgePath(from: PositionedNode, to: PositionedNode): string {
  const midX = (from.x + to.x) / 2;
  return `M ${from.x} ${from.y} C ${midX} ${from.y}, ${midX} ${to.y}, ${to.x} ${to.y}`;
}

export function NetworkMap() {
  const [data, setData] = useState<NetworkMapData | null>(null);
  const [loading, setLoading] = useState(true);
  const [visible, setVisible] = useState<Record<NetworkNodeKind, boolean>>({
    SERVER: true,
    OLT: true,
    ODP: true,
    CLIENT: true,
  });
  const [hovered, setHovered] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const load = async () => {
      try {
        const res = await dashboardApi.networkMap();
        setData(res.data.data);
      } catch (err) {
        toast.error(getErrorMessage(err));
      } finally {
        setLoading(false);
      }
    };
    void load();
  }, []);

  const positioned = useMemo(() => (data ? layoutNodes(data.nodes) : []), [data]);
  const nodeById = useMemo(() => new Map(positioned.map((n) => [n.id, n])), [positioned]);

  const visibleNodes = useMemo(
    () => positioned.filter((n) => visible[n.kind]),
    [positioned, visible],
  );

  const edges = useMemo(() => {
    if (!data) return [] as Array<NetworkEdge & { from: PositionedNode; to: PositionedNode }>;
    return data.edges
      .map((edge) => {
        const from = nodeById.get(edge.source);
        const to = nodeById.get(edge.target);
        if (!from || !to) return null;
        return { ...edge, from, to };
      })
      .filter((e): e is NetworkEdge & { from: PositionedNode; to: PositionedNode } => e !== null)
      .filter((e) => visible[e.from.kind] && visible[e.to.kind]);
  }, [data, nodeById, visible]);

  const connectedIds = useMemo(() => {
    if (!hovered) return null;
    const ids = new Set<string>([hovered]);
    edges.forEach((e) => {
      if (e.source === hovered) ids.add(e.target);
      if (e.target === hovered) ids.add(e.source);
    });
    return ids;
  }, [hovered, edges]);

  const toggle = (kind: NetworkNodeKind) => setVisible((v) => ({ ...v, [kind]: !v[kind] }));

  if (loading) {
    return (
      <div className="card">
        <h2 className="mb-4 text-sm font-semibold text-slate-900">Peta Jaringan FTTH</h2>
        <div className="flex items-center justify-center gap-3 py-14 text-sm text-slate-500">
          <span className="h-5 w-5 animate-spin rounded-full border-2 border-brand-500 border-t-transparent" />
          Memuat peta jaringan...
        </div>
      </div>
    );
  }

  if (!data || data.nodes.length === 0) {
    return (
      <div className="card">
        <h2 className="mb-4 text-sm font-semibold text-slate-900">Peta Jaringan FTTH</h2>
        <p className="py-10 text-center text-sm text-slate-500">Belum ada data jaringan.</p>
      </div>
    );
  }

  return (
    <div className="card">
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Peta Jaringan FTTH</h2>
          <p className="text-xs text-slate-500">
            Topologi Server &rarr; OLT/Router &rarr; ODP &rarr; Client beserta jalur fiber optic (FO)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(Object.keys(KIND_LABEL) as NetworkNodeKind[]).map((kind) => (
            <FilterPill
              key={kind}
              active={visible[kind]}
              color={KIND_STYLE[kind].fill}
              label={KIND_LABEL[kind]}
              count={data.summary[kind.toLowerCase() as keyof NetworkMapData['summary']]}
              onClick={() => toggle(kind)}
            />
          ))}
        </div>
      </div>

      <div
        ref={containerRef}
        className="overflow-x-auto rounded-lg bg-slate-50 ring-1 ring-inset ring-slate-200"
      >
        <svg
          viewBox={`0 0 1050 ${CANVAS_HEIGHT}`}
          className="h-auto w-full min-w-[720px]"
          role="img"
          aria-label="Peta jaringan FTTH"
        >
          {(Object.keys(KIND_LABEL) as NetworkNodeKind[]).map((kind) => (
            <text
              key={`head-${kind}`}
              x={COLUMN_X[kind]}
              y={26}
              textAnchor="middle"
              className="fill-slate-400"
              style={{ fontSize: 12, fontWeight: 600, letterSpacing: 0.5 }}
            >
              {KIND_LABEL[kind].toUpperCase()}
            </text>
          ))}

          {(Object.keys(KIND_LABEL) as NetworkNodeKind[]).map((kind) => (
            <line
              key={`guide-${kind}`}
              x1={COLUMN_X[kind]}
              y1={38}
              x2={COLUMN_X[kind]}
              y2={CANVAS_HEIGHT - 20}
              stroke="#e2e8f0"
              strokeWidth={1}
              strokeDasharray="4 6"
            />
          ))}

          {edges.map((edge) => {
            const active = connectedIds?.has(edge.source) && connectedIds?.has(edge.target);
            const dim = connectedIds
              ? !(connectedIds.has(edge.source) && connectedIds.has(edge.target))
              : false;
            return (
              <path
                key={edge.id}
                d={edgePath(edge.from, edge.to)}
                fill="none"
                stroke={active ? '#2563eb' : '#94a3b8'}
                strokeWidth={active ? 3 : 1.8}
                strokeLinecap="round"
                opacity={dim ? 0.15 : 0.85}
                style={{ transition: 'opacity 150ms ease, stroke 150ms ease' }}
              />
            );
          })}

          {visibleNodes.map((node) => (
            <MapNodeView
              key={node.id}
              node={node}
              dim={connectedIds ? !connectedIds.has(node.id) : false}
              onHover={setHovered}
            />
          ))}
        </svg>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600">
        <span className="flex items-center gap-2">
          <span className="h-0.5 w-6 rounded bg-slate-400" /> Jalur FO (fiber optic)
        </span>
        <span className="flex items-center gap-2">
          <span className="h-3 w-3 rounded-full bg-emerald-500" /> Aktif
        </span>
        <span className="flex items-center gap-2">
          <span className="h-3 w-3 rounded-full bg-amber-500" /> Terisolir
        </span>
        <span className="flex items-center gap-2">
          <span className="h-3 w-3 rounded-full bg-slate-400" /> Nonaktif
        </span>
        <span className="ml-auto text-slate-400">Arahkan kursor ke simpul untuk menyorot jalurnya</span>
      </div>
    </div>
  );
}


interface FilterPillProps {
  active: boolean;
  color: string;
  label: string;
  count: number;
  onClick: () => void;
}

function FilterPill({ active, color, label, count, onClick }: FilterPillProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
        active
          ? 'border-slate-300 bg-white text-slate-700'
          : 'border-slate-200 bg-slate-100 text-slate-400'
      }`}
      aria-pressed={active}
    >
      <span
        className="h-2.5 w-2.5 rounded-full"
        style={{ backgroundColor: active ? color : '#cbd5e1' }}
      />
      {label}
      <span className="rounded-full bg-slate-100 px-1.5 text-[10px] text-slate-500">{count}</span>
    </button>
  );
}

interface MapNodeViewProps {
  node: PositionedNode;
  dim: boolean;
  onHover: (id: string | null) => void;
}

function MapNodeView({ node, dim, onHover }: MapNodeViewProps) {
  const style = KIND_STYLE[node.kind];
  const statusColor = node.status ? STATUS_COLOR[node.status] ?? '#94a3b8' : null;
  const isLeaf = node.kind === 'CLIENT';
  const radius = isLeaf ? 8 : 13;

  return (
    <g
      transform={`translate(${node.x}, ${node.y})`}
      opacity={dim ? 0.25 : 1}
      style={{ cursor: 'pointer', transition: 'opacity 150ms ease' }}
      onMouseEnter={() => onHover(node.id)}
      onMouseLeave={() => onHover(null)}
    >
      <circle r={radius} fill={style.fill} stroke={style.stroke} strokeWidth={1.5} />
      {statusColor && (
        <circle cx={radius} cy={-radius} r={4} fill={statusColor} stroke="#ffffff" strokeWidth={1.5} />
      )}
      <text textAnchor="middle" y={isLeaf ? 3 : 4} style={{ fontSize: isLeaf ? 8 : 11 }}>
        {style.icon}
      </text>

      <text x={radius + 8} y={-2} style={{ fontSize: 11, fontWeight: 600 }} className="fill-slate-700">
        {node.label.length > 22 ? `${node.label.slice(0, 20)}…` : node.label}
      </text>
      {node.detail && (
        <text x={radius + 8} y={11} style={{ fontSize: 9 }} className="fill-slate-400">
          {node.detail.length > 30 ? `${node.detail.slice(0, 28)}…` : node.detail}
        </text>
      )}
      <title>
        {`${KIND_LABEL[node.kind]}: ${node.label}${node.detail ? ` (${node.detail})` : ''}${
          node.status ? ` — ${node.status}` : ''
        }`}
      </title>
    </g>
  );
}

