import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { AuthProvider, useAuth } from './context/AuthContext';
import Layout from './components/Layout';
import Login from './pages/Login';
import ForceChangePassword from './pages/ForceChangePassword';
import POS from './pages/POS';
import Products from './pages/Products';
import Purchases from './pages/Purchases';
import Settings from './pages/Settings';
import WhatsApp from './pages/WhatsApp';
import SalesHistory from './pages/SalesHistory';
import SalesReturns from './pages/SalesReturns';
import Customers from './pages/Customers';
import Employees from './pages/Employees';
import Dashboard from './pages/Dashboard';
import Expenses from './pages/Expenses';
import Reports from './pages/Reports';

function PlaceholderPage({ title }) {
  return (
    <div className="card">
      <h2>{title}</h2>
      <p className="text-muted">Ready for implementation in the upcoming phase.</p>
    </div>
  );
}

function ProtectedRoutes() {
  const { user, config, loading } = useAuth();

  if (loading) {
    return (
      <div className="login-page">
        <div className="card">Loading Beauty &amp; More...</div>
      </div>
    );
  }

  if (!user) {
    return <Login />;
  }

  if (user.must_change_password) {
    return <ForceChangePassword />;
  }

  const isAdmin = user.role === 'admin';

  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Navigate to="/pos" replace />} />
        <Route path="/pos" element={<POS />} />
        {(isAdmin || config?.staff_can_view_inventory !== false) && (
          <Route path="/products" element={<Products />} />
        )}
        <Route path="/whatsapp" element={<WhatsApp />} />
        <Route
          path="/returns"
          element={
            isAdmin || config?.allow_staff_returns_with_admin_pin ? (
              <SalesReturns />
            ) : (
              <Navigate to="/pos" replace />
            )
          }
        />

        {isAdmin ? (
          <>
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/purchases" element={<Purchases />} />
            <Route path="/sales" element={<SalesHistory />} />
            <Route path="/customers" element={<Customers />} />
            <Route path="/employees" element={<Employees />} />
            <Route path="/expenses" element={<Expenses />} />
            <Route path="/reports" element={<Reports />} />
            <Route path="/settings" element={<Settings />} />
          </>
        ) : null}

        <Route path="*" element={<Navigate to="/pos" replace />} />
      </Routes>
    </Layout>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ProtectedRoutes />
        <Toaster position="top-right" />
      </AuthProvider>
    </BrowserRouter>
  );
}
