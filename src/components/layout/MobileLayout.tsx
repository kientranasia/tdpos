import { NavLink, Outlet, useLocation, Navigate, useNavigate } from 'react-router-dom';
import { Home, ShoppingCart, Package, Users, Truck, Wallet, LogOut, Receipt, Settings, PanelLeftClose, PanelLeftOpen, UserRound, BookText, Menu, ClipboardList, ClipboardCheck, BarChart3, RotateCcw, PackageX, HandCoins, LockKeyhole, Clock3 } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useState } from 'react';
import { authApi } from '../../lib/api';
import { firstAllowedPath, isMenuAllowed, canAccessPath } from '../../lib/permissions';
import BrandMark from '../BrandMark';
import NotificationBell from './NotificationBell';

function SubscriptionLocked({ tenant, onLogout }: { tenant: NonNullable<ReturnType<typeof useApp>['activeTenant']>; onLogout: () => void }) {
  const trialEnd = tenant.trialEndAt ? new Date(tenant.trialEndAt) : null;
  const expiryLabel = trialEnd && !Number.isNaN(trialEnd.getTime())
    ? trialEnd.toLocaleDateString('vi-VN')
    : 'đã hết hạn';
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-8">
      <div className="w-full max-w-lg rounded-3xl border border-slate-200 bg-white p-7 text-center shadow-xl shadow-slate-200/60 sm:p-10">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-amber-50 text-amber-600">
          <LockKeyhole className="h-8 w-8" />
        </div>
        <p className="mt-6 text-xs font-bold uppercase tracking-[0.16em] text-sky-600">{tenant.name || 'HKD Smart'}</p>
        <h1 className="mt-2 text-2xl font-black tracking-tight text-slate-900">Tính năng đang tạm khóa</h1>
        <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-slate-500">
          Thời gian dùng thử hoặc gói dịch vụ của cửa hàng đã hết hạn. Vui lòng liên hệ quản trị viên để kích hoạt tiếp.
        </p>
        <div className="mt-6 grid gap-3 text-left sm:grid-cols-2">
          <div className="rounded-2xl bg-slate-50 p-4">
            <p className="text-xs text-slate-500">Ngày kết thúc</p>
            <p className="mt-1 flex items-center gap-2 font-bold text-slate-800"><Clock3 className="h-4 w-4 text-sky-600" />{expiryLabel}</p>
          </div>
          <div className="rounded-2xl bg-slate-50 p-4">
            <p className="text-xs text-slate-500">Gói đang chọn</p>
            <p className="mt-1 font-bold text-slate-800">{tenant.packageName || tenant.packageCode || 'Starter 1'} · {tenant.maxUsers || 1} user</p>
          </div>
        </div>
        <button type="button" onClick={onLogout} className="mt-7 h-11 w-full rounded-xl bg-sky-600 px-4 text-sm font-bold text-white shadow-sm transition hover:bg-sky-700">Đăng xuất</button>
      </div>
    </div>
  );
}

