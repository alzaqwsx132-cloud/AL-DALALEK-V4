import GlobalSearch from '@/components/GlobalSearch';
import { useEffect, useRef, useState } from 'react';
import { LayoutDashboard, Package, Warehouse, Building2, FileText, Scale, Menu, X, Boxes, AlertTriangle, Moon, Sun, LogOut, Users, ScrollText, Shield, ClipboardCheck, ArrowLeftRight, ListOrdered, PanelRightClose, PanelRightOpen } from 'lucide-react';
import { ToastProvider } from '@/components/Toast';
import { ThemeProvider, useTheme } from '@/lib/theme';
import { AuthProvider, useAuth } from '@/lib/auth';
import NotificationCenter from '@/components/NotificationCenter';
import LoginPage from '@/pages/LoginPage';
import Dashboard from '@/pages/Dashboard';
import ItemsPage from '@/pages/ItemsPage';
import WarehousesPage from '@/pages/WarehousesPage';
import DepartmentsPage from '@/pages/DepartmentsPage';
import TransactionsPage from '@/pages/TransactionsPage';
import BalancesPage from '@/pages/BalancesPage';
import DepartmentStatementPage from '@/pages/DepartmentStatementPage';
import UsersPage from '@/pages/UsersPage';
import AuditLogPage from '@/pages/AuditLogPage';
import ItemMovementsPage from '@/pages/ItemMovementsPage';
import AdvancedInventoryPage from '@/pages/AdvancedInventoryPage';
import VoucherNumberingPage from '@/pages/VoucherNumberingPage';
import VoucherDetailModal from '@/components/VoucherDetailModal';
import PrintPageChrome from '@/components/PrintPageChrome';
import VoucherFormModal from '@/components/VoucherFormModal';
import { useToast } from '@/components/Toast';
import { describeDatabaseError, fetchItems, fetchWarehouses, fetchDepartments } from '@/lib/database';
import { fetchVoucherById } from '@/lib/vouchers';
import { inventorySessionsEnabled } from '@/lib/inventorySession';
import type { Voucher, Item, Warehouse as WarehouseRow, Department, PermissionModule, TransactionType } from '@/lib/supabase';

type Page = 'dashboard' | 'items' | 'warehouses' | 'departments' | 'transactions' | 'balances' | 'dept-statement' | 'users' | 'audit-log' | 'item-movements' | 'inventory-count' | 'voucher-numbering';

const navItems: { key: Page; label: string; icon: typeof Package; module: PermissionModule; action: 'view' }[] = [
  { key: 'dashboard', label: 'لوحة التحكم', icon: LayoutDashboard, module: 'dashboard', action: 'view' },
  { key: 'items', label: 'الأصناف', icon: Package, module: 'items', action: 'view' },
  { key: 'warehouses', label: 'المستودعات', icon: Warehouse, module: 'warehouses', action: 'view' },
  { key: 'departments', label: 'الأقسام', icon: Building2, module: 'departments', action: 'view' },
  { key: 'transactions', label: 'السندات', icon: FileText, module: 'transactions', action: 'view' },
  { key: 'balances', label: 'الأرصدة', icon: Scale, module: 'balances', action: 'view' },
  { key: 'item-movements', label: 'حركة الأصناف', icon: ArrowLeftRight, module: 'item_movements', action: 'view' },
  { key: 'inventory-count', label: 'الجرد المتقدم', icon: ClipboardCheck, module: 'inventory_counts', action: 'view' },
];

const adminNavItems: { key: Page; label: string; icon: typeof Users; module: PermissionModule; action: 'view' }[] = [
  { key: 'users', label: 'المستخدمون', icon: Users, module: 'users', action: 'view' },
  { key: 'voucher-numbering', label: 'ترقيم السندات', icon: ListOrdered, module: 'settings', action: 'view' },
  { key: 'audit-log', label: 'سجل التدقيق', icon: ScrollText, module: 'audit_log', action: 'view' },
];

