import React from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  ShoppingBag,
  LayoutDashboard,
  Package,
  Truck,
  Receipt,
  RotateCcw,
  Users,
  UserCheck,
  BarChart3,
  Wallet,
  Settings,
  MessageCircle,
  Lock,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export default function Layout({ children }) {
  const { user, config, lockSession } = useAuth();
  const location = useLocation();
  const isAdmin = user?.role === 'admin';

  const adminNav = [
    { to: '/pos', label: 'POS Billing', icon: ShoppingBag },
    { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/products', label: 'Products & Stock', icon: Package },
    { to: '/purchases', label: 'Purchases', icon: Truck },
    { to: '/sales', label: 'Sales History', icon: Receipt },
    { to: '/returns', label: 'Returns / Exchange', icon: RotateCcw },
    { to: '/customers', label: 'Customers', icon: Users },
    { to: '/employees', label: 'Employees', icon: UserCheck },
    { to: '/expenses', label: 'Expenses', icon: Wallet },
    { to: '/reports', label: 'Reports', icon: BarChart3 },
    { to: '/whatsapp', label: 'WhatsApp', icon: MessageCircle },
    { to: '/settings', label: 'Settings', icon: Settings },
  ];

  // Staff sees POS, Inventory (when permitted), and WhatsApp Connection
  const staffNav = [{ to: '/pos', label: 'POS Billing', icon: ShoppingBag }];
  if (config?.staff_can_view_inventory !== false) {
    staffNav.push({ to: '/products', label: 'Inventory', icon: Package });
  }
  staffNav.push({ to: '/whatsapp', label: 'WhatsApp', icon: MessageCircle });

  const navItems = isAdmin ? adminNav : staffNav;
  const activeItem = navItems.find((item) => location.pathname.startsWith(item.to));

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <h1>{config?.shop_name || 'BEAUTY & MORE'}</h1>
          <small>{isAdmin ? 'Admin Portal' : 'Staff POS'}</small>
        </div>

        <nav className="sidebar-nav">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
              >
                <Icon size={18} />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => lockSession('Session locked')}
            style={{ width: '100%' }}
          >
            <Lock size={15} />
            <span>{isAdmin ? 'Lock Admin' : 'Lock / Logout'}</span>
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <h2 className="topbar-title">{activeItem?.label || 'Beauty & More'}</h2>
          <div className="topbar-actions">
            <span className="badge badge-brown">
              {user?.full_name} ({user?.role})
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => lockSession('Session locked')}
            >
              <Lock size={14} />
              <span>{isAdmin ? 'Lock Admin' : 'Lock'}</span>
            </button>
          </div>
        </header>

        <main className="page-content">{children}</main>
      </div>
    </div>
  );
}
