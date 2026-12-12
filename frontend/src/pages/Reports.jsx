import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Download, FileText } from 'lucide-react';
import api from '../api/client';

const REPORT_TYPES = [
  { id: 'sales', label: 'Sales Report' },
  { id: 'gst', label: 'GST (CGST/SGST/IGST)' },
  { id: 'pnl', label: 'Profit & Loss' },
  { id: 'balance-sheet', label: 'Balance Sheet (Income & Expenses)' },
  { id: 'inventory', label: 'Stock Valuation (Size/Colour)' },
  { id: 'product-sales', label: 'Product-Wise Sales' },
  { id: 'size-sales', label: 'Size-Wise Sales' },
  { id: 'employee-sales', label: 'Employee-Wise Sales' },
  { id: 'low-stock', label: 'Low Stock Variants' },
  { id: 'day-end', label: 'Day-End Cash Summary' },
  { id: 'customer-credits', label: 'Customer Store Credits' },
];

export default function Reports() {
  const [reportType, setReportType] = useState('sales');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [report, setReport] = useState({ title: '', rows: [], summary: {} });
  const [loading, setLoading] = useState(false);

  const loadReport = async () => {
    setLoading(true);
    try {
      const { data } = await api.get(`/reports/${reportType}`, {
        params: { from: from || undefined, to: to || undefined },
      });
      setReport(data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load report');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReport();
  }, [reportType]);

  const downloadExport = async (format) => {
    try {
      const res = await api.get(`/reports/${reportType}`, {
        params: { from: from || undefined, to: to || undefined, format },
        responseType: 'blob',
      });
      const blob = new Blob([res.data]);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${reportType}-report.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error(`Failed to export ${format.toUpperCase()}`);
    }
  };

  const cols = report.rows?.length > 0 ? Object.keys(report.rows[0]) : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="tabs">
        {REPORT_TYPES.map((rt) => (
          <button
            key={rt.id}
            className={`tab-btn ${reportType === rt.id ? 'active' : ''}`}
            onClick={() => setReportType(rt.id)}
          >
            {rt.label}
          </button>
        ))}
      </div>

      <div className="card">
        <div className="flex-between" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div className="flex gap-2" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div className="form-group">
              <label>From Date</label>
              <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="form-group">
              <label>To Date</label>
              <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </div>
            <button className="btn btn-primary" onClick={loadReport}>Apply Filters</button>
          </div>

          <div className="flex gap-2">
            <button className="btn btn-secondary btn-sm" onClick={() => downloadExport('xlsx')}>
              <Download size={14} /> Excel (.xlsx)
            </button>
            <button className="btn btn-secondary btn-sm" onClick={() => downloadExport('csv')}>
              <Download size={14} /> CSV
            </button>
            <button className="btn btn-secondary btn-sm" onClick={() => downloadExport('pdf')}>
              <FileText size={14} /> PDF
            </button>
          </div>
        </div>

        {report.summary && Object.keys(report.summary).length > 0 && (
          <div className="kpi-grid mt-3">
            {Object.entries(report.summary).map(([k, v]) => (
              <div key={k} className="kpi-card" style={{ background: 'var(--soft)' }}>
                <div className="kpi-label" style={{ textTransform: 'capitalize' }}>
                  {k.replace(/_/g, ' ')}
                </div>
                <div className="kpi-value" style={{ fontSize: 19 }}>{String(v)}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <h3>{report.title || 'Report'}</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {cols.map((c) => (
                  <th key={c}>{c.replace(/_/g, ' ')}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td className="text-muted">Loading...</td></tr>
              ) : report.rows?.length === 0 ? (
                <tr><td className="text-muted">No rows found for this report.</td></tr>
              ) : (
                report.rows.map((row, idx) => (
                  <tr key={idx}>
                    {cols.map((c) => (
                      <td key={c}>{String(row[c] ?? '—')}</td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
