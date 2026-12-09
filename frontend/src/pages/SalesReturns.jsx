import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  RotateCcw,
  Plus,
  Trash2,
  Search,
  Printer,
  Send,
  AlertTriangle,
  X,
} from 'lucide-react';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import { printPdfBlobInHiddenIframe } from '../components/BarcodeLabelModal';
import AdminDeleteModal from '../components/AdminDeleteModal';

function round2(v) {
  return Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
}

export default function SalesReturns() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const isAdmin = user?.role === 'admin';

  const [returns, setReturns] = useState([]);
  const [viewDeleted, setViewDeleted] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [trashTarget, setTrashTarget] = useState(null);
  const [loading, setLoading] = useState(true);

  const [showNewModal, setShowNewModal] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [forceDelete, setForceDelete] = useState(false);
  const [adminPasswordForDelete, setAdminPasswordForDelete] = useState('');

  // Step 1 & 2 state
  const [saleSearch, setSaleSearch] = useState('');
  const [foundSales, setFoundSales] = useState([]);
  const [selectedSale, setSelectedSale] = useState(null);
  const [saleItems, setSaleItems] = useState([]);
  const [selectedItemId, setSelectedItemId] = useState('');
  const [qty, setQty] = useState('1');
  const [returnType, setReturnType] = useState('usage');
  const [refundMethod, setRefundMethod] = useState('exchange');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [reason, setReason] = useState('');
  const [openPosReplacement, setOpenPosReplacement] = useState(true);
  const [adminOverride, setAdminOverride] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [manualMode, setManualMode] = useState(false);
  const [manualAmount, setManualAmount] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadReturns = async () => {
    setLoading(true);
    setSelectedIds([]);
    try {
      const { data } = await api.get('/sales-returns', {
        params: { deleted: viewDeleted ? '1' : undefined },
      });
      setReturns(data.returns || []);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load returns');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReturns();
  }, [viewDeleted]);

  const toggleAll = (checked) => setSelectedIds(checked ? returns.map((r) => r.id) : []);
  const toggleOne = (id) =>
    setSelectedIds((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const handleRestoreReturns = async (ids) => {
    try {
      await api.post('/trash/restore', { entityType: 'sales_return', ids });
      toast.success(`Restored ${ids.length} return(s)`);
      loadReturns();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Restore failed');
    }
  };

  const searchSales = async (q = saleSearch) => {
    try {
      const { data } = await api.get('/sales/search-for-return', { params: { q } });
      setFoundSales(data.sales || []);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Sale search failed');
    }
  };

  const openNewReturn = () => {
    setSelectedSale(null);
    setSaleItems([]);
    setSelectedItemId('');
    setQty('1');
    setReturnType('usage');
    setRefundMethod('exchange');
    setCustomerPhone('');
    setCustomerName('');
    setReason('');
    setOpenPosReplacement(true);
    setAdminOverride(false);
    setAdminPassword('');
    setManualMode(false);
    setManualAmount('');
    setShowNewModal(true);
    searchSales('');
  };

  const pickSale = async (s) => {
    try {
      const { data } = await api.get(`/sales/${s.id}`);
      setSelectedSale(data.sale);
      setSaleItems(data.items || []);
      const firstAvail = (data.items || []).find((i) => i.qty - i.already_returned_qty > 0);
      setSelectedItemId(firstAvail ? String(firstAvail.id) : '');
      setCustomerPhone(data.sale.customer_phone || '');
      setCustomerName(data.sale.customer_name || '');
      setQty('1');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not load sale items');
    }
  };

  const activeItem = saleItems.find((i) => String(i.id) === String(selectedItemId));
  const maxReturnable = activeItem
    ? Math.max(0, Number(activeItem.qty) - Number(activeItem.already_returned_qty || 0))
    : 0;
  const parsedQty = Math.max(1, parseInt(qty || '1', 10) || 1);

  // Carried discount & exact net paid formula
  const itemPriceBreakdown = (() => {
    if (!selectedSale || !activeItem) {
      return { origMrp: 0, discountCarriedPct: 0, unitPaid: 0, refundTotal: 0 };
    }
    const itemQty = Math.max(1, Number(activeItem.qty || 1));
    const netLine = Number(activeItem.net_line_amount || activeItem.line_total || 0);
    const unitPaid = netLine / itemQty;
    const origMrp = Number(activeItem.mrp || activeItem.unit_price || unitPaid);
    const origLineMrp = origMrp * itemQty;
    const discountCarriedPct =
      origLineMrp > 0 ? Math.max(0, round2(((origLineMrp - netLine) / origLineMrp) * 100)) : 0;
    return {
      origMrp: round2(origMrp),
      discountCarriedPct,
      unitPaid: round2(unitPaid),
      refundTotal: round2(unitPaid * parsedQty),
    };
  })();
  const previewRefund = manualMode ? round2(Number(manualAmount || 0)) : itemPriceBreakdown.refundTotal;

  const effectiveMethod = openPosReplacement ? 'exchange' : refundMethod;
  const isExchangeOnly = activeItem?.return_policy === 'exchange_only' && !adminOverride;

  useEffect(() => {
    if (isExchangeOnly && refundMethod === 'refund') {
      setRefundMethod('exchange');
    }
  }, [isExchangeOnly, refundMethod]);

  const handleSubmitReturn = async (e) => {
    e.preventDefault();
    if (!selectedSale || !activeItem) return toast.error('Select a sale and item');
    if (parsedQty > maxReturnable) {
      return toast.error(`Maximum returnable qty is ${maxReturnable}`);
    }
    if (effectiveMethod === 'exchange' && !customerPhone.trim()) {
      return toast.error('Customer phone is required for exchange credit');
    }

    setSubmitting(true);
    try {
      const { data } = await api.post('/sales-returns', {
        sale_id: selectedSale.id,
        sale_item_id: activeItem.id,
        variant_id: activeItem.variant_id,
        qty: parsedQty,
        return_type: returnType,
        refund_method: effectiveMethod,
        customer_phone: customerPhone.trim(),
        customer_name: customerName.trim(),
        reason: reason.trim(),
        admin_override: adminOverride,
        adminPassword: adminPassword || undefined,
      });

      toast.success(`Return ${data.salesReturn.return_no} recorded!`);
      setShowNewModal(false);
      loadReturns();

      if (openPosReplacement) {
        navigate('/pos', {
          state: {
            prefill: {
              customerName: customerName.trim(),
              customerPhone: customerPhone.trim(),
              fromReturn: true,
              refundAmount: data.salesReturn.refund_amount,
              returnId: data.salesReturn.id,
            },
          },
        });
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not process return');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitManualReturn = async (e) => {
    e.preventDefault();
    const amt = Number(manualAmount || 0);
    if (!amt || amt <= 0) return toast.error('Enter positive refund amount');
    if (!reason.trim()) return toast.error('Reason is required for manual return');
    if (effectiveMethod === 'exchange' && !customerPhone.trim()) {
      return toast.error('Customer phone is required for exchange credit');
    }
    setSubmitting(true);
    try {
      const { data } = await api.post('/sales-returns/manual', {
        qty: parsedQty,
        refund_amount: amt,
        return_type: returnType,
        refund_method: effectiveMethod,
        customer_phone: customerPhone.trim(),
        customer_name: customerName.trim() || 'Customer',
        reason: reason.trim(),
      });
      toast.success(`Manual return ${data.salesReturn.return_no} recorded!`);
      setShowNewModal(false);
      loadReturns();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not record manual return');
    } finally {
      setSubmitting(false);
    }
  };
  const handlePrintSlip = async (ret) => {
    try {
      const res = await api.get(`/sales-returns/${ret.id}/slip-pdf`, { responseType: 'blob' });
      printPdfBlobInHiddenIframe(new Blob([res.data], { type: 'application/pdf' }));
    } catch {
      toast.error('Failed to generate return slip PDF');
    }
  };

  const handleSendWhatsApp = async (ret) => {
    try {
      await api.post(`/sales-returns/${ret.id}/send-whatsapp`);
      toast.success(`Return slip sent on WhatsApp`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'WhatsApp send failed');
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.delete(`/sales-returns/${deleteTarget.id}`, {
        data: {
          force: forceDelete,
          adminPassword: adminPasswordForDelete || undefined,
        },
      });
      toast.success('Return deleted and stock/credit/commission reversed');
      setDeleteTarget(null);
      setForceDelete(false);
      setAdminPasswordForDelete('');
      loadReturns();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Delete failed');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {isAdmin && (
        <div className="tabs">
          <button className={`tab-btn ${!viewDeleted ? 'active' : ''}`} onClick={() => setViewDeleted(false)}>
            Returns &amp; Exchanges
          </button>
          <button className={`tab-btn ${viewDeleted ? 'active' : ''}`} onClick={() => setViewDeleted(true)}>
            Deleted Items
          </button>
        </div>
      )}

      <div className="card flex-between">
        <div>
          <h3 style={{ marginBottom: 4 }}>Sales Returns &amp; Exchanges</h3>
          <p className="text-muted" style={{ margin: 0 }}>
            Process usage or wastage returns, issue store exchange credit, and jump to POS for replacement sizing/colour.
          </p>
        </div>
        {!viewDeleted && (
          <button className="btn btn-primary" onClick={openNewReturn}>
            <Plus size={16} /> New Return
          </button>
        )}
      </div>

      <div className="card">
        {isAdmin && selectedIds.length > 0 && (
          <div className="banner-info flex-between mb-3">
            <strong>{selectedIds.length} return(s) selected</strong>
            <div className="flex gap-2">
              {!viewDeleted ? (
                <button
                  className="btn btn-danger btn-sm"
                  onClick={() =>
                    setTrashTarget({
                      mode: 'delete',
                      entityType: 'sales_return',
                      ids: selectedIds,
                      label: `${selectedIds.length} returns`,
                      allowForce: true,
                    })
                  }
                >
                  <Trash2 size={13} /> Delete Selected
                </button>
              ) : (
                <>
                  <button className="btn btn-primary btn-sm" onClick={() => handleRestoreReturns(selectedIds)}>
                    <RotateCcw size={13} /> Restore Selected
                  </button>
                  <button
                    className="btn btn-danger btn-sm"
                    onClick={() =>
                      setTrashTarget({
                        mode: 'purge',
                        entityType: 'sales_return',
                        ids: selectedIds,
                        label: `${selectedIds.length} returns`,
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
                {isAdmin && (
                  <th style={{ width: 32 }}>
                    <input
                      type="checkbox"
                      checked={returns.length > 0 && selectedIds.length === returns.length}
                      onChange={(e) => toggleAll(e.target.checked)}
                    />
                  </th>
                )}
                <th>Date</th>
                <th>Invoice</th>
                <th>Customer</th>
                <th>Product</th>
                <th>Qty</th>
                <th>Type</th>
                <th>Replacement</th>
                <th>Refund</th>
                <th>Reason</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={10} className="text-muted">Loading returns...</td>
                </tr>
              ) : returns.length === 0 ? (
                <tr>
                  <td colSpan={10} className="text-muted">No returns recorded yet.</td>
                </tr>
              ) : (
                returns.map((r) => (
                  <tr key={r.id}>
                    {isAdmin && (
                      <td>
                        <input type="checkbox" checked={selectedIds.includes(r.id)} onChange={() => toggleOne(r.id)} />
                      </td>
                    )}
                    <td style={{ fontSize: 12 }}>{r.created_at}</td>
                    <td>
                      <code>{r.invoice_no || 'MANUAL'}</code>
                      <div className="text-muted" style={{ fontSize: 11 }}>
                        {r.return_no}
                        {Number(r.discount_carried_pct || 0) > 0 && ` • Disc: ${r.discount_carried_pct}%`}
                      </div>
                    </td>
                    <td>
                      <div>{r.customer_name || 'Walk-in'}</div>
                      <div className="text-muted" style={{ fontSize: 12 }}>{r.customer_phone || '—'}</div>
                    </td>
                    <td>
                      <div>{r.product_name || 'Manual Entry'}</div>
                      {(r.size || r.colour) && (
                        <span className="badge badge-brown">
                          {[r.size, r.colour].filter(Boolean).join(' | ')}
                        </span>
                      )}
                    </td>
                    <td>{r.qty}</td>
                    <td>
                      <span className={`badge ${r.return_type === 'usage' ? 'badge-success' : 'badge-danger'}`}>
                        {r.return_type}
                      </span>
                    </td>
                    <td>
                      {r.replacement_invoice_no ? (
                        <code>{r.replacement_invoice_no}</code>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                    <td>
                      <strong>₹{Number(r.refund_amount).toFixed(2)}</strong>
                      <div className="text-muted" style={{ fontSize: 11 }}>{r.refund_method}</div>
                    </td>
                    <td>{r.reason || '—'}</td>
                    <td>
                      {!viewDeleted ? (
                        <div className="flex gap-2">
                          <button className="btn btn-secondary btn-sm" title="Print Return Slip" onClick={() => handlePrintSlip(r)}>
                            <Printer size={13} />
                          </button>
                          {r.customer_phone && (
                            <button className="btn btn-secondary btn-sm" title="Send WhatsApp Slip" onClick={() => handleSendWhatsApp(r)}>
                              <Send size={13} />
                            </button>
                          )}
                          {isAdmin && (
                            <button
                              className="btn btn-danger btn-sm"
                              title="Delete Return"
                              onClick={() =>
                                setTrashTarget({
                                  mode: 'delete',
                                  entityType: 'sales_return',
                                  ids: [r.id],
                                  label: r.return_no,
                                  allowForce: true,
                                })
                              }
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      ) : (
                        <div className="flex gap-2">
                          <button className="btn btn-primary btn-sm" onClick={() => handleRestoreReturns([r.id])}>
                            <RotateCcw size={13} /> Restore
                          </button>
                          <button
                            className="btn btn-danger btn-sm"
                            onClick={() =>
                              setTrashTarget({
                                mode: 'purge',
                                entityType: 'sales_return',
                                ids: [r.id],
                                label: r.return_no,
                              })
                            }
                          >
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

      {/* New Return Modal */}
      {showNewModal && (
        <div className="modal-backdrop">
          <div className="modal modal-lg">
            <div className="modal-header">
              <h3>New Sales Return / Exchange</h3>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowNewModal(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* Step 1 */}
              {!selectedSale && !manualMode ? (
                <div>
                  <div className="flex-between mb-2">
                    <h4 style={{ margin: 0 }}>Step 1: Search Original Sale (by Phone or Invoice No)</h4>
                    {isAdmin && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setManualMode(true)}
                      >
                        Manual Return (Bill Not Found)
                      </button>
                    )}
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      searchSales();
                    }}
                    className="flex gap-2 mb-3"
                  >
                    <input
                      className="input"
                      placeholder="Search by invoice no (INV-...), customer name or phone..."
                      value={saleSearch}
                      onChange={(e) => setSaleSearch(e.target.value)}
                      autoFocus
                    />
                    <button type="submit" className="btn btn-primary">
                      <Search size={14} /> Search
                    </button>
                  </form>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Invoice</th>
                          <th>Date</th>
                          <th>Customer</th>
                          <th>Total</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {foundSales.map((s) => (
                          <tr key={s.id}>
                            <td><code>{s.invoice_no}</code> ({s.bill_type})</td>
                            <td>{s.created_at}</td>
                            <td>{s.customer_name || 'Walk-in'} {s.customer_phone ? `(${s.customer_phone})` : ''}</td>
                            <td>₹{Number(s.grand_total).toFixed(2)}</td>
                            <td>
                              <button className="btn btn-primary btn-sm" onClick={() => pickSale(s)}>
                                Select
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : !manualMode ? (
                <form id="new-return-form" onSubmit={handleSubmitReturn} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div className="card-soft flex-between">
                    <div>
                      <strong>Invoice: {selectedSale.invoice_no}</strong> ({selectedSale.bill_type.toUpperCase()}) •{' '}
                      {selectedSale.created_at}
                    </div>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedSale(null)}>
                      Change Sale
                    </button>
                  </div>

                  <div className="form-group">
                    <label>Choose Product &amp; Variant</label>
                    <select
                      className="select"
                      value={selectedItemId}
                      onChange={(e) => setSelectedItemId(e.target.value)}
                    >
                      <option value="">-- Select Item --</option>
                      {saleItems.map((it) => {
                        const rem = Number(it.qty) - Number(it.already_returned_qty || 0);
                        const paidPerPc = round2(Number(it.net_line_amount || it.line_total) / it.qty);
                        const vText = [it.size, it.colour].filter(Boolean).join(' ');
                        return (
                          <option key={it.id} value={it.id} disabled={rem <= 0}>
                            {it.product_name} {vText ? `– ${vText}` : ''} – Qty {rem}/{it.qty} – Paid ₹{paidPerPc}/pc
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  {activeItem && (
                    <div className="card-soft" style={{ fontSize: 12.5 }}>
                      <div className="flex gap-2" style={{ alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
                        <span className="badge badge-brown">
                          Policy: {activeItem.return_policy.replace('_', ' ')} (Window: {activeItem.return_window_days} days)
                        </span>
                        <span className="badge badge-warning">
                          Discount carried: {itemPriceBreakdown.discountCarriedPct}%
                        </span>
                        {isAdmin && (
                          <label className="flex gap-2" style={{ alignItems: 'center', fontSize: 12 }}>
                            <input
                              type="checkbox"
                              checked={adminOverride}
                              onChange={(e) => setAdminOverride(e.target.checked)}
                            />
                            Admin Override (ignore window/policy)
                          </label>
                        )}
                      </div>
                      <div className="text-muted">
                        Orig MRP: ₹{itemPriceBreakdown.origMrp.toFixed(2)}/pc → Net Paid: <strong>₹{itemPriceBreakdown.unitPaid.toFixed(2)}/pc</strong>
                      </div>
                    </div>
                  )}

                  <div className="form-grid">
                    <div className="form-group">
                      <label>Return Qty (Max {maxReturnable})</label>
                      <input
                        className="input"
                        type="number"
                        min={1}
                        max={maxReturnable || 1}
                        step={1}
                        value={qty}
                        onChange={(e) => setQty(e.target.value)}
                        required
                      />
                    </div>

                    <div className="form-group">
                      <label>Condition (Usage / Wastage)</label>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className={`btn btn-sm ${returnType === 'usage' ? 'btn-primary' : 'btn-secondary'}`}
                          style={{ flex: 1 }}
                          onClick={() => setReturnType('usage')}
                        >
                          Usage (Restock)
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${returnType === 'wastage' ? 'btn-danger' : 'btn-secondary'}`}
                          style={{ flex: 1 }}
                          onClick={() => setReturnType('wastage')}
                        >
                          Wastage (No Restock)
                        </button>
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Refund Method</label>
                      <select
                        className="select"
                        value={effectiveMethod}
                        disabled={openPosReplacement}
                        onChange={(e) => setRefundMethod(e.target.value)}
                      >
                        <option value="exchange">Exchange (Store Credit)</option>
                        <option value="refund" disabled={isExchangeOnly}>
                          Cash Refund {isExchangeOnly ? '(Disabled: Exchange Only)' : ''}
                        </option>
                      </select>
                    </div>

                    <div className="form-group">
                      <label>Customer Phone {effectiveMethod === 'exchange' ? '*' : ''}</label>
                      <input
                        className="input"
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                        placeholder="10-digit mobile"
                        required={effectiveMethod === 'exchange'}
                      />
                    </div>
                  </div>

                  <div className="card-soft">
                    <label className="flex gap-2" style={{ alignItems: 'center', fontWeight: 700 }}>
                      <input
                        type="checkbox"
                        checked={openPosReplacement}
                        onChange={(e) => setOpenPosReplacement(e.target.checked)}
                      />
                      Open POS for replacement invoice?
                    </label>
                    {openPosReplacement && (
                      <p className="text-muted" style={{ margin: '6px 0 0', fontSize: 12.5 }}>
                        <strong>What happens next:</strong> Store credit of{' '}
                        <strong>₹{previewRefund.toFixed(2)}</strong> will be added to{' '}
                        {customerPhone || 'customer phone'}, and POS will open pre-filled so you can
                        bill the replacement size/colour right away.
                      </p>
                    )}
                  </div>

                  <div className="form-grid">
                    <div className="form-group">
                      <label>Reason</label>
                      <input
                        className="input"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="e.g. Size exchange 34B -> 36B, Shade change, Defective"
                      />
                    </div>
                    {!isAdmin && (
                      <div className="form-group">
                        <label>Admin Password (required for staff)</label>
                        <input
                          className="input"
                          type="password"
                          value={adminPassword}
                          onChange={(e) => setAdminPassword(e.target.value)}
                          required
                        />
                      </div>
                    )}
                  </div>

                  <div className="banner-info flex-between">
                    <span>
                      Calculated Refund / Exchange Credit Preview (Discount carried: {itemPriceBreakdown.discountCarriedPct}%):
                    </span>
                    <strong style={{ fontSize: 18 }}>₹{previewRefund.toFixed(2)}</strong>
                  </div>
                </form>
              ) : (
                <form id="manual-return-form" onSubmit={handleSubmitManualReturn} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div className="card-soft flex-between">
                    <div>
                      <strong>Admin Manual Return</strong> (Bill or customer not found in system; logged in Audit Log)
                    </div>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setManualMode(false)}>
                      Back to Sale Search
                    </button>
                  </div>
                  <div className="form-grid">
                    <div className="form-group">
                      <label>Customer Name</label>
                      <input className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Customer name" />
                    </div>
                    <div className="form-group">
                      <label>Customer Phone {effectiveMethod === 'exchange' ? '*' : ''}</label>
                      <input className="input" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} placeholder="10-digit mobile" />
                    </div>
                    <div className="form-group">
                      <label>Manual Refund / Credit Amount (₹) *</label>
                      <input className="input" type="number" step="0.01" min="1" value={manualAmount} onChange={(e) => setManualAmount(e.target.value)} required />
                    </div>
                    <div className="form-group">
                      <label>Refund Method</label>
                      <select className="select" value={refundMethod} onChange={(e) => { setRefundMethod(e.target.value); setOpenPosReplacement(e.target.value === 'exchange'); }}>
                        <option value="exchange">Exchange (Store Credit)</option>
                        <option value="refund">Cash Refund</option>
                      </select>
                    </div>
                    <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                      <label>Reason (Required for Audit Log) *</label>
                      <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for unlinked manual return" required />
                    </div>
                  </div>
                </form>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowNewModal(false)}>
                Cancel
              </button>
              {selectedSale && (
                <button
                  type="submit"
                  form="new-return-form"
                  className="btn btn-primary"
                  disabled={submitting || !activeItem || maxReturnable <= 0}
                >
                  <RotateCcw size={15} />
                  {submitting ? 'Processing...' : 'Confirm Return'}
                </button>
              )}
              {manualMode && (
                <button type="submit" form="manual-return-form" className="btn btn-primary" disabled={submitting}>
                  <RotateCcw size={15} />
                  {submitting ? 'Saving...' : 'Confirm Manual Return'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="modal-backdrop">
          <div className="modal modal-sm">
            <div className="modal-header">
              <h3>Delete Sales Return?</h3>
              <button className="btn btn-ghost btn-sm" onClick={() => setDeleteTarget(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="banner-warn">
                <AlertTriangle size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                Deleting <strong>{deleteTarget.return_no}</strong> will:
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                  {deleteTarget.return_type === 'usage' && (
                    <li>Deduct {deleteTarget.qty} qty back from inventory stock</li>
                  )}
                  {deleteTarget.refund_method === 'exchange' && (
                    <li>Reverse ₹{Number(deleteTarget.refund_amount).toFixed(2)} exchange credit from {deleteTarget.customer_phone}</li>
                  )}
                  <li>Reverse any employee commission claw-back</li>
                </ul>
              </div>

              {deleteTarget.refund_method === 'exchange' && (
                <label className="flex gap-2" style={{ alignItems: 'center', fontSize: 12.5 }}>
                  <input
                    type="checkbox"
                    checked={forceDelete}
                    onChange={(e) => setForceDelete(e.target.checked)}
                  />
                  Force delete even if customer spent part of the credit
                </label>
              )}

              {!isAdmin && (
                <div className="form-group">
                  <label>Admin Password</label>
                  <input
                    className="input"
                    type="password"
                    value={adminPasswordForDelete}
                    onChange={(e) => setAdminPasswordForDelete(e.target.value)}
                  />
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setDeleteTarget(null)}>
                Cancel
              </button>
              <button className="btn btn-danger" onClick={confirmDelete}>
                Delete &amp; Reverse
              </button>
            </div>
          </div>
        </div>
      )}
      <AdminDeleteModal
        target={trashTarget}
        onClose={() => setTrashTarget(null)}
        onDone={() => {
          setTrashTarget(null);
          loadReturns();
        }}
      />
    </div>
  );
}
