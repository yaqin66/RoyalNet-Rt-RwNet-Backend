import { NavLink } from 'react-router-dom';
import clsx from 'clsx';
import { menuForRole } from '../config/menuConfig';
import { useAuthStore } from '../stores/authStore';
import { Icon } from './Icon';

interface SidebarProps {
  open: boolean;
  onNavigate: () => void;
}

/**
 * Renders the sidebar by mapping over `menuConfig` (no hardcoded menu HTML),
 * filtered by the current admin role.
 */
export function Sidebar({ open, onNavigate }: SidebarProps) {
  const user = useAuthStore((s) => s.user);
  const sections = menuForRole(user?.role);

  return (
    <aside
      className={clsx(
        'fixed inset-y-0 left-0 z-40 flex w-64 flex-col bg-slate-900 text-slate-300 transition-transform duration-200 lg:static lg:translate-x-0',
        open ? 'translate-x-0' : '-translate-x-full',
      )}
    >
      <div className="flex h-16 items-center gap-2 border-b border-slate-800 px-5">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-white">
          <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12.55a11 11 0 0114.08 0M1.42 9a16 16 0 0121.16 0M8.53 16.11a6 6 0 016.95 0M12 20h.01" />
          </svg>
        </div>
        <div className="leading-tight">
          <p className="text-sm font-semibold text-white">ISP Billing</p>
          <p className="text-[11px] text-slate-400">FTTH Management</p>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4">
        {sections.map((section) => (
          <div key={section.key} className="mb-5">
            <p className="px-3 pb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              {section.title}
            </p>
            <ul className="space-y-1">
              {section.items.map((item) => (
                <li key={item.key}>
                  <NavLink
                    to={item.to}
                    onClick={onNavigate}
                    className={({ isActive }) =>
                      clsx(
                        'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                        isActive
                          ? 'bg-brand-600 text-white'
                          : 'text-slate-300 hover:bg-slate-800 hover:text-white',
                      )
                    }
                  >
                    <Icon name={item.icon} />
                    {item.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="border-t border-slate-800 px-5 py-4 text-[11px] text-slate-500">
        v1.0.0 &middot; ISP Billing System
      </div>
    </aside>
  );
}
