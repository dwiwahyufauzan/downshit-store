/** Menu portal staf. Satu sumber untuk sidebar desktop (StaffSidebar) dan drawer mobile (Navbar). */
export type StaffNavItem = { label: string; href: string; badge?: number; exact?: boolean };

/** `pending` = jumlah pesanan yang perlu ditindak (badge di menu Pesanan). */
export const adminNavItems = (pending = 0): StaffNavItem[] => [
	{ label: 'Dashboard', href: '/admin', exact: true },
	{ label: 'Pesanan', href: '/admin/pesanan', badge: pending },
	{ label: 'Produk', href: '/admin/produk' },
	{ label: 'Kategori', href: '/admin/kategori' },
	{ label: 'Bundling', href: '/admin/bundling' },
	{ label: 'Pembelian', href: '/admin/pembelian' },
	{ label: 'Stok', href: '/admin/stok' },
	{ label: 'Promo produk', href: '/admin/promo' },
	{ label: 'Voucher', href: '/admin/voucher' },
	{ label: 'Voucher pribadi', href: '/admin/voucher-pribadi' },
	{ label: 'Ulasan', href: '/admin/ulasan' },
	{ label: 'Pelanggan', href: '/admin/pelanggan' },
	{ label: 'Pengaturan', href: '/admin/pengaturan' },
	{ label: 'Profil akun', href: '/admin/profil' }
];

export const ownerNavItems: StaffNavItem[] = [
	{ label: 'Dashboard', href: '/owner', exact: true },
	{ label: 'Laporan penjualan', href: '/owner/laporan' },
	{ label: 'Ringkasan stok', href: '/owner/stok' },
	{ label: 'Log aktivitas', href: '/owner/aktivitas' },
	{ label: 'Profil akun', href: '/owner/profil' }
];

export const isStaffNavActive = (i: Pick<StaffNavItem, 'href' | 'exact'>, pathname: string) =>
	i.exact ? pathname === i.href : pathname === i.href || pathname.startsWith(i.href + '/');
