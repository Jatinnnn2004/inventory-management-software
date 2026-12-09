import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  Barcode,
  Search,
  Plus,
  Minus,
  Trash2,
  Printer,
  CheckCircle2,
  RotateCcw,
  X,
} from 'lucide-react';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import { printPdfBlobInHiddenIframe } from '../components/BarcodeLabelModal';

function round2(v) {
  return Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
}

function resolveClientGstRate({ gstEnabled, billType, item, unitDiscountedPrice }) {
  if (!gstEnabled || billType === 'estimate') return 0;
  if (
    item.gst_rate_override !== null &&
    item.gst_rate_override !== undefined &&
    item.gst_rate_override !== ''
  ) {
    return round2(item.gst_rate_override);
  }
  if (Number(item.slab_enabled) === 1) {
    const threshold = Number(item.slab_threshold ?? 2500);
    return round2(
      unitDiscountedPrice > threshold
        ? Number(item.slab_above_gst ?? 18)
        : Number(item.slab_below_gst ?? 5)
    );
  }
  return round2(item.default_gst_pct ?? 0);
}

export default function POS() {
  const location = useLocation();
  const { user, config } = useAuth();
  const isAdmin = user?.role === 'admin';
  const barcodeInputRef = useRef(null);

  const [settings, setSettings] = useState({});
  const [productTypes, setProductTypes] = useState([]);
  const [employees, setEmployees] = useState([]);

  const [barcodeInput, setBarcodeInput] = useState('');
  const [showBrowse, setShowBrowse] = useState(false);
  const [browseQuery, setBrowseQuery] = useState('');
  const [browseTypeId, setBrowseTypeId] = useState('');
  const [browseResults, setBrowseResults] = useState([]);

  const [cart, setCart] = useState([]);
  const [billType, setBillType] = useState('gst');
  const [autoBillNote, setAutoBillNote] = useState('');
  const [splitModalData, setSplitModalData] = useState(null);
  const [billingState, setBillingState] = useState('local');
  const [billDiscountType, setBillDiscountType] = useState('none');
  const [billDiscountValue, setBillDiscountValue] = useState('');

  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerGstin, setCustomerGstin] = useState('');
  const [customerCredit, setCustomerCredit] = useState(0);
  const [applyCredit, setApplyCredit] = useState(true);

  const [salespersonId, setSalespersonId] = useState('');
  const [paymentMode, setPaymentMode] = useState('cash');
  const [splitCash, setSplitCash] = useState('');
  const [splitUpi, setSplitUpi] = useState('');
  const [splitCard, setSplitCard] = useState('');

  const [returnBanner, setReturnBanner] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [lastSale, setLastSale] = useState(null);

  useEffect(() => {
    Promise.all([api.get('/settings/public'), api.get('/sales/pos-meta')])
      .then(([pubRes, metaRes]) => {
        setSettings(pubRes.data.settings || {});
        setProductTypes(pubRes.data.productTypes || []);
        setEmployees(metaRes.data.employees || []);
      })
      .catch(() => toast.error('Failed to initialize POS config'));
  }, []);

  // Exchange-return redirect prefill
  useEffect(() => {
    const prefill = location.state?.prefill;
    if (prefill?.fromReturn) {
      setCustomerName(prefill.customerName || '');
      setCustomerPhone(prefill.customerPhone || '');
      setApplyCredit(true);
      setReturnBanner(prefill);
    }
  }, [location.state]);

  // Customer lookup whenever phone has >= 10 digits
  useEffect(() => {
    const digits = customerPhone.replace(/\D/g, '');
    if (digits.length < 10) {
      setCustomerCredit(0);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const { data } = await api.get('/sales/customer-lookup', {
          params: { phone: customerPhone },
        });
        if (data.customer?.name && !customerName) {
          setCustomerName(data.customer.name);
        }
        if (data.customer?.gstin && !customerGstin) {
          setCustomerGstin(data.customer.gstin);
        }
        setCustomerCredit(Number(data.credit_balance || 0));
      } catch {
        // ignore lookup errors
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [customerPhone]);

  const addScannedOrPickedItem = useCallback((payload) => {
    const { product, variant, productType, piece } = payload;
    const stock = Number(variant.stock_qty || 0);
    if (stock <= 0) {
      toast.error(`${product.name} is out of stock`);
      return;
    }

    const itemSourceBillType =
      variant.default_bill_type === 'estimate' ? 'estimate' : 'gst';

    setCart((prev) => {
      // Per-piece duplicate check across all rows
      if (piece) {
        const alreadyInCart = prev.some(
          (row) => Array.isArray(row.piece_ids) && row.piece_ids.includes(piece.id)
        );
        if (alreadyInCart) {
          toast.error('This piece is already in cart!');
          return prev;
        }
      }

      if (prev.length === 0) {
        setBillType(itemSourceBillType);
        setAutoBillNote(
          itemSourceBillType === 'estimate'
            ? 'Auto: Estimated, stock bought on estimated bill'
            : 'Auto: GST, stock bought on GST bill'
        );
      }

      const existingIdx = prev.findIndex((row) => row.variant_id === variant.id);
      if (existingIdx >= 0) {
        const existing = prev[existingIdx];
        if (existing.qty + 1 > stock) {
          toast.error(`Only ${stock} in stock for ${product.name}`);
          return prev;
        }
        return prev.map((row, idx) =>
          idx === existingIdx
            ? {
                ...row,
                qty: row.qty + 1,
                piece_ids: piece ? [...(row.piece_ids || []), piece.id] : row.piece_ids,
              }
            : row
        );
      }

      return [
        ...prev,
        {
          variant_id: variant.id,
          product_id: product.id,
          product_name: product.name,
          size: variant.size,
          colour: variant.colour,
          barcode: variant.barcode,
          stock_qty: stock,
          gst_stock: Number(variant.gst_stock || 0),
          est_stock: Number(variant.est_stock || 0),
          has_both_lots: Boolean(variant.has_both_lots),
          lot_bill_type: itemSourceBillType,
          qty: 1,
          mrp: Number(variant.mrp || product.mrp || variant.selling_price || 0),
          unit_price: Number(variant.selling_price || product.selling_price || 0),
          discount_type: 'none',
          discount_value: 0,
          piece_ids: piece ? [piece.id] : [],
          gst_rate_override: product.gst_rate_override,
          slab_enabled: productType.slab_enabled,
          slab_threshold: productType.slab_threshold,
          slab_below_gst: productType.slab_below_gst,
          slab_above_gst: productType.slab_above_gst,
          default_gst_pct: productType.default_gst_pct,
          has_manufacturer_barcode: productType.has_manufacturer_barcode,
        },
      ];
    });
  }, []);

  const handleBarcodeLookup = useCallback(
    async (rawCode) => {
      const code = String(rawCode || '').trim();
      if (!code) return;
      try {
        const { data } = await api.get('/products/lookup', { params: { barcode: code } });
        addScannedOrPickedItem(data);
        setBarcodeInput('');
      } catch (err) {
        toast.error(err.response?.data?.error || `Barcode not found: ${code}`);
      }
    },
    [addScannedOrPickedItem]
  );

  // Global USB-scanner keystroke listener (rapid keys + Enter)
  useEffect(() => {
    let buffer = '';
    let lastTime = 0;

    const onKeyDown = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      const isBarcodeInput = e.target === barcodeInputRef.current;
      if (isBarcodeInput) return; // form onSubmit handles manual/focused input

      // If typing inside another input/textarea/select, only intercept rapid scanner bursts (<45ms)
      const now = Date.now();
      if (now - lastTime > 65) {
        buffer = '';
      }
      lastTime = now;

      if (e.key === 'Enter') {
        if (buffer.length >= 4 && !['input', 'textarea', 'select'].includes(tag)) {
          e.preventDefault();
          const scanned = buffer;
          buffer = '';
          handleBarcodeLookup(scanned);
        } else {
          buffer = '';
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        buffer += e.key;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleBarcodeLookup]);

  const loadBrowseItems = async (q = browseQuery, typeId = browseTypeId) => {
    try {
      const { data } = await api.get('/products/pos-search', {
        params: { q: q || undefined, type_id: typeId || undefined },
      });
      setBrowseResults(data.items || []);
    } catch {
      toast.error('Search failed');
    }
  };

  useEffect(() => {
    if (showBrowse) loadBrowseItems();
  }, [showBrowse, browseTypeId]);

  const updateCartQty = (variantId, delta) => {
    setCart((prev) =>
      prev
        .map((row) => {
          if (row.variant_id !== variantId) return row;
          const nextQty = row.qty + delta;
          if (nextQty <= 0) return null;
          if (nextQty > row.stock_qty) {
            toast.error(`Max available stock is ${row.stock_qty}`);
            return row;
          }
          const nextPieceIds =
            delta < 0 && row.piece_ids?.length > nextQty
              ? row.piece_ids.slice(0, nextQty)
              : row.piece_ids;
          return { ...row, qty: nextQty, piece_ids: nextPieceIds };
        })
        .filter(Boolean)
    );
  };

  const updateItemDiscount = (variantId, field, value) => {
    setCart((prev) =>
      prev.map((row) => (row.variant_id === variantId ? { ...row, [field]: value } : row))
    );
  };

  // Calculations matching backend
  const gstEnabled = settings.gst_enabled !== false;

  let totalItems = 0;
  let totalMrp = 0;
  let itemDiscTotal = 0;
  let subtotalAfterItemDisc = 0;

  const computedRows = cart.map((row) => {
    const qty = row.qty;
    const unit = row.unit_price;
    let perPieceDisc = 0;
    if (row.discount_type === 'percent') {
      perPieceDisc = round2((unit * Math.min(100, Number(row.discount_value || 0))) / 100);
    } else if (row.discount_type === 'fixed') {
      perPieceDisc = round2(Math.min(unit, Math.max(0, Number(row.discount_value || 0))));
    }
    const lineDisc = round2(perPieceDisc * qty);
    const lineTotal = round2(unit * qty - lineDisc);
    totalItems += qty;
    totalMrp = round2(totalMrp + row.mrp * qty);
    itemDiscTotal = round2(itemDiscTotal + lineDisc);
    subtotalAfterItemDisc = round2(subtotalAfterItemDisc + lineTotal);
    return { ...row, lineDisc, lineTotal };
  });

  let billDiscAmt = 0;
  if (billDiscountType === 'percent') {
    billDiscAmt = round2((subtotalAfterItemDisc * Math.min(100, Number(billDiscountValue || 0))) / 100);
  } else if (billDiscountType === 'fixed') {
    billDiscAmt = round2(Math.min(subtotalAfterItemDisc, Math.max(0, Number(billDiscountValue || 0))));
  }

  let totalGst = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalIgst = 0;
  let rawGrandTotal = 0;
  let allocBillDisc = 0;

  computedRows.forEach((row, idx) => {
    let share = 0;
    if (billDiscAmt > 0 && subtotalAfterItemDisc > 0) {
      share =
        idx === computedRows.length - 1
          ? round2(billDiscAmt - allocBillDisc)
          : round2((row.lineTotal / subtotalAfterItemDisc) * billDiscAmt);
      allocBillDisc = round2(allocBillDisc + share);
    }
    const netLine = round2(Math.max(0, row.lineTotal - share));
    const unitAfterDisc = row.qty > 0 ? netLine / row.qty : 0;
    const rate = resolveClientGstRate({
      gstEnabled,
      billType,
      item: row,
      unitDiscountedPrice: unitAfterDisc,
    });
    if (rate > 0 && netLine > 0) {
      const taxable = round2(netLine / (1 + rate / 100));
      const gst = round2(netLine - taxable);
      totalGst = round2(totalGst + gst);
      if (billingState === 'interstate') {
        totalIgst = round2(totalIgst + gst);
      } else {
        const c = round2(gst / 2);
        totalCgst = round2(totalCgst + c);
        totalSgst = round2(totalSgst + (gst - c));
      }
    }
    rawGrandTotal = round2(rawGrandTotal + netLine);
  });

  const grandTotal = Math.round(rawGrandTotal);
  const roundOff = round2(grandTotal - rawGrandTotal);
  const creditApplied = applyCredit ? round2(Math.min(customerCredit, grandTotal)) : 0;
  const netPaid = round2(Math.max(0, grandTotal - creditApplied));

  const printInvoice = async (saleId) => {
    const res = await api.get(`/sales/${saleId}/invoice-pdf`, { responseType: 'blob' });
    const blob = new Blob([res.data], { type: 'application/pdf' });
    printPdfBlobInHiddenIframe(blob);
  };

  const handleSwitchBillType = (nextType) => {
    const blockGstToEst = config?.block_gst_to_estimate !== false;
    const allowEstToGst = isAdmin || config?.allow_staff_est_to_gst !== false;

    if (nextType === 'estimate' && blockGstToEst) {
      const hasGstItem = cart.some((r) => r.lot_bill_type === 'gst');
      if (hasGstItem) {
        toast.error('Cannot move GST-purchased item(s) onto an Estimated bill');
        return;
      }
    }
    if (nextType === 'gst' && !allowEstToGst) {
      const hasEstItem = cart.some((r) => r.lot_bill_type === 'estimate');
      if (hasEstItem) {
        toast.error('Staff is not allowed to move Estimated items to a GST bill');
        return;
      }
    }
    setBillType(nextType);
    setAutoBillNote('');
  };

  const resetAfterSale = () => {
    setCart([]);
    setAutoBillNote('');
    setSplitModalData(null);
    setBillDiscountType('none');
    setBillDiscountValue('');
    setCustomerName('');
    setCustomerPhone('');
    setCustomerGstin('');
    setCustomerCredit(0);
    setSplitCash('');
    setSplitUpi('');
    setSplitCard('');
    setReturnBanner(null);
    barcodeInputRef.current?.focus();
  };

  const handleConfirmSplitCheckout = async () => {
    if (!splitModalData) return;
    setSubmitting(true);
    try {
      const { gstItems, estItems, gstPayMode, estPayMode } = splitModalData;
      const payload = {
        billing_state: billingState,
        bill_discount_type: billDiscountType,
        bill_discount_value: Number(billDiscountValue || 0),
        customer_name: customerName.trim(),
        customer_phone: customerPhone.trim(),
        customer_gstin: customerGstin.trim(),
        salesperson_id: salespersonId ? Number(salespersonId) : null,
        apply_exchange_credit: applyCredit,
        from_return_id: returnBanner?.returnId || null,
        gst_payment_mode: gstPayMode,
        est_payment_mode: estPayMode,
        gst_items: gstItems.map((row) => ({
          variant_id: row.variant_id,
          qty: row.qty,
          lot_bill_type: row.lot_bill_type,
          discount_type: row.discount_type,
          discount_value: Number(row.discount_value || 0),
          piece_ids: row.piece_ids,
        })),
        est_items: estItems.map((row) => ({
          variant_id: row.variant_id,
          qty: row.qty,
          lot_bill_type: row.lot_bill_type,
          discount_type: row.discount_type,
          discount_value: Number(row.discount_value || 0),
          piece_ids: row.piece_ids,
        })),
      };
      const { data } = await api.post('/sales/split-checkout', payload);
      const createdSales = data.sales || [];
      setLastSale(createdSales[0] || null);
      toast.success(`Split checkout saved: ${createdSales.map((s) => s.invoice_no).join(' + ')}`);
      for (const s of createdSales) {
        printInvoice(s.id).catch(() => {});
      }
      resetAfterSale();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not complete split checkout');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmSale = async () => {
    if (cart.length === 0) {
      toast.error('Add items to the cart first');
      return;
    }

    // Change 5: Detect mixed GST & Estimated lots in cart -> offer 2-bill split
    const gstItems = cart.filter((r) => r.lot_bill_type !== 'estimate');
    const estItems = cart.filter((r) => r.lot_bill_type === 'estimate');
    if (gstItems.length > 0 && estItems.length > 0) {
      const gstSub = computedRows
        .filter((r) => r.lot_bill_type !== 'estimate')
        .reduce((s, r) => s + r.lineTotal, 0);
      const estSub = computedRows
        .filter((r) => r.lot_bill_type === 'estimate')
        .reduce((s, r) => s + r.lineTotal, 0);
      setSplitModalData({
        gstItems,
        estItems,
        gstSub: Math.round(gstSub),
        estSub: Math.round(estSub),
        gstPayMode: paymentMode === 'split' ? 'cash' : paymentMode,
        estPayMode: paymentMode === 'split' ? 'cash' : paymentMode,
      });
      return;
    }

    if (paymentMode === 'split') {
      const sumSplit = round2(Number(splitCash || 0) + Number(splitUpi || 0) + Number(splitCard || 0));
      if (Math.abs(sumSplit - netPaid) > 0.5) {
        toast.error(`Split amounts must add up to ₹${netPaid.toFixed(2)}`);
        return;
      }
    }

    setSubmitting(true);
    try {
      const payload = {
        bill_type: billType,
        billing_state: billingState,
        bill_discount_type: billDiscountType,
        bill_discount_value: Number(billDiscountValue || 0),
        customer_name: customerName.trim(),
        customer_phone: customerPhone.trim(),
        customer_gstin: customerGstin.trim(),
        salesperson_id: salespersonId ? Number(salespersonId) : null,
        apply_exchange_credit: applyCredit,
        from_return_id: returnBanner?.returnId || null,
        payment_mode: paymentMode,
        split_cash: Number(splitCash || 0),
        split_upi: Number(splitUpi || 0),
        split_card: Number(splitCard || 0),
        items: cart.map((row) => ({
          variant_id: row.variant_id,
          qty: row.qty,
          lot_bill_type: row.lot_bill_type,
          discount_type: row.discount_type,
          discount_value: Number(row.discount_value || 0),
          piece_ids: row.piece_ids,
        })),
      };

      const { data } = await api.post('/sales', payload);
      setLastSale(data.sale);
      toast.success(`Bill ${data.sale.invoice_no} saved!`);

      // Auto-print 80mm thermal bill via hidden iframe
      printInvoice(data.sale.id).catch(() => toast.error('Sale saved, but auto-print failed'));

      resetAfterSale();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not complete sale');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {returnBanner && (
        <div className="banner-info flex-between">
          <div>
            <RotateCcw size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            <strong>Exchange Return Prefill:</strong> Customer{' '}
            <strong>{returnBanner.customerName || returnBanner.customerPhone}</strong> has store credit
            from return (₹{Number(returnBanner.refundAmount || 0).toFixed(2)}). It will auto-apply below.
          </div>
          <button className="btn btn-ghost btn-sm" onClick={() => setReturnBanner(null)}>
            Dismiss
          </button>
        </div>
      )}

      {lastSale && (
        <div className="card-soft flex-between">
          <div>
            <CheckCircle2 size={16} color="var(--success)" style={{ verticalAlign: 'middle', marginRight: 6 }} />
            Last Bill: <strong>{lastSale.invoice_no}</strong> — ₹{Number(lastSale.net_paid).toFixed(2)} (
            {lastSale.bill_type.toUpperCase()})
            {lastSale.whatsapp_status === 'pending' && (
              <span className="badge badge-info" style={{ marginLeft: 8 }}>
                WhatsApp Queued
              </span>
            )}
          </div>
          <button className="btn btn-secondary btn-sm" onClick={() => printInvoice(lastSale.id)}>
            <Printer size={14} /> Reprint Bill
          </button>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.5fr) minmax(320px, 1fr)', gap: 16, alignItems: 'start' }}>
        {/* LEFT: Scanner + Cart */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="card">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleBarcodeLookup(barcodeInput);
              }}
              className="flex gap-2"
            >
              <div style={{ flex: 1, position: 'relative' }}>
                <input
                  ref={barcodeInputRef}
                  className="input"
                  value={barcodeInput}
                  onChange={(e) => setBarcodeInput(e.target.value)}
                  placeholder="Scan barcode (or USB scanner anywhere) & press Enter..."
                  autoFocus
                />
              </div>
              <button type="submit" className="btn btn-primary">
                <Barcode size={16} /> Add
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowBrowse(true)}
              >
                <Search size={16} /> Browse Products
              </button>
            </form>
          </div>

          <div className="card">
            <div className="card-header">
              <h3>Cart Items ({totalItems})</h3>
              {cart.length > 0 && (
                <button className="btn btn-ghost btn-sm" onClick={() => setCart([])}>
                  Clear Cart
                </button>
              )}
            </div>

            {computedRows.length === 0 ? (
              <p className="text-muted">Scan a barcode or click Browse Products to start billing.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th>Price</th>
                      <th>Qty</th>
                      <th>Item Discount</th>
                      <th className="text-right">Line Total</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {computedRows.map((row) => (
                      <tr key={row.variant_id}>
                        <td>
                          <div style={{ fontWeight: 600 }}>{row.product_name}</div>
                          <div className="text-muted" style={{ fontSize: 12 }}>
                            <code>{row.barcode}</code>
                            {(row.size || row.colour) && (
                              <span className="badge badge-brown" style={{ marginLeft: 6 }}>
                                {[row.size, row.colour].filter(Boolean).join(' | ')}
                              </span>
                            )}
                            {row.has_both_lots ? (
                              <select
                                className="select"
                                style={{ width: 'auto', marginLeft: 6, padding: '2px 6px', fontSize: 11 }}
                                value={row.lot_bill_type}
                                onChange={(e) => updateItemDiscount(row.variant_id, 'lot_bill_type', e.target.value)}
                              >
                                <option value="gst">Source: GST ({row.gst_stock})</option>
                                <option value="estimate">Source: Est ({row.est_stock})</option>
                              </select>
                            ) : (
                              <span className={`badge ${row.lot_bill_type === 'estimate' ? 'badge-warning' : 'badge-success'}`} style={{ marginLeft: 6 }}>
                                Lot: {row.lot_bill_type === 'estimate' ? 'Est' : 'GST'}
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div>₹{row.unit_price.toFixed(0)}</div>
                          {row.mrp > row.unit_price && (
                            <div className="text-muted" style={{ fontSize: 11, textDecoration: 'line-through' }}>
                              MRP ₹{row.mrp.toFixed(0)}
                            </div>
                          )}
                        </td>
                        <td>
                          <div className="flex gap-2" style={{ alignItems: 'center' }}>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => updateCartQty(row.variant_id, -1)}
                            >
                              <Minus size={12} />
                            </button>
                            <strong>{row.qty}</strong>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => updateCartQty(row.variant_id, 1)}
                            >
                              <Plus size={12} />
                            </button>
                          </div>
                        </td>
                        <td>
                          <div className="flex gap-2">
                            <select
                              className="select"
                              style={{ width: 78, padding: '4px 6px' }}
                              value={row.discount_type}
                              onChange={(e) => updateItemDiscount(row.variant_id, 'discount_type', e.target.value)}
                            >
                              <option value="none">None</option>
                              <option value="percent">%</option>
                              <option value="fixed">₹/pc</option>
                            </select>
                            {row.discount_type !== 'none' && (
                              <input
                                className="input"
                                type="number"
                                style={{ width: 64, padding: '4px 6px' }}
                                value={row.discount_value}
                                onChange={(e) => updateItemDiscount(row.variant_id, 'discount_value', e.target.value)}
                              />
                            )}
                          </div>
                        </td>
                        <td className="text-right">
                          <strong>₹{row.lineTotal.toFixed(2)}</strong>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setCart((p) => p.filter((x) => x.variant_id !== row.variant_id))}
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT: Customer, Bill Type, Discounts, Payment */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="flex-between">
            <h3 style={{ margin: 0 }}>Billing Summary</h3>
            <div className="flex gap-2">
              <button
                type="button"
                className={`btn btn-sm ${billType === 'gst' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => handleSwitchBillType('gst')}
              >
                GST Bill
              </button>
              <button
                type="button"
                className={`btn btn-sm ${billType === 'estimate' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => handleSwitchBillType('estimate')}
              >
                Estimated Bill
              </button>
            </div>
          </div>
          {autoBillNote && (
            <div style={{ fontSize: 11.5, color: 'var(--primary-dark)', background: 'var(--soft)', padding: '4px 8px', borderRadius: 6 }}>
              {autoBillNote}
            </div>
          )}

          <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <div className="form-group">
              <label>Customer Phone</label>
              <input
                className="input"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="10-digit mobile"
              />
            </div>
            <div className="form-group">
              <label>Customer Name</label>
              <input
                className="input"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Walk-in"
              />
            </div>
            {billType === 'gst' && (
              <>
                <div className="form-group">
                  <label>Customer GSTIN</label>
                  <input
                    className="input"
                    value={customerGstin}
                    onChange={(e) => setCustomerGstin(e.target.value)}
                    placeholder="Optional"
                  />
                </div>
                <div className="form-group">
                  <label>Billing State</label>
                  <select
                    className="select"
                    value={billingState}
                    onChange={(e) => setBillingState(e.target.value)}
                  >
                    <option value="local">Local (CGST + SGST)</option>
                    <option value="interstate">Out of State (IGST)</option>
                  </select>
                </div>
              </>
            )}
          </div>

          {customerCredit > 0 && (
            <div className="card-soft" style={{ fontSize: 12.5 }}>
              <div className="flex-between">
                <span>
                  Store Credit Available: <strong>₹{customerCredit.toFixed(2)}</strong>
                </span>
                <label className="flex gap-2" style={{ alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={applyCredit}
                    onChange={(e) => setApplyCredit(e.target.checked)}
                  />
                  Auto-apply
                </label>
              </div>
            </div>
          )}

          <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <div className="form-group">
              <label>Bill Discount</label>
              <div className="flex gap-2">
                <select
                  className="select"
                  value={billDiscountType}
                  onChange={(e) => setBillDiscountType(e.target.value)}
                >
                  <option value="none">None</option>
                  <option value="percent">%</option>
                  <option value="fixed">Fixed ₹</option>
                </select>
                {billDiscountType !== 'none' && (
                  <input
                    className="input"
                    type="number"
                    value={billDiscountValue}
                    onChange={(e) => setBillDiscountValue(e.target.value)}
                  />
                )}
              </div>
            </div>
            <div className="form-group">
              <label>Salesperson</label>
              <select
                className="select"
                value={salespersonId}
                onChange={(e) => setSalespersonId(e.target.value)}
              >
                <option value="">Admin (No Commission)</option>
                {employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-group">
            <label>Payment Mode</label>
            <div className="flex gap-2">
              {['cash', 'upi', 'card', 'split'].map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`btn btn-sm ${paymentMode === m ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ flex: 1, textTransform: 'uppercase' }}
                  onClick={() => setPaymentMode(m)}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          {paymentMode === 'split' && (
            <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
              <div className="form-group">
                <label>Cash (₹)</label>
                <input className="input" type="number" value={splitCash} onChange={(e) => setSplitCash(e.target.value)} />
              </div>
              <div className="form-group">
                <label>UPI (₹)</label>
                <input className="input" type="number" value={splitUpi} onChange={(e) => setSplitUpi(e.target.value)} />
              </div>
              <div className="form-group">
                <label>Card (₹)</label>
                <input className="input" type="number" value={splitCard} onChange={(e) => setSplitCard(e.target.value)} />
              </div>
            </div>
          )}

          <div style={{ borderTop: '1px dashed var(--border)', paddingTop: 10, fontSize: 13.5, display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div className="flex-between">
              <span>Total MRP</span>
              <span>₹{totalMrp.toFixed(2)}</span>
            </div>
            {(itemDiscTotal + billDiscAmt) > 0 && (
              <div className="flex-between">
                <span>Discount</span>
                <span>-₹{(itemDiscTotal + billDiscAmt).toFixed(2)}</span>
              </div>
            )}
            {billType === 'gst' && totalGst > 0 && (
              <div className="flex-between text-muted">
                <span>
                  {billingState === 'interstate'
                    ? `IGST (Incl.)`
                    : `CGST ₹${totalCgst.toFixed(2)} + SGST ₹${totalSgst.toFixed(2)} (Incl.)`}
                </span>
                <span>₹{totalGst.toFixed(2)}</span>
              </div>
            )}
            {roundOff !== 0 && (
              <div className="flex-between text-muted">
                <span>Round Off</span>
                <span>{roundOff > 0 ? `+${roundOff.toFixed(2)}` : roundOff.toFixed(2)}</span>
              </div>
            )}
            <div className="flex-between" style={{ fontSize: 16, fontWeight: 700, color: 'var(--primary-dark)' }}>
              <span>Grand Total</span>
              <span>₹{grandTotal.toFixed(2)}</span>
            </div>
            {creditApplied > 0 && (
              <div className="flex-between" style={{ color: 'var(--success)' }}>
                <span>Exchange Credit Applied</span>
                <span>-₹{creditApplied.toFixed(2)}</span>
              </div>
            )}
            <div className="flex-between" style={{ fontSize: 20, fontWeight: 800, color: 'var(--primary)' }}>
              <span>Net Payable</span>
              <span>₹{netPaid.toFixed(2)}</span>
            </div>
          </div>

          <button
            type="button"
            className="btn btn-primary btn-lg"
            disabled={submitting || cart.length === 0}
            onClick={handleConfirmSale}
          >
            <Printer size={18} />
            {submitting ? 'Saving & Printing...' : 'Confirm Sale & Print Bill'}
          </button>
        </div>
      </div>

      {splitModalData && (
        <div className="modal-backdrop">
          <div className="modal modal-md">
            <div className="modal-header">
              <h3>Mixed Cart — Create Two Bills?</h3>
              <button className="btn btn-ghost btn-sm" onClick={() => setSplitModalData(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="banner-info">
                This cart has <strong>GST</strong> and <strong>Estimated</strong> items. Split into two separate bills in one checkout?
              </div>
              <div className="card-soft flex-between">
                <div>
                  <strong>GST Bill ({splitModalData.gstItems.length} item(s))</strong>
                  <div className="text-muted">Approx Subtotal: ₹{splitModalData.gstSub}</div>
                </div>
                <select
                  className="select"
                  style={{ width: 120 }}
                  value={splitModalData.gstPayMode}
                  onChange={(e) => setSplitModalData((d) => ({ ...d, gstPayMode: e.target.value }))}
                >
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="card">Card</option>
                </select>
              </div>
              <div className="card-soft flex-between">
                <div>
                  <strong>Estimated Bill ({splitModalData.estItems.length} item(s))</strong>
                  <div className="text-muted">Approx Subtotal: ₹{splitModalData.estSub}</div>
                </div>
                <select
                  className="select"
                  style={{ width: 120 }}
                  value={splitModalData.estPayMode}
                  onChange={(e) => setSplitModalData((d) => ({ ...d, estPayMode: e.target.value }))}
                >
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="card">Card</option>
                </select>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-secondary" onClick={() => setSplitModalData(null)}>
                Back to Cart
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={submitting}
                onClick={handleConfirmSplitCheckout}
              >
                {submitting ? 'Creating Bills...' : 'Yes, Create Two Bills & Print'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showBrowse && (
        <div className="modal-backdrop">
          <div className="modal modal-lg">
            <div className="modal-header">
              <h3>Browse / Search Products</h3>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowBrowse(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  loadBrowseItems();
                }}
                className="flex gap-2"
              >
                <input
                  className="input"
                  value={browseQuery}
                  onChange={(e) => setBrowseQuery(e.target.value)}
                  placeholder="Search name, brand, barcode, size, colour..."
                  autoFocus
                />
                <select
                  className="select"
                  style={{ width: 180 }}
                  value={browseTypeId}
                  onChange={(e) => setBrowseTypeId(e.target.value)}
                >
                  <option value="">All Types</option>
                  {productTypes.map((pt) => (
                    <option key={pt.id} value={pt.id}>
                      {pt.name}
                    </option>
                  ))}
                </select>
                <button type="submit" className="btn btn-primary">
                  Search
                </button>
              </form>

              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Variant / Barcode</th>
                      <th>Price</th>
                      <th>Stock</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {browseResults.map((item) => (
                      <tr key={item.id}>
                        <td>
                          <strong>{item.product_name}</strong>
                          <div className="text-muted" style={{ fontSize: 11.5 }}>
                            {item.type_name} {item.brand ? `• ${item.brand}` : ''}
                          </div>
                        </td>
                        <td>
                          <code>{item.barcode}</code>
                          {(item.size || item.colour) && (
                            <span className="badge badge-brown" style={{ marginLeft: 6 }}>
                              {[item.size, item.colour].filter(Boolean).join(' | ')}
                            </span>
                          )}
                        </td>
                        <td>₹{Number(item.selling_price || 0).toFixed(0)}</td>
                        <td>
                          <span className={`badge ${item.stock_qty > 0 ? 'badge-success' : 'badge-danger'}`}>
                            {item.stock_qty}
                          </span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={item.stock_qty <= 0}
                            onClick={() => handleBarcodeLookup(item.barcode)}
                          >
                            + Add
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
