import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Download, Eye, Plus, Search, Trash2, RotateCcw, X } from 'lucide-react';
import api from '../api/client';
import AdminDeleteModal from '../components/AdminDeleteModal';

export default function Purchases() {
  const navigate = useNavigate();
  const [subTab, setSubTab] = useState('ledger'); // 'ledger' | 'suppliers'
  const [viewDeleted, setViewDeleted] = useState(false);

  const [purchases, setPurchases] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [supplierFilter, setSupplierFilter] = useState('');
  const [billTypeFilter, setBillTypeFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [viewModal, setViewModal] = useState(null);

  const [newSup, setNewSup] = useState({ name: '', phone: '', gstin: '', address: '' });

  const loadData = async () => {
    setLoading(true);
    setSelectedIds([]);
    try {
      if (subTab === 'suppliers') {
        const { data } = await api.get('/purchases/suppliers', {
          params: { q: supplierFilter || undefined, deleted: viewDeleted ? '1' : undefined },
        });
        setSuppliers(data.suppliers || []);
      } else {
        const { data } = await api.get('/purchases', {
          params: {
            from: from || undefined,
            to: to || undefined,
            supplier_name: supplierFilter || undefined,
            bill_type: billTypeFilter || undefined,
            deleted: viewDeleted ? '1' : undefined,
          },
        });
        setPurchases(data.purchases || []);
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [billTypeFilter, subTab, viewDeleted]);

  const activeRows = subTab === 'suppliers' ? suppliers : purchases;
  const activeEntity = subTab === 'suppliers' ? 'supplier' : 'purchase';

  const toggleAll = (checked) => setSelectedIds(checked ? activeRows.map((r) => r.id) : []);
  const toggleOne = (id) =>
    setSelectedIds((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const openDelete = (ids, mode = 'delete') => {
    setDeleteTarget({
      mode,
      entityType: activeEntity,
      ids,
      label: ids.length === 1 ? `${activeEntity} #${ids[0]}` : `${ids.length} ${activeEntity}s`,
      allowForce: activeEntity === 'purchase',
    });
  };

  const handleRestore = async (ids) => {
    try {
      await api.post('/trash/restore', { entityType: activeEntity, ids });
      toast.success(`Restored ${ids.length} record(s)`);
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Restore failed');
    }
  };

  const handleCreateSupplier = async (e) => {
    e.preventDefault();
    if (!newSup.name.trim()) return;
    try {
      await api.post('/purchases/suppliers', newSup);
      toast.success('Supplier created');
      setNewSup({ name: '', phone: '', gstin: '', address: '' });
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not create supplier');
    }
  };

  const exportLedger = async (format) => {
    try {
      const res = await api.get('/purchases/export', {
        params: {
          from: from || undefined,
          to: to || undefined,
          supplier_name: supplierFilter || undefined,
          bill_type: billTypeFilter || undefined,
          format,
        },
        responseType: 'blob',
      });
      const url = URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.download = `purchases-ledger.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error('Export failed');
    }
  };

  const openDetails = async (id) => {
    try {
      const { data } = await api.get(`/purchases/${id}`);
      setViewModal(data);
    } catch {
      toast.error('Failed to load purchase items');
    }
  };

  const totalPurchaseVal = purchases.reduce((s, p) => s + Number(p.total_amount || 0), 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="flex-between" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div className="tabs">
          <button
            className={`tab-btn ${subTab === 'ledger' && !viewDeleted ? 'active' : ''}`}
            onClick={() => { setSubTab('ledger'); setViewDeleted(false); }}
          >
            Purchase Ledger
          </button>
          <button
            className={`tab-btn ${subTab === 'ledger' && viewDeleted ? 'active' : ''}`}
            onClick={() => { setSubTab('ledger'); setViewDeleted(true); }}
          >
            Deleted Purchases
          </button>
          <button
            className={`tab-btn ${subTab === 'suppliers' && !viewDeleted ? 'active' : ''}`}
            onClick={() => { setSubTab('suppliers'); setViewDeleted(false); }}
          >
            Suppliers
          </button>
          <button
            className={`tab-btn ${subTab === 'suppliers' && viewDeleted ? 'active' : ''}`}
            onClick={() => { setSubTab('suppliers'); setViewDeleted(true); }}
          >
            Deleted Suppliers
          </button>
        </div>

        <button type="button" className="btn btn-primary" onClick={() => navigate('/products')}>
          <Plus size={15} /> Add Stock / Purchase in Inventory
        </button>
      </div>

      {subTab === 'ledger' ? (
        <>
          <div className="card">
            <div className="flex-between" style={{ flexWrap: 'wrap', gap: 12 }}>
              <h3 style={{ margin: 0 }}>{viewDeleted ? 'Deleted Purchases' : 'Purchase Ledger'}</h3>
              {!viewDeleted && (
                <div className="flex gap-2">
                  <button type="button" className="btn btn-secondary" onClick={() => exportLedger('xlsx')}>
                    <Download size={15} /> Excel
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={() => exportLedger('csv')}>
                    <Download size={15} /> CSV
                  </button>
                </div>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                loadData();
              }}
              className="form-grid mt-3"
              style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', alignItems: 'end' }}
            >
              <div className="form-group">
                <label>From Date</label>
                <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </div>
              <div className="form-group">
                <label>To Date</label>
                <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </div>
              <div className="form-group">
                <label>Supplier Name</label>
                <input
                  className="input"
                  placeholder="Search supplier..."
                  value={supplierFilter}
                  onChange={(e) => setSupplierFilter(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>Purchase Bill Type</label>
                <select className="select" value={billTypeFilter} onChange={(e) => setBillTypeFilter(e.target.value)}>
                  <option value="">All Types</option>
                  <option value="gst">GST Purchase</option>
                  <option value="estimate">Estimated Purchase</option>
                </select>
              </div>
              <div className="form-group">
                <button type="submit" className="btn btn-primary">
                  <Search size={14} /> Apply Filters
                </button>
              </div>
            </form>
          </div>

          <div className="card">
            {selectedIds.length > 0 && (
              <div className="banner-info flex-between mb-3">
                <strong>{selectedIds.length} purchase(s) selected</strong>
                <div className="flex gap-2">
                  {!viewDeleted ? (
                    <button className="btn btn-danger btn-sm" onClick={() => openDelete(selectedIds, 'delete')}>
                      <Trash2 size={13} /> Delete Selected
                    </button>
                  ) : (
                    <>
                      <button className="btn btn-primary btn-sm" onClick={() => handleRestore(selectedIds)}>
                        <RotateCcw size={13} /> Restore Selected
                      </button>
                      <button className="btn btn-danger btn-sm" onClick={() => openDelete(selectedIds, 'purge')}>
                        <Trash2 size={13} /> Delete Permanently
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            <div className="flex-between mb-2">
              <strong>{purchases.length} purchase bill(s)</strong>
              <strong>Total Value: ₹{totalPurchaseVal.toFixed(2)}</strong>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 32 }}>
                      <input
                        type="checkbox"
                        checked={purchases.length > 0 && selectedIds.length === purchases.length}
                        onChange={(e) => toggleAll(e.target.checked)}
                      />
                    </th>
                    <th>Purchase No</th>
                    <th>Date</th>
                    <th>Supplier</th>
                    <th>Supplier Inv</th>
                    <th>Bill Type</th>
                    <th>Payment</th>
                    <th>Lines / Qty</th>
                    <th>Total Amount</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr><td colSpan={10} className="text-muted">Loading purchase ledger...</td></tr>
                  ) : purchases.length === 0 ? (
                    <tr><td colSpan={10} className="text-muted">No purchases found.</td></tr>
                  ) : (
                    purchases.map((p) => (
                      <tr key={p.id}>
                        <td>
                          <input type="checkbox" checked={selectedIds.includes(p.id)} onChange={() => toggleOne(p.id)} />
                        </td>
                        <td><code>{p.purchase_no}</code></td>
                        <td>{p.purchase_date}</td>
                        <td>
                          <strong>{p.supplier_name}</strong>
                          {p.supplier_phone && <div className="text-muted" style={{ fontSize: 11.5 }}>{p.supplier_phone}</div>}
                        </td>
                        <td>{p.supplier_invoice_no || '—'}</td>
                        <td>
                          <span className={`badge ${p.bill_type === 'estimate' ? 'badge-warning' : 'badge-success'}`}>
                            {(p.bill_type || 'gst').toUpperCase()}
                          </span>
                        </td>
                        <td>
                          <span className="badge badge-brown">
                            {p.payment_status} ({p.payment_mode})
                          </span>
                        </td>
                        <td>{p.item_lines} / {p.total_qty ?? '—'} pcs</td>
                        <td><strong>₹{Number(p.total_amount || 0).toFixed(2)}</strong></td>
                        <td>
                          <div className="flex gap-2">
                            <button className="btn btn-secondary btn-sm" onClick={() => openDetails(p.id)}>
                              <Eye size={13} /> View
                            </button>
                            {!viewDeleted ? (
                              <button className="btn btn-danger btn-sm" onClick={() => openDelete([p.id], 'delete')} title="Delete Purchase">
                                <Trash2 size={13} />
                              </button>
                            ) : (
                              <>
                                <button className="btn btn-primary btn-sm" onClick={() => handleRestore([p.id])}>
                                  <RotateCcw size={13} />
                                </button>
                                <button className="btn btn-danger btn-sm" onClick={() => openDelete([p.id], 'purge')}>
                                  <Trash2 size={13} />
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
        </>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {!viewDeleted && (
            <div className="card">
              <h3>Add Supplier</h3>
              <form onSubmit={handleCreateSupplier} className="form-grid" style={{ alignItems: 'end' }}>
                <div className="form-group">
                  <label>Name *</label>
                  <input className="input" value={newSup.name} onChange={(e) => setNewSup({ ...newSup, name: e.target.value })} required />
                </div>
                <div className="form-group">
                  <label>Phone</label>
                  <input className="input" value={newSup.phone} onChange={(e) => setNewSup({ ...newSup, phone: e.target.value })} />
                </div>
                <div className="form-group">
                  <label>GSTIN</label>
                  <input className="input" value={newSup.gstin} onChange={(e) => setNewSup({ ...newSup, gstin: e.target.value })} />
                </div>
                <div className="form-group">
                  <button type="submit" className="btn btn-primary"><Plus size={14} /> Add Supplier</button>
                </div>
              </form>
            </div>
          )}

          <div className="card">
            {selectedIds.length > 0 && (
              <div className="banner-info flex-between mb-3">
                <strong>{selectedIds.length} supplier(s) selected</strong>
                <div className="flex gap-2">
                  {!viewDeleted ? (
                    <button className="btn btn-danger btn-sm" onClick={() => openDelete(selectedIds, 'delete')}>
                      <Trash2 size={13} /> Delete Selected
                    </button>
                  ) : (
                    <>
                      <button className="btn btn-primary btn-sm" onClick={() => handleRestore(selectedIds)}>
                        <RotateCcw size={13} /> Restore Selected
                      </button>
                      <button className="btn btn-danger btn-sm" onClick={() => openDelete(selectedIds, 'purge')}>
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
                        checked={suppliers.length > 0 && selectedIds.length === suppliers.length}
                        onChange={(e) => toggleAll(e.target.checked)}
                      />
                    </th>
                    <th>Supplier Name</th>
                    <th>Phone</th>
                    <th>GSTIN</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {suppliers.length === 0 ? (
                    <tr><td colSpan={5} className="text-muted">No suppliers found.</td></tr>
                  ) : (
                    suppliers.map((s) => (
                      <tr key={s.id}>
                        <td><input type="checkbox" checked={selectedIds.includes(s.id)} onChange={() => toggleOne(s.id)} /></td>
                        <td><strong>{s.name}</strong></td>
                        <td>{s.phone || '—'}</td>
                        <td>{s.gstin || '—'}</td>
                        <td className="flex gap-2">
                          {!viewDeleted ? (
                            <button className="btn btn-danger btn-sm" onClick={() => openDelete([s.id], 'delete')}>
                              <Trash2 size={13} /> Delete
                            </button>
                          ) : (
                            <>
                              <button className="btn btn-primary btn-sm" onClick={() => handleRestore([s.id])}>
                                <RotateCcw size={13} /> Restore
                              </button>
                              <button className="btn btn-danger btn-sm" onClick={() => openDelete([s.id], 'purge')}>
                                <Trash2 size={13} /> Purge
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {viewModal && (
        <div className="modal-backdrop">
          <div className="modal modal-lg">
            <div className="modal-header">
              <h3>
                {viewModal.purchase.purchase_no} — {viewModal.purchase.supplier_name}
              </h3>
              <button className="btn btn-ghost btn-sm" onClick={() => setViewModal(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="flex-between card-soft" style={{ fontSize: 13 }}>
                <span>Date: <strong>{viewModal.purchase.purchase_date}</strong></span>
                <span>Bill Type: <strong>{viewModal.purchase.bill_type?.toUpperCase()}</strong></span>
                <span>Status: <strong>{viewModal.purchase.payment_status} (Paid ₹{Number(viewModal.purchase.amount_paid || 0).toFixed(2)})</strong></span>
                <span>Total: <strong>₹{Number(viewModal.purchase.total_amount || 0).toFixed(2)}</strong></span>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Barcode / Variant</th>
                      <th>Qty</th>
                      <th>Lot Rem.</th>
                      <th>Unit Cost (Excl GST)</th>
                      <th>Line Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {viewModal.items.map((it) => (
                      <tr key={it.id}>
                        <td>{it.product_name}</td>
                        <td>
                          <code>{it.barcode}</code>{' '}
                          {[it.size, it.colour].filter(Boolean).join(' | ')}
                        </td>
                        <td>{it.qty}</td>
                        <td>{it.lot_remaining}</td>
                        <td>₹{Number(it.unit_cost_excl_gst || it.cost_price || 0).toFixed(2)}</td>
                        <td>₹{Number(it.line_total || 0).toFixed(2)}</td>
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
          loadData();
        }}
      />
    </div>
  );
}