function AppContent() {
  const { theme, toggle } = useTheme();
  const { show } = useToast();
  const { user, loading, logout, hasPermission, hasTransactionTypePermission } = useAuth();
  const [requestedPage, setPage] = useState<Page | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem('dalalek-sidebar-collapsed') === 'true'; }
    catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('dalalek-sidebar-collapsed', String(sidebarCollapsed)); }
    catch { /* Layout still works if storage is unavailable. */ }
  }, [sidebarCollapsed]);
  const [alertCount, setAlertCount] = useState(0);
  const [statementDeptId, setStatementDeptId] = useState('');
  const [statementDeptName, setStatementDeptName] = useState('');
  const [movementItemId, setMovementItemId] = useState('');
  const [openedVoucher, setOpenedVoucher] = useState<Voucher | null>(null);
  const [editingVoucher, setEditingVoucher] = useState<{
    voucher: Voucher; items: Item[]; warehouses: WarehouseRow[]; departments: Department[];
  } | null>(null);
  const [movementRevision, setMovementRevision] = useState(0);
  const currentUserId = useRef(user?.id);
  useEffect(() => { currentUserId.current = user?.id; }, [user?.id]);

  const canOpenVoucher = (voucher: Voucher) => voucher.inventory_count_id
    ? hasPermission('inventory_counts', 'view') || hasPermission('item_movements', 'view')
    : hasTransactionTypePermission(voucher.voucher_type, 'view');

  const openVoucher = async (id: string) => {
    const actor = user?.id;
    try {
      const voucher = await fetchVoucherById(id);
      if (currentUserId.current !== actor) return;
      if (!canOpenVoucher(voucher)) { show('لا تملك صلاحية عرض السند', 'error'); return; }
      setOpenedVoucher(voucher);
    } catch (error) { show(describeDatabaseError(error), 'error'); }
  };

  const canEditVoucher = (voucher: Voucher) => !voucher.inventory_count_id && voucher.status !== 'cancelled'
    && hasTransactionTypePermission(voucher.voucher_type, 'edit') && hasPermission('transactions','edit')
    && (voucher.status === 'draft' || hasPermission('transactions','edit_approved'));

  const beginEdit = async () => {
    if (!openedVoucher || !canEditVoucher(openedVoucher)) return;
    const actor = user?.id;
    try {
      const [items,warehouses,departments] = await Promise.all([fetchItems(),fetchWarehouses(),fetchDepartments()]);
      if (currentUserId.current !== actor) return;
      setEditingVoucher({ voucher: openedVoucher, items, warehouses, departments });
      setOpenedVoucher(null);
    } catch (error) { show(describeDatabaseError(error), 'error'); }
  };
  const onVoucherChanged = () => {
    setOpenedVoucher(null);
    setEditingVoucher(null);
    setMovementRevision(value => value+1);
  };

  const canSeeDashboardAlerts = !!user && !loading && hasPermission('dashboard', 'view') && hasPermission('items','view') && hasPermission('balances', 'view') && hasPermission('warehouses', 'view');

  const transactionTypes: TransactionType[] = ['receipt', 'issue', 'return', 'transfer_wh', 'transfer_dept'];
  const canViewTransactions = transactionTypes.some(type => hasTransactionTypePermission(type, 'view'));
  const isAllowedNav = (item: (typeof navItems)[number]) => (
    item.key === 'transactions' ? canViewTransactions
      : item.key === 'users' ? user?.role === 'admin'
      : item.key === 'voucher-numbering' ? inventorySessionsEnabled && user?.role === 'admin'
      : hasPermission(item.module, item.action)
  );
  const visibleNav = navItems.filter(isAllowedNav);
  const visibleAdminNav = adminNavItems.filter(isAllowedNav);
  const allNav = [...visibleNav, ...visibleAdminNav];
  const canNavigate = (target: string): target is Page => allNav.some(item => item.key === target)
    || (target === 'dept-statement' && hasPermission('departments', 'view') && !!statementDeptId);
  const page = requestedPage && canNavigate(requestedPage) ? requestedPage : allNav[0]?.key;

  const navigate = (target: string) => {
    if (!canNavigate(target)) return;
    if (target === 'item-movements') setMovementItemId('');
    setPage(target);
    setSidebarOpen(false);
  };

  const openStatement = (deptId: string, deptName: string) => {
    if (!canNavigate('departments')) return;
    setStatementDeptId(deptId);
    setStatementDeptName(deptName);
    setPage('dept-statement');
    setSidebarOpen(false);
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-slate-900">
        <Boxes className="w-12 h-12 text-gray-300 dark:text-slate-600 animate-pulse" />
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  const currentPageLabel = page === 'dept-statement'
    ? 'كشف حساب قسم'
    : allNav.find((n) => n.key === page)?.label ?? '';

  return (
    <div className="dalalek-shell min-h-screen bg-gray-50 dark:bg-slate-900 flex text-slate-900 dark:text-slate-100" dir="rtl">
      {/* Sidebar */}
      <aside
        id="dalalek-sidebar"
        aria-label="القائمة الجانبية"
        className={`dalalek-sidebar fixed inset-y-0 right-0 z-30 h-dvh w-64 shrink-0 lg:sticky lg:inset-y-auto lg:top-0 lg:self-start bg-white dark:bg-slate-800 border-l border-gray-100 dark:border-slate-700 flex flex-col transition-[width,transform] duration-300 motion-reduce:transition-none print:hidden ${sidebarCollapsed ? 'lg:w-20' : 'lg:w-64'} ${
          sidebarOpen ? 'translate-x-0' : 'translate-x-full lg:translate-x-0'
        }`}
      >
        {/* Logo */}
        <div className={`px-6 py-5 border-b border-gray-100 dark:border-slate-700 flex items-center gap-3 ${sidebarCollapsed ? 'lg:px-0 lg:justify-center' : ''}`}>
          <div className="w-10 h-10 shrink-0 rounded-xl bg-slate-800 dark:bg-slate-700 flex items-center justify-center">
            <Boxes className="w-6 h-6 text-white" />
          </div>
          <div className={sidebarCollapsed ? 'lg:hidden' : ''}>
            <h1 className="font-bold text-gray-800 dark:text-slate-100 text-sm">نظام المستودع</h1>
            <p className="text-xs text-gray-400 dark:text-slate-500">إدارة المخزون</p>
          </div>
        </div>

        {/* Nav */}
        <nav className="min-h-0 flex-1 px-3 py-4 space-y-1 overflow-y-auto overscroll-contain">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = page === item.key;
            return (
              <button
                key={item.key}
                onClick={() => navigate(item.key)}
                title={item.label}
                aria-label={item.label}
                aria-current={active ? 'page' : undefined}
                className={`relative w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all ${sidebarCollapsed ? 'lg:justify-center lg:px-0' : ''} ${
                  active
                    ? 'bg-slate-800 dark:bg-slate-700 text-white shadow-sm'
                    : 'text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-700'
                }`}
              >
                <Icon className="w-5 h-5 shrink-0" />
                <span className={sidebarCollapsed ? 'lg:hidden' : ''}>{item.label}</span>
                {item.key === 'dashboard' && canSeeDashboardAlerts && alertCount > 0 && (
                  <span className={`mr-auto flex items-center gap-1 text-xs font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 ${sidebarCollapsed ? 'lg:absolute lg:top-0 lg:left-0 lg:mr-0 lg:px-1 lg:text-[10px]' : ''}`}>
                    <AlertTriangle className={`w-3 h-3 ${sidebarCollapsed ? 'lg:hidden' : ''}`} />
                    {alertCount}
                  </span>
                )}
              </button>
            );
          })}

          {visibleAdminNav.length > 0 && (
            <>
              <div className={`pt-4 pb-2 px-3 ${sidebarCollapsed ? 'lg:border-t lg:border-gray-100 lg:dark:border-slate-700 lg:mt-3 lg:pt-2 lg:pb-0' : ''}`}>
                <span className={`text-xs font-semibold text-gray-400 dark:text-slate-500 uppercase ${sidebarCollapsed ? 'lg:hidden' : ''}`}>الإدارة</span>
              </div>
              {visibleAdminNav.map((item) => {
                const Icon = item.icon;
                const active = page === item.key;
                return (
                  <button
                    key={item.key}
                    onClick={() => navigate(item.key)}
                    title={item.label}
                    aria-label={item.label}
                    aria-current={active ? 'page' : undefined}
                    className={`relative w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all ${sidebarCollapsed ? 'lg:justify-center lg:px-0' : ''} ${
                      active
                        ? 'bg-slate-800 dark:bg-slate-700 text-white shadow-sm'
                        : 'text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-700'
                    }`}
                  >
                    <Icon className="w-5 h-5 shrink-0" />
                    <span className={sidebarCollapsed ? 'lg:hidden' : ''}>{item.label}</span>
                  </button>
                );
              })}
            </>
          )}
        </nav>

        {/* User info + logout */}
        <div className={`px-4 py-3 border-t border-gray-100 dark:border-slate-700 space-y-2 ${sidebarCollapsed ? 'lg:px-3' : ''}`}>
          <div title={user.full_name} className={`flex items-center gap-2 px-2 ${sidebarCollapsed ? 'lg:justify-center lg:px-0' : ''}`}>
            <div className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-700 flex items-center justify-center">
              {user.role === 'admin' ? <Shield className="w-4 h-4 text-slate-600 dark:text-slate-300" /> : <Users className="w-4 h-4 text-slate-600 dark:text-slate-300" />}
            </div>
            <div className={`min-w-0 flex-1 ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
              <p className="text-sm font-medium text-gray-700 dark:text-slate-200 truncate">{user.full_name}</p>
              <p className="text-xs text-gray-400 dark:text-slate-500">{user.role === 'admin' ? 'مدير النظام' : 'مستخدم'}</p>
            </div>
          </div>
          <button
            onClick={() => { setPage(null); setStatementDeptId(''); setSidebarOpen(false); setAlertCount(0); currentUserId.current = undefined; setOpenedVoucher(null); setEditingVoucher(null); logout(); }}
            title="تسجيل الخروج"
            aria-label="تسجيل الخروج"
            className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors ${sidebarCollapsed ? 'lg:justify-center lg:px-0' : ''}`}
          >
            <LogOut className="w-4 h-4" />
            <span className={sidebarCollapsed ? 'lg:hidden' : ''}>تسجيل الخروج</span>
          </button>
        </div>
      </aside>

      {/* Overlay for mobile */}
      {sidebarOpen && (
        <div className="fixed inset-0 bg-black/30 z-20 lg:hidden print:hidden" onClick={() => setSidebarOpen(false)} />
      )}

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top bar */}
        <header className="dalalek-topbar bg-white dark:bg-slate-800 border-b border-gray-100 dark:border-slate-700 px-4 lg:px-6 py-3 flex items-center justify-between gap-2 sm:gap-4 sticky top-0 z-10 print:hidden">
          <button type="button" aria-label={sidebarOpen ? 'إغلاق القائمة' : 'فتح القائمة'} aria-expanded={sidebarOpen} aria-controls="dalalek-sidebar" onClick={() => setSidebarOpen(!sidebarOpen)} className="lg:hidden p-2 text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg">
            {sidebarOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <button type="button" onClick={() => setSidebarCollapsed(value => !value)}
            title={sidebarCollapsed ? 'توسيع القائمة الجانبية' : 'طي القائمة الجانبية'}
            aria-label={sidebarCollapsed ? 'توسيع القائمة الجانبية' : 'طي القائمة الجانبية'}
            aria-expanded={!sidebarCollapsed} aria-controls="dalalek-sidebar"
            className="hidden lg:inline-flex shrink-0 items-center justify-center p-2 rounded-lg text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-700 transition-colors">
            {sidebarCollapsed ? <PanelRightOpen className="w-5 h-5" /> : <PanelRightClose className="w-5 h-5" />}
          </button>
          <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-slate-400">
            <span className="dalalek-page-label hidden sm:inline text-gray-500 dark:text-slate-300">الصفحة الحالية:</span>
            <span className="font-medium text-gray-700 dark:text-slate-200">{currentPageLabel}</span>
          </div>
          <GlobalSearch onNavigate={navigate} onOpenVoucher={openVoucher} />
          <NotificationCenter key={user.id + ':' + canSeeDashboardAlerts} canSeeStock={canSeeDashboardAlerts} onStockCount={setAlertCount} onOpenBalances={() => navigate('balances')} />
          <button
            onClick={toggle}
            className="p-2 text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition-colors"
            title={theme === 'light' ? 'المظهر الداكن' : 'المظهر الفاتح'}
          >
            {theme === 'light' ? <Moon className="w-5 h-5" /> : <Sun className="w-5 h-5" />}
          </button>
        </header>

        {/* Page content */}
        <main className="flex-1 p-4 lg:p-6 overflow-x-hidden">
          {!page && <p role="status" className="p-5 text-slate-700 dark:text-slate-200">لا توجد صفحات مسموحة لهذا الحساب. تواصل مع مدير النظام لطلب الصلاحيات.</p>}
          {page === 'dashboard' && <Dashboard onNavigate={navigate} canNavigate={canNavigate} />}
          {page === 'items' && <ItemsPage onOpenMovements={canNavigate('item-movements') ? itemId => {
            navigate('item-movements');
            setMovementItemId(itemId);
          } : undefined} />}
          {page === 'warehouses' && <WarehousesPage />}
          {page === 'departments' && <DepartmentsPage onOpenStatement={openStatement} />}
          {page === 'transactions' && <TransactionsPage />}
          {page === 'balances' && <BalancesPage />}
          {page === 'item-movements' && <ItemMovementsPage key={movementRevision} initialItemId={movementItemId} onOpenVoucher={openVoucher} />}
          {page === 'inventory-count' && <AdvancedInventoryPage onOpenVoucher={openVoucher} />}
          {page === 'voucher-numbering' && <VoucherNumberingPage />}
          {page === 'dept-statement' && (
            <DepartmentStatementPage
              departmentId={statementDeptId}
              departmentName={statementDeptName}
              onBack={() => navigate('departments')}
            />
          )}
          {page === 'users' && <UsersPage />}
          {page === 'audit-log' && <AuditLogPage onOpenVoucher={openVoucher} />}
        </main>
      </div>
      {openedVoucher && canOpenVoucher(openedVoucher) && <VoucherDetailModal voucher={openedVoucher} onClose={() => setOpenedVoucher(null)} onChanged={onVoucherChanged} onEdit={beginEdit} />}
      {editingVoucher && canEditVoucher(editingVoucher.voucher) && <VoucherFormModal {...editingVoucher} onClose={() => setEditingVoucher(null)} onSaved={onVoucherChanged} />}
      <PrintPageChrome />
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <ToastProvider>
          <AppContent />
        </ToastProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
