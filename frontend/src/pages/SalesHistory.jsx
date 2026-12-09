import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Printer, RefreshCw, Send, Search, ArrowRightLeft, Trash2, RotateCcw } from 'lucide-react';
import api from '../api/client';
import { printPdfBlobInHiddenIframe } from '../components/BarcodeLabelModal';
import AdminDeleteModal from '../components/AdminDeleteModal';

export default function SalesHistory() {
  const [sales, setSales] = useState([]);
  const [loading, setLoading] = useState(true);
  const [viewDeleted, setViewDeleted] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [billType, setBillType] = useState('');
  const [waStatus, setWaStatus] = useState('');

  const loadSales = async () => {
    setLoading(true);
    setSelectedIds([]);
    try {
      const { data } = await api.get('/sales', {
        params: {
          search: search || undefined,
          from: from || undefined,
          to: to || undefined,
          bill_type: billType || undefined,
          whatsapp_status: waStatus || undefined,
          deleted: viewDeleted ? '1' : undefined,
        },
      });
      setSales(data.sales || []);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load sales');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSales();
  }, [billType, waStatus, viewDeleted]);

  const toggleAll = (checked) => {
    setSelectedIds(checked ? sales.map((s) => s.id) : []);
  };
  const toggleOne = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const openDelete = (itemsToDelete, mode = 'delete') => {
    const hasGstWarning = itemsToDelete.some((s) => s.bill_type === 'gst');
    setDeleteTarget({
      mode,
      entityType: 'sale',
      ids: itemsToDelete.map((s) => s.id),
      label: itemsToDelete.length === 1 ? itemsToDelete[0].invoice_no : `${itemsToDelete.length} bills`,
      hasGstWarning,
      allowForce: true,
    });
  };

  const handleRestore = async (ids) => {
    try {
      await api.post('/trash/restore', { entityType: 'sale', ids });
      toast.success(`Restored ${ids.length} bill(s) & stock`);
      loadSales();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Restore failed');
    }
  };

  const handlePrintAgain = async (sale) => {
    try {
      const res = await api.get(`/sales/${sale.id}/invoice-pdf`, { responseType: 'blob' });
      printPdfBlobInHiddenIframe(new Blob([res.data], { type: 'application/pdf' }));
    } catch {
      toast.error('Failed to print bill');
    }
  };

  const handleResendWhatsApp = async (sale, askDifferentNumber = false) => {
    let phone = null;
    if (askDifferentNumber) {
      phone = window.prompt('Enter WhatsApp mobile number:', sale.customer_phone || '');
      if (!phone) return;
    }
    try {
      await api.post(`/sales/${sale.id}/resend-whatsapp`, { phone });
      toast.success(`Invoice sent on WhatsApp for ${sale.invoice_no}`);
      loadSales();
    } catch (err) {
      toast.error(err.response?.data?.error || 'WhatsApp send failed');
      loadSales();
    }
  };

  const handleRetryAllFailed = async () => {
    try {
      const { data } = await api.post('/sales/retry-failed-whatsapp');
      const sentCount = (data.results || []).filter((r) => r.ok).length;
      toast.success(`Retried ${(data.results || []).length} failed bills (${sentCount} sent)`);
      loadSales();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Retry failed');
    }
  };

  const handleConvertToGst = async (sale) => {
    if (!window.confirm(`Convert Estimate ${sale.invoice_no} to a GST Retail Invoice?`)) return;
    try {
      await api.post(`/sales/${sale.id}/convert-to-gst`);
      toast.success(`${sale.invoice_no} converted to GST bill`);
      loadSales();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Conversion failed');
    }
  };

  const waBadge = (status, err) => {
    if (status === 'sent') return <span className="badge badge-success">Sent</span>;
    if (status === 'failed')
      return (
        <span className="badge badge-danger" title={err || ''}>
          Failed
        </span>
      );
    if (status === 'pending') return <span className="badge badge-info">Pending</span>;
    return <span className="badge badge-brown">N/A</span>;
  };

  const failedCount = sales.filter((s) => s.whatsapp_status === 'failed').length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="tabs">
        <button className={`tab-btn ${!viewDeleted ? 'active' : ''}`} onClick={() => setViewDeleted(false)}>
          Sales History
        </button>
        <button className={`tab-btn ${viewDeleted ? 'active' : ''}`} onClick={() => setViewDeleted(true)}>
          Deleted Items
        </button>
      </div>

      <div className="card">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadSales();
          }}
          className="flex gap-2"
          style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}
        >
          <div className="form-group" style={{ flex: 1, minWidth: 200 }}>
            <label>Search</label>
            <input
              className="input"
              placeholder="Invoice no, customer name, phone..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label>From</label>
            <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="form-group">
            <label>To</label>
            <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <div className="form-group">
            <label>Type</label>
            <select className="select" value={billType} onChange={(e) => setBillType(e.target.value)}>
              <option value="">All</option>
              <option value="gst">GST Bills</option>
              <option value="estimate">Estimated</option>
            </select>
          </div>
          {!viewDeleted && (
            <div className="form-group">
              <label>WhatsApp</label>
              <select className="select" value={waStatus} onChange={(e) => setWaStatus(e.target.value)}>
                <option value="">All</option>
                <option value="sent">Sent</option>
                <option value="failed">Failed</option>
                <option value="pending">Pending</option>
                <option value="not_applicable">N/A</option>
              </select>
            </div>
          )}
          <button type="submit" className="btn btn-primary">
            <Search size={14} /> Filter
          </button>
          {!viewDeleted && failedCount > 0 && (
            <button type="button" className="btn btn-danger" onClick={handleRetryAllFailed}>
              <RefreshCw size={14} /> Retry All Failed ({failedCount})
            </button>
          )}
        </form>
      </div>

      <div className="card">
        {selectedIds.length > 0 && (
          <div className="banner-info flex-between mb-3">
            <strong>{selectedIds.length} bill(s) selected</strong>
            <div className="flex gap-2">
              {!viewDeleted ? (
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => openDelete(sales.filter((s) => selectedIds.includes(s.id)), 'delete')}
                >
                  <Trash2 size={13} /> Delete Selected
                </button>
              ) : (
                <>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => handleRestore(selectedIds)}>
                    <RotateCcw size={13} /> Restore Selected
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => openDelete(sales.filter((s) => selectedIds.includes(s.id)), 'purge')}
                  >
                    <Trash2 size={13} /> Delete Permanently
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 32 }}>
                  <input
                    type="checkbox"
                    checked={sales.length > 0 && selectedIds.length === sales.length}
                    onChange={(e) => toggleAll(e.target.checked)}
                  />
                </th>
                <th>Invoice No</th>
                <th>Date</th>
                <th>Customer</th>
                <th>Type</th>
                <th>Total / Paid</th>
                <th>Payment</th>
                <th>WhatsApp</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={9} className="text-muted">Loading sales...</td>
                </tr>
              ) : sales.length === 0 ? (
                <tr>
                  <td colSpan={9} className="text-muted">
                    {viewDeleted ? 'No deleted sales.' : 'No sales found.'}
                  </td>
                </tr>
              ) : (
                sales.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(s.id)}
                        onChange={() => toggleOne(s.id)}
                      />
                    </td>
                    <td><code>{s.invoice_no}</code></td>
                    <td style={{ fontSize: 12 }}>{s.created_at}</td>
                    <td>
                      <div>{s.customer_name || 'Walk-in'}</div>
                      <div className="text-muted" style={{ fontSize: 12 }}>{s.customer_phone || '—'}</div>
                    </td>
                    <td>
                      <span className={`badge ${s.bill_type === 'gst' ? 'badge-brown' : 'badge-warning'}`}>
                        {s.bill_type.toUpperCase()}
                      </span>
                    </td>
                    <td>
                      <strong>₹{Number(s.grand_total).toFixed(2)}</strong>
                      <div className="text-muted" style={{ fontSize: 11.5 }}>
                        Paid: ₹{Number(s.net_paid).toFixed(2)}
                      </div>
                    </td>
                    <td style={{ textTransform: 'uppercase', fontSize: 12 }}>{s.payment_mode}</td>
                    <td>{waBadge(s.whatsapp_status, s.whatsapp_error)}</td>
                    <td>
                      {!viewDeleted ? (
                        <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
                          <button className="btn btn-secondary btn-sm" onClick={() => handlePrintAgain(s)}>
                            <Printer size={13} /> Print
                          </button>
                          {s.customer_phone && (
                            <button className="btn btn-secondary btn-sm" onClick={() => handleResendWhatsApp(s, false)}>
                              <Send size={13} /> Resend
                            </button>
                          )}
                          <button className="btn btn-secondary btn-sm" onClick={() => handleResendWhatsApp(s, true)}>
                            Send to Other #
                          </button>
                          {s.bill_type === 'estimate' && (
                            <button className="btn btn-secondary btn-sm" onClick={() => handleConvertToGst(s)}>
                              <ArrowRightLeft size={13} /> To GST
                            </button>
                          )}
                          <button className="btn btn-danger btn-sm" onClick={() => openDelete([s], 'delete')} title="Delete Sale">
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ) : (
                        <div className="flex gap-2">
                          <button className="btn btn-primary btn-sm" onClick={() => handleRestore([s.id])}>
                            <RotateCcw size={13} /> Restore
                          </button>
                          <button className="btn btn-danger btn-sm" onClick={() => openDelete([s], 'purge')}>
                            <Trash2 size={13} /> Purge
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <AdminDeleteModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDone={() => {
          setDeleteTarget(null);
          loadSales();
        }}
      />
    </div>
  );
}
