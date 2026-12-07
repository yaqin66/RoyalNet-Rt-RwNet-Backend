// Dynamic sidebar menu configuration.
//
// The Sidebar renders this array instead of hardcoded <a> tags, so adding a new
// module (e.g. a help-desk ticket module) only requires adding an entry here.
//
// `roles` restricts visibility to specific admin roles. Omit it for "all roles".

export type AdminRole = 'SUPER_ADMIN' | 'ADMIN' | 'TECHNICIAN';

export interface MenuItem {
  key: string;
  label: string;
  to: string;
  icon: IconName;
  roles?: AdminRole[];
  /** Optional badge resolver key (e.g. an alert count) - reserved for extensions. */
  badgeKey?: string;
}

export interface MenuSection {
  key: string;
  title: string;
  items: MenuItem[];
}

export type IconName =
  | 'dashboard'
  | 'customers'
  | 'packages'
  | 'invoices'
  | 'routers'
  | 'fibermap'
  | 'activity'
  | 'jobs'
  | 'admins';

export const menuConfig: MenuSection[] = [
  {
    key: 'overview',
    title: 'Ikhtisar',
    items: [
      { key: 'dashboard', label: 'Dashboard', to: '/dashboard', icon: 'dashboard' },
    ],
  },
  {
    key: 'operations',
    title: 'Operasional',
    items: [
      { key: 'customers', label: 'Pelanggan', to: '/customers', icon: 'customers' },
      { key: 'packages', label: 'Paket Internet', to: '/packages', icon: 'packages' },
      { key: 'invoices', label: 'Tagihan & Pembayaran', to: '/invoices', icon: 'invoices' },
      { key: 'routers', label: 'Router MikroTik', to: '/routers', icon: 'routers' },
      { key: 'fibermap', label: 'Peta Jaringan (Maps)', to: '/fiber-map', icon: 'fibermap' },
    ],
  },
  {
    key: 'system',
    title: 'Sistem',
    items: [
      { key: 'jobs', label: 'Antrean Router', to: '/jobs', icon: 'jobs' },
      {
        key: 'activity',
        label: 'Log Aktivitas',
        to: '/activity',
        icon: 'activity',
        roles: ['SUPER_ADMIN', 'ADMIN'],
      },
      {
        key: 'admins',
        label: 'Manajemen Admin',
        to: '/admins',
        icon: 'admins',
        roles: ['SUPER_ADMIN'],
      },
    ],
  },
];

/** Filter the menu by the logged-in admin role. */
export function menuForRole(role: AdminRole | undefined): MenuSection[] {
  return menuConfig
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => !item.roles || (role && item.roles.includes(role))),
    }))
    .filter((section) => section.items.length > 0);
}
