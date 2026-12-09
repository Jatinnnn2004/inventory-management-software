import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { TrendingUp, ShoppingBag, AlertTriangle, Wallet, RefreshCw } from 'lucide-react';
import api from '../api/client';

export default function Dashboard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.get('/reports/dashboard');
      setData(res.data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  if (loading || !data) {
    return <div className="card">Loading dashboard...</div>;
  }

  const { kpis, paymentSplit, lowStock, topProducts, today } = data;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="flex-between">
        <div>
          <h2 style={{ marginBottom: 2 }}>Shop Overview ({today})</h2>
          <p className="text-muted" style={{ margin: 0 }}>
            Real-time snapshot of today&apos;s billing, profit, payment split, and low stock alerts.
          </p>
        </div>
        <button className="btn btn-secondary" onClick={load}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label"><ShoppingBag size={13} /> Today&apos;s Net Sales ({kpis.bills} bills)</div>
          <div className="kpi-value">₹{Number(kpis.net_sales || 0).toFixed(2)}</div>
          <div className="text-muted" style={{ fontSize: 12 }}>
            Gross ₹{Number(kpis.gross_sales).toFixed(0)} | Returns ₹{Number(kpis.returns).toFixed(0)}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label"><TrendingUp size={13} /> Today&apos;s Est. Profit</div>
          <div className="kpi-value" style={{ color: kpis.today_profit >= 0 ? 'var(--success)' : 'var(--danger)' }}>
            ₹{Number(kpis.today_profit || 0).toFixed(2)}
          </div>
          <div className="text-muted" style={{ fontSize: 12 }}>Excl. GST, after returns</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label"><Wallet size={13} /> Payment Mode Split</div>
          <div style={{ marginTop: 8, fontSize: 13.5, display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div>Cash: <strong>₹{Number(paymentSplit.cash).toFixed(0)}</strong></div>
            <div>UPI: <strong>₹{Number(paymentSplit.upi).toFixed(0)}</strong></div>
            <div>Card: <strong>₹{Number(paymentSplit.card).toFixed(0)}</strong></div>
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label"><AlertTriangle size={13} /> Low Stock Variants</div>
          <div className="kpi-value" style={{ color: kpis.low_stock_count > 0 ? 'var(--danger)' : 'var(--success)' }}>
            {kpis.low_stock_count}
          </div>
          <div className="text-muted" style={{ fontSize: 12 }}>At or below alert level</div>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16 }}>
        <div className="card">
          <h3>Top Selling Products</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Qty Sold</th>
                  <th className="text-right">Revenue</th>
                </tr>
              </thead>
              <tbody>
                {topProducts.length === 0 ? (
                  <tr><td colSpan={3} className="text-muted">No sales yet.</td></tr>
                ) : (
                  topProducts.map((p, idx) => (
                    <tr key={idx}>
                      <td>{p.product_name}</td>
                      <td><strong>{p.qty_sold}</strong></td>
                      <td className="text-right">₹{Number(p.revenue || 0).toFixed(2)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <h3>Low Stock Variant Alerts</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Size / Colour</th>
                  <th>Stock</th>
                  <th>Alert</th>
                </tr>
              </thead>
              <tbody>
                {lowStock.length === 0 ? (
                  <tr><td colSpan={4} className="text-muted">All variants are healthy!</td></tr>
                ) : (
                  lowStock.map((v) => (
                    <tr key={v.id}>
                      <td>
                        <div>{v.product_name}</div>
                        <div className="text-muted" style={{ fontSize: 11 }}>{v.type_name}</div>
                      </td>
                      <td>{[v.size, v.colour].filter(Boolean).join(' | ') || v.barcode}</td>
                      <td><span className="badge badge-danger">{v.stock_qty}</span></td>
                      <td>{v.low_stock_alert}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
