import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Search, Eye, Trash2, RotateCcw, X } from 'lucide-react';
import api from '../api/client';
import AdminDeleteModal from '../components/AdminDeleteModal';

export default function Customers() {
  const [customers, setCustomers] = useState([]);
  const [viewDeleted, setViewDeleted] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);

  const loadCustomers = async (q = search) => {
    setLoading(true);
    setSelectedIds([]);
    try {
      const { data } = await api.get('/customers', {
        params: { q: q || undefined, deleted: viewDeleted ? '1' : undefined },
      });
      setCustomers(data.customers || []);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load customers');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCustomers();
  }, [viewDeleted]);

  const toggleAll = (checked) => setSelectedIds(checked ? customers.map((c) => c.id) : []);
  const toggleOne = (id) =>
    setSelectedIds((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const handleRestore = async (ids) => {
    try {
      await api.post('/trash/restore', { entityType: 'customer', ids });
      toast.success(`Restored ${ids.length} customer(s)`);
      loadCustomers();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Restore failed');
    }
  };

  const openDetail = async (c) => {
    try {
      const { data } = await api.get(`/customers/${c.id}`);
      setDetail(data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load customer detail');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="tabs">
        <button className={`tab-btn ${!viewDeleted ? 'active' : ''}`} onClick={() => setViewDeleted(false)}>
          Customers
        </button>
        <button className={`tab-btn ${viewDeleted ? 'active' : ''}`} onClick={() => setViewDeleted(true)}>
          Deleted Items
        </button>
      </div>

      <div className="card">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadCustomers();
          }}
          className="flex gap-2"
        >
          <input
            className="input"
            placeholder="Search customer by name or phone..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button type="submit" className="btn btn-primary">
            <Search size={14} /> Search
          </button>
        </form>
      </div>

      <div className="card">
        {selectedIds.length > 0 && (
          <div className="banner-info flex-between mb-3">
            <strong>{selectedIds.length} customer(s) selected</strong>
            <div className="flex gap-2">
              {!viewDeleted ? (
                <button
                  className="btn btn-danger btn-sm"
                  onClick={() =>
                    setDeleteTarget({
                      mode: 'delete',
                      entityType: 'customer',
                      ids: selectedIds,
                      label: `${selectedIds.length} customers`,
                      allowForce: true,
                    })
                  }
                >
                  <Trash2 size={13} /> Delete Selected
                </button>
              ) : (
                <>
                  <button className="btn btn-primary btn-sm" onClick={() => handleRestore(selectedIds)}>
                    <RotateCcw size={13} /> Restore Selected
                  </button>
                  <button
                    className="btn btn-danger btn-sm"
                    onClick={() =>
                      setDeleteTarget({
                        mode: 'purge',
                        entityType: 'customer',
                        ids: selectedIds,
                        label: `${selectedIds.length} customers`,
                      })
                    }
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
                    checked={customers.length > 0 && selectedIds.length === customers.length}
                    onChange={(e) => toggleAll(e.target.checked)}
                  />
                </th>
                <th>Customer</th>
                <th>Phone</th>
                <th>Visits</th>
                <th>Total Spent</th>
                <th>Store Credit</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={7} className="text-muted">Loading...</td></tr>
              ) : customers.length === 0 ? (
                <tr><td colSpan={7} className="text-muted">{viewDeleted ? 'No deleted customers.' : 'No customers yet.'}</td></tr>
              ) : (
                customers.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <input type="checkbox" checked={selectedIds.includes(c.id)} onChange={() => toggleOne(c.id)} />
                    </td>
                    <td><strong>{c.name || 'Customer'}</strong></td>
                    <td>{c.phone}</td>
                    <td>{c.visit_count}</td>
                    <td>₹{Number(c.total_spent || 0).toFixed(2)}</td>
                    <td>
                      <span className={`badge ${Number(c.effective_credit_balance) > 0 ? 'badge-success' : 'badge-brown'}`}>
                        ₹{Number(c.effective_credit_balance || 0).toFixed(2)}
                      </span>
                    </td>
                    <td>
                      <div className="flex gap-2">
                        {!viewDeleted ? (
                          <>
                            <button className="btn btn-secondary btn-sm" onClick={() => openDetail(c)}>
                              <Eye size={13} /> History
                            </button>
                            <button
                              className="btn btn-danger btn-sm"
                              onClick={() =>
                                setDeleteTarget({
                                  mode: 'delete',
                                  entityType: 'customer',
                                  ids: [c.id],
                                  label: c.name || c.phone,
                                  allowForce: true,
                                })
                              }
                            >
                              <Trash2 size={13} />
                            </button>
                          </>
                        ) : (
                          <>
                            <button className="btn btn-primary btn-sm" onClick={() => handleRestore([c.id])}>
                              <RotateCcw size={13} /> Restore
                            </button>
                            <button
                              className="btn btn-danger btn-sm"
                              onClick={() =>
                                setDeleteTarget({
                                  mode: 'purge',
                                  entityType: 'customer',
                                  ids: [c.id],
                                  label: c.name || c.phone,
                                })
                              }
                            >
                              <Trash2 size={13} /> Purge
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {detail && (
        <div className="modal-backdrop">
          <div className="modal modal-lg">
            <div className="modal-header">
              <h3>{detail.customer.name} ({detail.customer.phone})</h3>
              <button className="btn btn-ghost btn-sm" onClick={() => setDetail(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="kpi-grid">
                <div className="kpi-card">
                  <div className="kpi-label">Store Credit Balance</div>
                  <div className="kpi-value">₹{Number(detail.customer.credit_balance).toFixed(2)}</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Total Spent</div>
                  <div className="kpi-value">₹{Number(detail.customer.total_spent).toFixed(2)}</div>
                </div>
              </div>

              <h4>Purchase History</h4>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Invoice</th>
                      <th>Date</th>
                      <th>Type</th>
                      <th>Grand Total</th>
                      <th>Net Paid</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.sales.map((s) => (
                      <tr key={s.id}>
                        <td><code>{s.invoice_no}</code></td>
                        <td>{s.created_at}</td>
                        <td>{s.bill_type}</td>
                        <td>₹{Number(s.grand_total).toFixed(2)}</td>
                        <td>₹{Number(s.net_paid).toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <h4>Store Credit Audit Ledger</h4>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Entry</th>
                      <th>Change</th>
                      <th>Balance After</th>
                      <th>Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.creditLedger.map((l) => (
                      <tr key={l.id}>
                        <td>{l.created_at}</td>
                        <td><span className="badge badge-brown">{l.entry_type}</span></td>
                        <td>{l.change_amount > 0 ? `+₹${l.change_amount}` : `₹${l.change_amount}`}</td>
                        <td>₹{Number(l.balance_after).toFixed(2)}</td>
                        <td>{l.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      <AdminDeleteModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDone={() => {
          setDeleteTarget(null);
          loadCustomers();
        }}
      />
    </div>
  );
}
