import { useEffect, useRef } from 'react';
import clsx from 'clsx';

export interface ContextMenuState {
  /** Container-relative pixel position (does not pan with the map). */
  x: number;
  y: number;
  lat: number;
  lng: number;
}

export interface ContextMenuAction {
  key: string;
  label: string;
  hint?: string;
  icon: string;
  danger?: boolean;
  onClick: () => void;
}

interface FiberContextMenuProps {
  state: ContextMenuState | null;
  actions: ContextMenuAction[];
  onClose: () => void;
}

/**
 * Small right-click / long-press menu rendered as an overlay inside the map.
 * Positioned in container pixels so it stays anchored while the user pans.
 */
export function FiberContextMenu({ state, actions, onClose }: FiberContextMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  // Close on Escape or any click outside the menu.
  useEffect(() => {
    if (!state) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPointerDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [state, onClose]);

  if (!state) return null;

  return (
    <div
      ref={ref}
      data-map-ui
      className="absolute z-[1100] w-56 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 text-xs shadow-xl"
      style={{ left: state.x, top: state.y }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      role="menu"
    >
      <div className="border-b border-slate-100 px-3 py-1.5 font-mono text-[10px] text-slate-400">
        {state.lat.toFixed(5)}, {state.lng.toFixed(5)}
      </div>
      {actions.map((action) => (
        <button
          key={action.key}
          type="button"
          role="menuitem"
          className={clsx(
            'flex w-full items-start gap-2 px-3 py-2 text-left transition-colors',
            action.danger ? 'text-red-600 hover:bg-red-50' : 'text-slate-700 hover:bg-slate-100',
          )}
          onClick={() => {
            action.onClick();
            onClose();
          }}
        >
          <span className="mt-px text-[13px] leading-none">{action.icon}</span>
          <span className="min-w-0">
            <span className="block font-medium">{action.label}</span>
            {action.hint && <span className="block text-[10px] text-slate-400">{action.hint}</span>}
          </span>
        </button>
      ))}
    </div>
  );
}