export default function MobileLayout() {
  const { activeTenant, currentUser, loading, setActiveTenant, setCurrentUser, setPermissions, products, permissions } = useApp();
  const location = useLocation();
  const navigate = useNavigate();
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-slate-50 text-slate-500">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-slate-200 border-t-sky-600" />
      </div>
    );
  }

  if (!activeTenant || !currentUser) {
    return <Navigate to="/login" replace />;
  }

  const handleLogout = () => {
    authApi.clearSession();
    setActiveTenant(null);
    setCurrentUser(null);
    setPermissions(null);
    navigate('/login');
  };

  if (activeTenant.accessBlocked) {
    return <SubscriptionLocked tenant={activeTenant} onLogout={handleLogout} />;
  }

  if (!canAccessPath(currentUser.role, location.pathname, permissions)) {
    return <Navigate to={firstAllowedPath(currentUser.role, permissions)} replace />;
  }


  // Multi-tenant Onboarding Check
  if (activeTenant.status === 'pending_setup' && location.pathname !== '/onboarding') {
    return <Navigate to="/onboarding" replace />;
  }

  const menuSections = [
    {
      label: 'Tổng quan',
      items: [
        { icon: Home, label: 'Tổng quan', shortLabel: 'Tổng quan', path: '/app/dashboard' },
      ],
    },
    {
      label: 'Giao dịch',
      items: [
        { icon: ShoppingCart, label: 'Bán hàng', shortLabel: 'Bán hàng', path: '/app/pos' },
        { icon: Receipt, label: 'Hóa đơn', shortLabel: 'Hóa đơn', path: '/app/invoices' },
        { icon: RotateCcw, label: 'Trả hàng', shortLabel: 'Trả hàng', path: '/app/returns' },
        { icon: Wallet, label: 'Sổ quỹ', shortLabel: 'Sổ quỹ', path: '/app/cashbook' },
      ],
    },
    {
      label: 'Hàng hóa',
      items: [
        { icon: Package, label: 'Hàng hóa', shortLabel: 'Hàng hóa', path: '/app/inventory' },
        { icon: ClipboardCheck, label: 'Kiểm kho', shortLabel: 'Kiểm kho', path: '/app/stock-check' },
        { icon: ClipboardList, label: 'Nhập hàng', shortLabel: 'Nhập hàng', path: '/app/purchases' },
        { icon: RotateCcw, label: 'Trả hàng nhập', shortLabel: 'Trả nhập', path: '/app/purchase-returns' },
        { icon: PackageX, label: 'Xuất hủy', shortLabel: 'Xuất hủy', path: '/app/inventory-operations?mode=dispose' },
        { icon: HandCoins, label: 'Xuất dùng nội bộ', shortLabel: 'Xuất nội bộ', path: '/app/inventory-operations?mode=internal' },
      ],
    },
    {
      label: 'Đối tác',
      items: [
        { icon: Users, label: 'Khách hàng', shortLabel: 'Khách', path: '/app/customers' },
        { icon: Truck, label: 'Nhà cung cấp', shortLabel: 'NCC', path: '/app/suppliers' },
      ],
    },
    {
      label: 'Báo cáo',
      items: [
        { icon: BarChart3, label: 'Cuối ngày', shortLabel: 'Cuối ngày', path: '/app/reports?view=daily' },
        { icon: BarChart3, label: 'Bán hàng', shortLabel: 'BC bán', path: '/app/reports?view=sales' },
        { icon: Package, label: 'Hàng hóa', shortLabel: 'BC hàng', path: '/app/reports?view=inventory' },
      ],
    },
    {
      label: 'Tài chính',
      items: [{ icon: Wallet, label: 'Công nợ', shortLabel: 'Nợ', path: '/app/debt' }],
    },
  ];
  const visibleMenuSections = menuSections
    .map((section) => ({ ...section, items: section.items.filter((item) => isMenuAllowed(currentUser.role, item.path, permissions)) }))
    .filter((section) => section.items.length > 0);
  const visibleMenuItems = visibleMenuSections.flatMap((section) => section.items);
  const footerMenuItems = [
    { icon: Home, label: 'Tổng quan', shortLabel: 'Tổng quan', path: '/app/dashboard' },
    { icon: Package, label: 'Hàng hóa', shortLabel: 'Hàng hóa', path: '/app/inventory' },
    { icon: ShoppingCart, label: 'Bán hàng', shortLabel: 'Bán hàng', path: '/app/pos' },
    { icon: Wallet, label: 'Công nợ', shortLabel: 'Công nợ', path: '/app/debt' },
    { icon: Menu, label: 'Nhiều hơn', shortLabel: 'Nhiều hơn', path: '/app/more' },
  ].filter((item) => item.path === '/app/more' || isMenuAllowed(currentUser.role, item.path, permissions));

  const getHeaderTitle = () => {
    if (location.pathname.startsWith('/app/more')) return 'Nhiều hơn';
    const currentPath = `${location.pathname}${location.search}`;
    const item = visibleMenuItems.find((menuItem) => menuItem.path === currentPath)
      || visibleMenuItems.find((menuItem) => menuItem.path.split('?')[0] === location.pathname);
    return item ? item.label : 'HKD Smart';
  };

  const lowStockCount = activeTenant?.accessBlocked
    ? 0
    : products.filter((p) => p.trackStock && p.stock <= p.lowStockThreshold).length;

  return (
    <div className={`erp-compact flex h-screen min-h-0 flex-col bg-white ${isCollapsed ? 'lg:pl-14' : 'lg:pl-52'} transition-all duration-300 font-sans`}>
      {/* Header cho Mobile + Tablet */}
      <header className="sticky top-0 z-[110] h-14 md:h-16 items-center justify-between brand-topbar px-4 md:px-5 lg:hidden flex">
        <button onClick={() => navigate('/')} className="flex min-w-0 items-center" title="Trung tâm điều khiển">
          <BrandMark />
        </button>

        <div className="flex items-center gap-2 relative">
          <button
            onClick={() => navigate('/app/pos')}
            className="h-9 w-9 md:h-10 md:w-10 rounded-lg brand-surface text-slate-600 hover:text-sky-600 transition-colors flex items-center justify-center"
            title="Giỏ hàng / POS"
          >
            <ShoppingCart className="h-4 w-4 md:h-5 md:w-5" />
          </button>

          <NotificationBell lowStockCount={lowStockCount} />

          <button
            onClick={() => setShowAccountMenu((prev) => !prev)}
            className="h-9 w-9 md:h-10 md:w-10 rounded-lg brand-surface text-slate-600 hover:text-sky-600 transition-colors flex items-center justify-center"
            title="Tài khoản"
          >
            <UserRound className="h-4 w-4 md:h-5 md:w-5" />
          </button>

          {showAccountMenu && (
            <div className="absolute top-11 md:top-12 right-0 z-[120] w-52 rounded-lg brand-surface shadow-xl p-2">
              <div className="mb-1 border-b border-slate-100 px-3 py-2">
                <p className="truncate text-sm font-semibold text-slate-800">{currentUser.name || 'Tài khoản'}</p>
                <p className="truncate text-[11px] text-slate-400">{currentUser.email}</p>
              </div>
              <button
                onClick={() => {
                  setShowAccountMenu(false);
                  navigate('/app/settings');
                }}
                className="w-full h-9 px-3 rounded-md text-sm text-left text-slate-700 hover:bg-slate-50 flex items-center gap-2"
              >
                <Settings className="h-4 w-4" />
                <span>Hồ sơ & cài đặt</span>
              </button>
              <button
                onClick={handleLogout}
                className="w-full h-9 px-3 rounded-md text-sm text-left text-rose-600 hover:bg-rose-50 flex items-center gap-2"
              >
                <LogOut className="h-4 w-4" />
                <span>Đăng xuất</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Sidebar cho Desktop */}
      <aside className={`fixed inset-y-0 left-0 hidden ${isCollapsed ? 'w-14' : 'w-52'} flex-col overflow-visible bg-white lg:flex border-r border-slate-200/60 shadow-[4px_0_24px_rgba(0,0,0,0.02)] z-50 transition-all duration-300`}>
        <div className={`relative flex h-[72px] items-center border-b border-slate-50 ${isCollapsed ? 'justify-center px-1' : 'px-4'}`}>
          <button type="button" onClick={() => navigate('/')} className="flex items-center overflow-hidden" title="Trung tâm điều khiển">
            {isCollapsed ? (
              <BrandMark compact />
            ) : (
              <BrandMark className="!h-8 !max-w-[153px]" />
            )}
          </button>
        </div>

        <nav className="mt-2 flex-1 space-y-1 overflow-y-auto p-1.5">
          {visibleMenuSections.map((section) => (
            <div key={section.label} className="space-y-0.5">
              {!isCollapsed && <p className="px-2.5 pb-1 pt-2 text-[0.625rem] font-medium tracking-[0.1em] text-slate-500">{section.label}</p>}
              {section.items.map((item) => (
                <NavLink
                  key={item.path}
                  to={item.path}
                  title={isCollapsed ? item.label : ''}
                  className={() =>
                    `flex items-center ${isCollapsed ? 'justify-center' : 'gap-1.5'} rounded-md px-2 py-1.5 text-[0.6875rem] font-medium tracking-normal transition-all duration-200 group ${
                      item.path === `${location.pathname}${location.search}` || (!item.path.includes('?') && item.path === location.pathname)
                        ? 'bg-sky-600 text-white shadow-xl shadow-sky-900/30'
                        : 'text-slate-600 hover:bg-slate-50 hover:text-slate-950'
                    }`
                  }
                >
                  <item.icon className={`h-3.5 w-3.5 group-hover:scale-110 transition-transform ${isCollapsed ? '' : 'shrink-0'}`} />
                  {!isCollapsed && <span className="truncate">{item.label}</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className="relative mt-auto border-t border-slate-50 bg-slate-50/30 p-1.5">
          <button
            type="button"
            onClick={() => setIsCollapsed((collapsed) => !collapsed)}
            className="absolute -right-4 top-1/2 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 shadow-sm transition-all hover:border-sky-200 hover:text-sky-700"
            title={isCollapsed ? 'Mở rộng menu' : 'Thu gọn menu'}
            aria-label={isCollapsed ? 'Mở rộng menu' : 'Thu gọn menu'}
          >
            {isCollapsed ? <PanelLeftOpen className="h-3.5 w-3.5" /> : <PanelLeftClose className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => {
              if (isCollapsed) {
                setShowAccountMenu(false);
                navigate('/app/settings');
                return;
              }
              setShowAccountMenu((prev) => !prev);
            }}
            aria-expanded={isCollapsed ? undefined : showAccountMenu}
            aria-haspopup={isCollapsed ? undefined : 'menu'}
            title={isCollapsed ? 'Mở hồ sơ cá nhân' : 'Tài khoản'}
            className={`flex w-full items-center ${isCollapsed ? 'justify-center' : 'gap-2 px-1.5'} rounded-md py-1.5 text-[10px] font-medium tracking-normal text-slate-500 transition-all duration-200 hover:bg-white hover:text-sky-700`}
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-sky-100 text-[10px] font-semibold text-sky-700">
              {currentUser.name?.trim()?.charAt(0)?.toUpperCase() || <UserRound className="h-3.5 w-3.5" />}
            </span>
            {!isCollapsed && <span className="min-w-0 flex-1 truncate text-left">{currentUser.name || 'Tài khoản'}</span>}
          </button>

          {!isCollapsed && showAccountMenu && (
            <div className="absolute bottom-full left-2 right-2 z-[60] mb-2 rounded-lg border border-slate-200 bg-white p-1.5 shadow-xl">
              <div className="border-b border-slate-100 px-2.5 py-2">
                <p className="truncate text-xs font-semibold text-slate-800">{currentUser.name || 'Tài khoản'}</p>
                <p className="truncate text-[10px] text-slate-400">{currentUser.email}</p>
              </div>
              {canAccessPath(currentUser.role, '/app/settings', permissions) && (
                <button
                  type="button"
                  onClick={() => {
                    setShowAccountMenu(false);
                    navigate('/app/settings');
                  }}
                  className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-xs text-slate-700 hover:bg-slate-50"
                >
                  <Settings className="h-3.5 w-3.5 text-slate-400" />
                  <span>Hồ sơ & cài đặt</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleLogout}
                className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-xs text-rose-600 hover:bg-rose-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Đăng xuất</span>
              </button>
            </div>
          )}

          {!isCollapsed && (
            <div className="mt-1 text-center animate-in fade-in duration-700">
              <p className="sidebar-footer-note">
                © HKD Smart
              </p>
            </div>
          )}
        </div>
      </aside>

      {/* Nội dung chính */}
      <main className="flex min-h-0 flex-1 overflow-y-auto w-full bg-white relative pb-mobile-nav lg:pb-0">
        <div className="w-full h-full min-h-0">
          <Outlet />
        </div>
      </main>

      {/* Bottom Nav cho Mobile */}
      <nav className="fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md pb-safe lg:hidden border-t border-slate-200 shadow-[0_-6px_24px_rgba(15,23,42,0.08)]">
        <div className="grid" style={{ gridTemplateColumns: `repeat(${footerMenuItems.length}, minmax(0, 1fr))` }}>
        {footerMenuItems.map((item) => (
          <NavLink
            key={item.path}
            to={item.path}
            className={({ isActive }) =>
              `flex min-w-0 flex-col items-center justify-center gap-1 py-3 transition-all duration-200 ${
                isActive ? 'text-sky-600 bg-sky-50/70' : 'text-slate-500'
              }`
            }
          >
            <item.icon className="h-5 w-5 transition-transform duration-200" />
            <span className="max-w-full truncate px-1 text-[11px] font-semibold leading-none tracking-normal max-[390px]:hidden">{item.shortLabel}</span>
          </NavLink>
        ))}
        </div>
      </nav>
    </div>
  );
}
