import React, { useEffect, useState, useRef } from 'react';
import toast from 'react-hot-toast';
import {
  Plus,
  Search,
  Printer,
  Edit3,
  PackagePlus,
  History,
  AlertTriangle,
  Grid,
  X,
  CheckSquare,
  Upload,
  Download,
  Trash2,
  RotateCcw,
} from 'lucide-react';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import BarcodeLabelModal from '../components/BarcodeLabelModal';
import BulkImportModal from '../components/BulkImportModal';
import AdminDeleteModal from '../components/AdminDeleteModal';

const DEFAULT_SIZES = ['30B', '32B', '34B', '36B', '34C', '36C', 'S', 'M', 'L', 'XL', 'XXL'];
const DEFAULT_COLOURS = ['Black', 'Skin', 'White', 'Red', 'Navy', 'Maroon'];

export default function Products() {
  const { user, config } = useAuth();
  const isAdmin = user?.role === 'admin';
  const canAdd = isAdmin || config?.staff_can_add_inventory !== false;
  const canEdit = isAdmin || config?.staff_can_edit_inventory !== false;
  const [products, setProducts] = useState([]);
  const [productTypes, setProductTypes] = useState([]);
  const [settings, setSettings] = useState({});
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);

  const [selectedVariantIds, setSelectedVariantIds] = useState([]);
  const [selectedProductIds, setSelectedProductIds] = useState([]);
  const [viewDeleted, setViewDeleted] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [labelModalItems, setLabelModalItems] = useState(null);

  const [showAddModal, setShowAddModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState(null);
  const [stockModalVariant, setStockModalVariant] = useState(null);
  const [movementsModal, setMovementsModal] = useState(null);
  const [showImportModal, setShowImportModal] = useState(false);

  const exportInventory = async (format) => {
    try {
      const res = await api.get('/import-export/export/products', {
        params: { format },
        responseType: 'blob',
      });
      const url = URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.download = `krishna-collection-products.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error('Export failed');
    }
  };

  const loadAll = async () => {
    setLoading(true);
    setSelectedProductIds([]);
    try {
      const [pubRes, prodRes] = await Promise.all([
        api.get('/settings/public'),
        api.get('/products', {
          params: {
            q: search || undefined,
            type_id: typeFilter || undefined,
            deleted: isAdmin && viewDeleted ? '1' : undefined,
          },
        }),
      ]);
      setSettings(pubRes.data.settings || {});
      setProductTypes(pubRes.data.productTypes || []);
      setProducts(prodRes.data.products || []);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load inventory');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, [typeFilter, viewDeleted]);

  const toggleProductSelection = (pid) => {
    setSelectedProductIds((p) => (p.includes(pid) ? p.filter((x) => x !== pid) : [...p, pid]));
  };
  const toggleAllProducts = (checked) => {
    setSelectedProductIds(checked ? displayedProducts.map((p) => p.id) : []);
  };
  const handleRestoreProducts = async (ids) => {
    try {
      await api.post('/trash/restore', { entityType: 'product', ids });
      toast.success(`Restored ${ids.length} product(s)`);
      loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Restore failed');
    }
  };

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    loadAll();
  };

  const toggleVariantSelection = (variantId) => {
    setSelectedVariantIds((prev) =>
      prev.includes(variantId) ? prev.filter((id) => id !== variantId) : [...prev, variantId]
    );
  };

  const openPrintSelected = () => {
    const items = [];
    for (const p of products) {
      for (const v of p.variants || []) {
        if (selectedVariantIds.includes(v.id)) {
          items.push({
            variant_id: v.id,
            barcode: v.barcode,
            name: p.name,
            size: v.size,
            colour: v.colour,
            mrp: v.mrp,
            selling_price: v.selling_price,
            copies: Math.max(1, v.stock_qty || 1),
          });
        }
      }
    }
    if (!items.length) {
      toast.error('Select at least one product/variant first');
      return;
    }
    setLabelModalItems(items);
  };

  const openMovements = async (product) => {
    try {
      const reqs = [api.get(`/products/${product.id}/movements`)];
      if (isAdmin) {
        reqs.push(api.get(`/products/${product.id}/purchases`));
      }
      const [movRes, purRes] = await Promise.all(reqs);
      setMovementsModal({
        product,
        tab: 'movements',
        movements: movRes.data.movements || [],
        purchases: purRes?.data?.purchases || [],
        lots: purRes?.data?.lots || [],
      });
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to fetch history');
    }
  };

  const displayedProducts = lowStockOnly
    ? products.filter((p) => (p.variants || []).some((v) => v.stock_qty <= v.low_stock_alert))
    : products;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {isAdmin && (
        <div className="tabs">
          <button className={`tab-btn ${!viewDeleted ? 'active' : ''}`} onClick={() => setViewDeleted(false)}>
            Products &amp; Stock
          </button>
          <button className={`tab-btn ${viewDeleted ? 'active' : ''}`} onClick={() => setViewDeleted(true)}>
            Deleted Items
          </button>
        </div>
      )}

      <div className="card">
        <div className="flex-between" style={{ flexWrap: 'wrap', gap: 12 }}>
          <form onSubmit={handleSearchSubmit} className="flex gap-2" style={{ flex: 1, minWidth: 260 }}>
            <div style={{ position: 'relative', flex: 1 }}>
              <input
                className="input"
                placeholder="Search by product name, brand, barcode, size, colour..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <select
              className="select"
              style={{ width: 190 }}
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
            >
              <option value="">All Product Types</option>
              {productTypes.map((pt) => (
                <option key={pt.id} value={pt.id}>
                  {pt.name}
                </option>
              ))}
            </select>
            <button type="submit" className="btn btn-secondary">
              <Search size={15} /> Search
            </button>
          </form>

          <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`btn ${lowStockOnly ? 'btn-danger' : 'btn-secondary'}`}
              onClick={() => setLowStockOnly((v) => !v)}
            >
              <AlertTriangle size={15} />
              {lowStockOnly ? 'Showing Low Stock' : 'Low Stock Filter'}
            </button>

            {selectedVariantIds.length > 0 && (
              <button type="button" className="btn btn-secondary" onClick={openPrintSelected}>
                <Printer size={15} />
                Print Selected ({selectedVariantIds.length})
              </button>
            )}

            {isAdmin && (
              <>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowImportModal(true)}
                >
                  <Upload size={15} /> Bulk Import
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => exportInventory('xlsx')}
                >
                  <Download size={15} /> Export Excel
                </button>
              </>
            )}

            {canAdd && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setShowAddModal(true)}
              >
                <Plus size={16} />
                Add Product
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        {isAdmin && selectedProductIds.length > 0 && (
          <div className="banner-info flex-between mb-3">
            <strong>{selectedProductIds.length} product(s) selected</strong>
            <div className="flex gap-2">
              {!viewDeleted ? (
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() =>
                    setDeleteTarget({
                      mode: 'delete',
                      entityType: 'product',
                      ids: selectedProductIds,
                      label: `${selectedProductIds.length} products`,
                    })
                  }
                >
                  <Trash2 size={13} /> Delete Selected
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => handleRestoreProducts(selectedProductIds)}
                  >
                    <RotateCcw size={13} /> Restore Selected
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() =>
                      setDeleteTarget({
                        mode: 'purge',
                        entityType: 'product',
                        ids: selectedProductIds,
                        label: `${selectedProductIds.length} products`,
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
                  <th style={{ width: 32 }} title="Select Products for Delete / Restore">
                    <input
                      type="checkbox"
                      checked={displayedProducts.length > 0 && selectedProductIds.length === displayedProducts.length}
                      onChange={(e) => toggleAllProducts(e.target.checked)}
                    />
                  </th>
                )}
                <th style={{ width: 32 }} title="Select Barcodes for Label Print">
                  <CheckSquare size={14} />
                </th>
                <th>Product</th>
                <th>Type</th>
                <th>Variants / Barcodes</th>
                <th>{isAdmin ? 'Cost / MRP / Sell' : 'MRP / Sell'}</th>
                <th>Stock</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={7} className="text-muted">
                    Loading products...
                  </td>
                </tr>
              ) : displayedProducts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="text-muted">
                    No products found. Click "Add Product" to create one.
                  </td>
                </tr>
              ) : (
                displayedProducts.map((p) => {
                  const isMulti = (p.variants || []).length > 1 || p.has_variants === 1;
                  return (
                    <tr key={p.id}>
                      {isAdmin && (
                        <td>
                          <input
                            type="checkbox"
                            checked={selectedProductIds.includes(p.id)}
                            onChange={() => toggleProductSelection(p.id)}
                          />
                        </td>
                      )}
                      <td>
                        {!isMulti && p.variants?.[0] && (
                          <input
                            type="checkbox"
                            checked={selectedVariantIds.includes(p.variants[0].id)}
                            onChange={() => toggleVariantSelection(p.variants[0].id)}
                          />
                        )}
                      </td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{p.name}</div>
                        <div className="text-muted" style={{ fontSize: 12 }}>
                          {[p.brand, p.category, p.fabric, p.hsn_code ? `HSN: ${p.hsn_code}` : '']
                            .filter(Boolean)
                            .join(' • ') || '—'}
                        </div>
                      </td>
                      <td>
                        <span className="badge badge-brown">{p.type_name}</span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {(p.variants || []).map((v) => (
                            <div
                              key={v.id}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                                fontSize: 12.5,
                              }}
                            >
                              {isMulti && (
                                <input
                                  type="checkbox"
                                  checked={selectedVariantIds.includes(v.id)}
                                  onChange={() => toggleVariantSelection(v.id)}
                                />
                              )}
                              <code>{v.barcode}</code>
                              {(v.size || v.colour) && (
                                <span className="badge badge-brown">
                                  {[v.size, v.colour].filter(Boolean).join(' | ')}
                                </span>
                              )}
                              <span
                                className={`badge ${
                                  v.stock_qty <= v.low_stock_alert ? 'badge-danger' : 'badge-success'
                                }`}
                              >
                                Qty: {v.stock_qty}
                              </span>
                              {canAdd && (
                                <button
                                  className="btn btn-ghost btn-sm"
                                  title="Adjust Stock"
                                  onClick={() => setStockModalVariant({ product: p, variant: v })}
                                >
                                  <PackagePlus size={13} />
                                </button>
                              )}
                              {isAdmin && !viewDeleted && isMulti && (
                                <button
                                  className="btn btn-ghost btn-sm"
                                  title="Delete Variant"
                                  onClick={() =>
                                    setDeleteTarget({
                                      mode: 'delete',
                                      entityType: 'variant',
                                      ids: [v.id],
                                      label: `${p.name} (${v.size} ${v.colour})`,
                                    })
                                  }
                                >
                                  <Trash2 size={12} />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </td>
                      <td>
                        <div style={{ fontSize: 12.5 }}>
                          {isAdmin && (
                            <>
                              Cost: ₹{Number(p.cost_price || 0).toFixed(0)}
                              <br />
                            </>
                          )}
                          MRP: ₹{Number(p.mrp || 0).toFixed(0)} |{' '}
                          <strong>Sell: ₹{Number(p.selling_price || 0).toFixed(0)}</strong>
                        </div>
                      </td>
                      <td>
                        <strong>{p.total_stock}</strong>
                        <div className="text-muted" style={{ fontSize: 11 }}>
                          GST: {(p.variants || []).reduce((s, v) => s + Number(v.gst_stock || 0), 0)} | Est:{' '}
                          {(p.variants || []).reduce((s, v) => s + Number(v.est_stock || 0), 0)}
                        </div>
                      </td>
                      <td>
                        {!viewDeleted ? (
                          <div className="flex gap-2">
                            <button
                              className="btn btn-secondary btn-sm"
                              title="Print Labels"
                              onClick={() =>
                                setLabelModalItems(
                                  (p.variants || []).map((v) => ({
                                    variant_id: v.id,
                                    barcode: v.barcode,
                                    name: p.name,
                                    size: v.size,
                                    colour: v.colour,
                                    mrp: v.mrp,
                                    selling_price: v.selling_price,
                                    copies: Math.max(1, v.stock_qty || 1),
                                  }))
                                )
                              }
                            >
                              <Printer size={13} />
                            </button>
                            {canEdit && (
                              <button
                                className="btn btn-secondary btn-sm"
                                title="Edit Product"
                                onClick={() => setEditingProduct(p)}
                              >
                                <Edit3 size={13} />
                              </button>
                            )}
                            <button
                              className="btn btn-secondary btn-sm"
                              title="Stock History"
                              onClick={() => openMovements(p)}
                            >
                              <History size={13} />
                            </button>
                            {isAdmin && (
                              <button
                                className="btn btn-danger btn-sm"
                                title="Delete Product"
                                onClick={() =>
                                  setDeleteTarget({
                                    mode: 'delete',
                                    entityType: 'product',
                                    ids: [p.id],
                                    label: p.name,
                                  })
                                }
                              >
                                <Trash2 size={13} />
                              </button>
                            )}
                          </div>
                        ) : (
                          <div className="flex gap-2">
                            <button
                              className="btn btn-primary btn-sm"
                              onClick={() => handleRestoreProducts([p.id])}
                            >
                              <RotateCcw size={13} /> Restore
                            </button>
                            <button
                              className="btn btn-danger btn-sm"
                              onClick={() =>
                                setDeleteTarget({
                                  mode: 'purge',
                                  entityType: 'product',
                                  ids: [p.id],
                                  label: p.name,
                                })
                              }
                            >
                              <Trash2 size={13} /> Purge
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showAddModal && (
        <AddProductModal
          productTypes={productTypes}
          isAdmin={isAdmin}
          onClose={() => setShowAddModal(false)}
          onSaved={(result, openLabelsAfter) => {
            setShowAddModal(false);
            loadAll();
            if (!openLabelsAfter || !result) return;
            const labelList = Array.isArray(result.labelItems)
              ? result.labelItems
              : (result.variants || []).map((v) => ({
                  variant_id: v.id,
                  barcode: v.barcode,
                  name: result.name,
                  size: v.size,
                  colour: v.colour,
                  mrp: v.mrp,
                  selling_price: v.selling_price,
                  copies: Math.max(1, v.stock_qty || 1),
                }));
            if (labelList.length > 0) setLabelModalItems(labelList);
          }}
        />
      )}

      {editingProduct && (
        <EditProductModal
          product={editingProduct}
          productTypes={productTypes}
          isAdmin={isAdmin}
          onClose={() => setEditingProduct(null)}
          onSaved={() => {
            setEditingProduct(null);
            loadAll();
          }}
        />
      )}

      {stockModalVariant && (
        <StockAdjustModal
          product={stockModalVariant.product}
          variant={stockModalVariant.variant}
          onClose={() => setStockModalVariant(null)}
          onSaved={() => {
            setStockModalVariant(null);
            loadAll();
          }}
        />
      )}

      {movementsModal && (
        <div className="modal-backdrop">
          <div className="modal modal-lg">
            <div className="modal-header">
              <h3>History — {movementsModal.product.name}</h3>
              <button className="btn btn-ghost btn-sm" onClick={() => setMovementsModal(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {isAdmin && (
                <div className="tabs">
                  <button
                    type="button"
                    className={`tab-btn ${movementsModal.tab !== 'purchases' ? 'active' : ''}`}
                    onClick={() => setMovementsModal((m) => ({ ...m, tab: 'movements' }))}
                  >
                    Stock Movements
                  </button>
                  <button
                    type="button"
                    className={`tab-btn ${movementsModal.tab === 'purchases' ? 'active' : ''}`}
                    onClick={() => setMovementsModal((m) => ({ ...m, tab: 'purchases' }))}
                  >
                    Purchase History &amp; Stock Lots
                  </button>
                </div>
              )}

              {movementsModal.tab !== 'purchases' ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Variant</th>
                        <th>Type</th>
                        <th>Change</th>
                        <th>Before → After</th>
                        <th>Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {movementsModal.movements.map((m) => (
                        <tr key={m.id}>
                          <td>{m.created_at}</td>
                          <td>{[m.size, m.colour].filter(Boolean).join(' | ') || m.barcode}</td>
                          <td>
                            <span className="badge badge-brown">{m.movement_type}</span>
                          </td>
                          <td style={{ fontWeight: 700, color: m.qty_change >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                            {m.qty_change > 0 ? `+${m.qty_change}` : m.qty_change}
                          </td>
                          <td>
                            {m.stock_before} → {m.stock_after}
                          </td>
                          <td>{m.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Purchase Date</th>
                          <th>Purchase No</th>
                          <th>Supplier</th>
                          <th>Bill Type</th>
                          <th>Variant</th>
                          <th>Qty</th>
                          <th>Cost (Excl GST)</th>
                          <th>Remaining Lot</th>
                        </tr>
                      </thead>
                      <tbody>
                        {movementsModal.purchases.length === 0 ? (
                          <tr>
                            <td colSpan={8} className="text-muted">No recorded purchase bills for this product.</td>
                          </tr>
                        ) : (
                          movementsModal.purchases.map((pur) => (
                            <tr key={pur.id}>
                              <td>{pur.purchase_date}</td>
                              <td><strong>{pur.purchase_no}</strong></td>
                              <td>{pur.supplier_name}</td>
                              <td>
                                <span className={`badge ${pur.bill_type === 'estimate' ? 'badge-warning' : 'badge-success'}`}>
                                  {pur.bill_type?.toUpperCase()}
                                </span>
                              </td>
                              <td>{[pur.size, pur.colour].filter(Boolean).join(' | ') || pur.barcode}</td>
                              <td>{pur.qty}</td>
                              <td>₹{Number(pur.unit_cost_excl_gst || pur.cost_price || 0).toFixed(2)}</td>
                              <td>{pur.lot_remaining}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Open Lot ID</th>
                          <th>Source Type</th>
                          <th>Purchase Date</th>
                          <th>Variant</th>
                          <th>Qty In / Rem</th>
                          <th>Unit Cost</th>
                        </tr>
                      </thead>
                      <tbody>
                        {movementsModal.lots.map((l) => (
                          <tr key={l.id}>
                            <td>#{l.id} {l.is_opening ? '(Opening)' : ''}</td>
                            <td>
                              <span className={`badge ${l.bill_type === 'estimate' ? 'badge-warning' : 'badge-success'}`}>
                                {l.bill_type?.toUpperCase()}
                              </span>
                            </td>
                            <td>{l.purchase_date}</td>
                            <td>{[l.size, l.colour].filter(Boolean).join(' | ') || l.barcode}</td>
                            <td>{l.qty_remaining} / {l.qty_in}</td>
                            <td>₹{Number(l.unit_cost || 0).toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {labelModalItems && (
        <BarcodeLabelModal
          items={labelModalItems}
          settings={settings}
          onClose={() => setLabelModalItems(null)}
        />
      )}

      {showImportModal && (
        <BulkImportModal
          productTypes={productTypes}
          onClose={() => setShowImportModal(false)}
          onImported={() => {
            setShowImportModal(false);
            loadAll();
          }}
        />
      )}

      <AdminDeleteModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDone={() => {
          setDeleteTarget(null);
          loadAll();
        }}
      />
    </div>
  );
}

function AddProductModal({ productTypes, isAdmin, onClose, onSaved }) {
  const [selectedTypeId, setSelectedTypeId] = useState(
    productTypes[0]?.id ? String(productTypes[0].id) : ''
  );
  const selectedType = productTypes.find((t) => String(t.id) === String(selectedTypeId));

  // Merged Purchase Header (Admin sees supplier details; Staff picks Bill Type only)
  const [suppliers, setSuppliers] = useState([]);
  const [supplierName, setSupplierName] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(new Date().toISOString().slice(0, 10));
  const [purchaseBillType, setPurchaseBillType] = useState('gst');
  const [paymentStatus, setPaymentStatus] = useState('paid');
  const [amountPaid, setAmountPaid] = useState('');
  const [paymentMode, setPaymentMode] = useState('cash');
  const [purchaseNotes, setPurchaseNotes] = useState('');

  // Quick-add supplier inline
  const [showQuickSupplier, setShowQuickSupplier] = useState(false);
  const [newSupName, setNewSupName] = useState('');
  const [newSupPhone, setNewSupPhone] = useState('');

  // Queued lines on this purchase bill
  const [queuedLines, setQueuedLines] = useState([]);

  // Manufacturer-barcode scan-first flow (Cosmetics)
  const barcodeRef = useRef(null);
  const variantBarcodeRefs = useRef({});
  const [barcode, setBarcode] = useState('');
  const [barcodeChecked, setBarcodeChecked] = useState(false);
  const [existingMatch, setExistingMatch] = useState(null);
  const [addStockQty, setAddStockQty] = useState('1');
  const [addStockCost, setAddStockCost] = useState('');

  // Product fields
  const [name, setName] = useState('');
  const [brand, setBrand] = useState('');
  const [category, setCategory] = useState('');
  const [fabric, setFabric] = useState('');
  const [itemCode, setItemCode] = useState('');
  const [hsnCode, setHsnCode] = useState('');
  const [costPrice, setCostPrice] = useState('');
  const [costIncludesGst, setCostIncludesGst] = useState(false);
  const [purchaseGstRate, setPurchaseGstRate] = useState('0');
  const [mrp, setMrp] = useState('');
  const [sellingPrice, setSellingPrice] = useState('');
  const [stockQty, setStockQty] = useState('1');
  const [lowStockAlert, setLowStockAlert] = useState('5');
  const [batchNo, setBatchNo] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [gstOverride, setGstOverride] = useState('');

  // Undergarments variants + Bulk grid
  const [variants, setVariants] = useState([]);
  const [showBulkGrid, setShowBulkGrid] = useState(false);
  const [bulkSizes, setBulkSizes] = useState(['32B', '34B', '36B']);
  const [bulkColours, setBulkColours] = useState(['Black', 'Skin', 'White']);
  const [customSize, setCustomSize] = useState('');
  const [customColour, setCustomColour] = useState('');
  const [bulkStockMap, setBulkStockMap] = useState({});

  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (isAdmin) {
      api
        .get('/purchases/suppliers')
        .then((res) => setSuppliers(res.data.suppliers || []))
        .catch(() => {});
    }
  }, [isAdmin]);

  useEffect(() => {
    setBarcode('');
    setBarcodeChecked(false);
    setExistingMatch(null);
    setVariants([]);
    if (selectedType?.has_manufacturer_barcode) {
      setTimeout(() => barcodeRef.current?.focus(), 60);
    }
  }, [selectedTypeId]);

  const focusVariantBarcode = (idx) => {
    setTimeout(() => {
      const el = variantBarcodeRefs.current[idx];
      if (el) {
        el.focus();
        el.select();
      }
    }, 20);
  };

  const handleQuickAddSupplier = async () => {
    if (!newSupName.trim()) return toast.error('Supplier name is required');
    try {
      const { data } = await api.post('/purchases/suppliers', {
        name: newSupName.trim(),
        phone: newSupPhone.trim(),
      });
      setSuppliers((prev) => [...prev, data.supplier]);
      setSupplierName(data.supplier.name);
      setSupplierPhone(data.supplier.phone || '');
      setNewSupName('');
      setNewSupPhone('');
      setShowQuickSupplier(false);
      toast.success('Supplier added');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not add supplier');
    }
  };

  const resetItemFields = () => {
    setBarcode('');
    setBarcodeChecked(false);
    setExistingMatch(null);
    setAddStockQty('1');
    setAddStockCost('');
    setName('');
    setBrand('');
    setCategory('');
    setFabric('');
    setItemCode('');
    setHsnCode('');
    setCostPrice('');
    setMrp('');
    setSellingPrice('');
    setStockQty('1');
    setBatchNo('');
    setExpiryDate('');
    setGstOverride('');
    setVariants([]);
  };

  const checkManufacturerBarcode = async (e) => {
    if (e) e.preventDefault();
    const code = barcode.trim();
    if (!code) {
      toast.error('Please scan or enter a barcode first');
      return;
    }
    try {
      const { data } = await api.get('/products/lookup', { params: { barcode: code } });
      setExistingMatch(data);
      setBarcodeChecked(true);
    } catch (err) {
      if (err.response?.status === 404) {
        setExistingMatch(null);
        setBarcodeChecked(true);
        if (selectedType?.has_variants || selectedType?.has_manufacturer_barcode) {
          const isCosm = Boolean(selectedType?.has_manufacturer_barcode);
          let focusTop = !isCosm;
          setVariants((prev) => {
            if (prev.some((x) => String(x.barcode || '').trim() === code)) {
              toast('This barcode / QR is already in a row below');
              return prev;
            }
            const emptyIdx = prev.findIndex((x) => !String(x.barcode || '').trim());
            if (emptyIdx >= 0) {
              return prev.map((x, i) => (i === emptyIdx ? { ...x, barcode: code } : x));
            }
            if (isCosm && prev.length === 0) {
              return [
                { size: '', colour: '', barcode: code, stock_qty: 1 },
                { size: '', colour: '', barcode: '', stock_qty: 1 },
              ];
            }
            return [...prev, { size: '', colour: '', barcode: code, stock_qty: 1 }];
          });
          setBarcode('');
          if (isCosm) {
            toast.success(`Barcode "${code}" added — scan more barcodes below or fill product details`);
          } else {
            toast.success(`QR "${code}" added to variant row — fill size, colour & stock below`);
          }
          if (focusTop) {
            setTimeout(() => barcodeRef.current?.focus(), 20);
          }
        } else {
          toast('New barcode — enter product details below', { icon: '✨' });
        }
      } else {
        toast.error(err.response?.data?.error || 'Lookup failed');
      }
    }
  };

  const handleAddStockToExisting = async (queueOnly = false) => {
    const qty = parseInt(addStockQty, 10);
    if (!Number.isInteger(qty) || qty <= 0) {
      toast.error('Enter a valid positive quantity');
      return;
    }
    const line = {
      _label: `${existingMatch.product.name} (${existingMatch.variant.barcode}) × ${qty}`,
      variant_id: existingMatch.variant.id,
      qty,
      cost_price: Number(addStockCost || costPrice || 0),
      cost_includes_gst: costIncludesGst,
      purchase_gst_rate: Number(purchaseGstRate || 0),
    };
    if (queueOnly) {
      setQueuedLines((prev) => [...prev, line]);
      toast.success('Added restock line to purchase bill');
      resetItemFields();
      return;
    }
    setSaving(true);
    try {
      await api.post('/purchases/merged', {
        supplier_name: supplierName.trim() || undefined,
        supplier_phone: supplierPhone.trim(),
        supplier_invoice_no: supplierInvoiceNo.trim(),
        purchase_date: purchaseDate,
        bill_type: purchaseBillType,
        payment_status: paymentStatus,
        amount_paid: paymentStatus === 'partial' ? Number(amountPaid || 0) : undefined,
        payment_mode: paymentMode,
        notes: purchaseNotes.trim(),
        lines: [...queuedLines, line],
      });
      toast.success(`Added ${qty} stock (${purchaseBillType.toUpperCase()} lot) to ${existingMatch.product.name}`);
      onSaved(null, false);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to add stock');
    } finally {
      setSaving(false);
    }
  };

  const toggleBulkSize = (s) => {
    setBulkSizes((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  };
  const toggleBulkColour = (c) => {
    setBulkColours((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]));
  };

  const applyBulkGrid = () => {
    const created = [];
    for (const s of bulkSizes) {
      for (const c of bulkColours) {
        const key = `${s}__${c}`;
        const qty = parseInt(bulkStockMap[key] ?? '0', 10) || 0;
        created.push({
          size: s,
          colour: c,
          stock_qty: qty,
        });
      }
    }
    if (!created.length) {
      toast.error('Select at least one size and colour');
      return;
    }
    setVariants(created);
    setShowBulkGrid(false);
    toast.success(`Prepared ${created.length} variants`);
  };

  const buildCurrentProductLine = () => {
    if (!name.trim()) {
      toast.error('Product name is required');
      return null;
    }
    if (selectedType?.has_variants && variants.length === 0) {
      toast.error('Add at least one size/colour variant');
      return null;
    }
    const nonEmptyCosmeticVariants = selectedType?.has_manufacturer_barcode
      ? variants
          .filter((v) => String(v.barcode || '').trim())
          .map((v) => ({
            ...v,
            barcode: String(v.barcode).trim(),
            batch_no: v.batch_no ?? batchNo.trim(),
            expiry_date: v.expiry_date ?? expiryDate.trim(),
          }))
      : [];
    if (selectedType?.has_manufacturer_barcode && nonEmptyCosmeticVariants.length === 0 && !barcode.trim()) {
      toast.error('Scan at least one barcode for this product');
      return null;
    }
    if (nonEmptyCosmeticVariants.length > 0) {
      const seen = new Set();
      for (const v of nonEmptyCosmeticVariants) {
        if (seen.has(v.barcode)) {
          toast.error(`Duplicate barcode "${v.barcode}" in rows`);
          return null;
        }
        seen.add(v.barcode);
      }
    }
    return {
      _label: `${name.trim()} (${selectedType?.name || ''})`,
      product_type_id: Number(selectedTypeId),
      name: name.trim(),
      brand: brand.trim(),
      category: category.trim(),
      fabric: fabric.trim(),
      item_code: itemCode.trim(),
      hsn_code: hsnCode.trim(),
      cost_price: Number(costPrice || 0),
      cost_includes_gst: costIncludesGst,
      purchase_gst_rate: Number(purchaseGstRate || 0),
      mrp: Number(mrp || sellingPrice || 0),
      selling_price: Number(sellingPrice || mrp || 0),
      low_stock_alert: parseInt(lowStockAlert || '5', 10),
      gst_rate_override: gstOverride === '' ? null : Number(gstOverride),
      barcode: barcode.trim() || undefined,
      qty: parseInt(stockQty || '0', 10),
      stock_qty: parseInt(stockQty || '0', 10),
      batch_no: batchNo.trim(),
      expiry_date: expiryDate.trim(),
      variants: selectedType?.has_variants
        ? variants.map((v) => ({ ...v, barcode: v.barcode ? String(v.barcode).trim() : undefined }))
        : selectedType?.has_manufacturer_barcode && nonEmptyCosmeticVariants.length > 0
          ? nonEmptyCosmeticVariants
          : undefined,
    };
  };

  const handleQueueCurrentLine = () => {
    const line = buildCurrentProductLine();
    if (!line) return;
    setQueuedLines((prev) => [...prev, line]);
    toast.success(`Queued "${line.name}" onto this purchase bill`);
    resetItemFields();
  };

  const handleSaveProduct = async (e, printLabels = false) => {
    if (e) e.preventDefault();
    let finalLines = [...queuedLines];
    if (name.trim()) {
      const current = buildCurrentProductLine();
      if (!current) return;
      finalLines.push(current);
    }
    if (finalLines.length === 0) {
      toast.error('Enter product details or queue at least one item');
      return;
    }

    setSaving(true);
    try {
      const { data } = await api.post('/purchases/merged', {
        supplier_name: supplierName.trim() || undefined,
        supplier_phone: supplierPhone.trim(),
        supplier_invoice_no: supplierInvoiceNo.trim(),
        purchase_date: purchaseDate,
        bill_type: purchaseBillType,
        payment_status: paymentStatus,
        amount_paid: paymentStatus === 'partial' ? Number(amountPaid || 0) : undefined,
        payment_mode: paymentMode,
        notes: purchaseNotes.trim(),
        lines: finalLines,
      });
      toast.success(
        isAdmin && data.purchase
          ? `Saved ${data.purchase.purchase_no} (${purchaseBillType.toUpperCase()}) & inventory updated`
          : 'Saved to inventory!'
      );
      onSaved({ labelItems: data.label_items || [], products: data.products || [] }, printLabels);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const isCosmeticFlow = Boolean(selectedType?.has_manufacturer_barcode);
  const isVariantFlow = Boolean(selectedType?.has_variants);

  return (
    <div className="modal-backdrop">
      <div className="modal modal-lg">
        <div className="modal-header">
          <h3>Add Product / Stock &amp; Purchase Entry</h3>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Purchase / Stock-In Header */}
          <div className="card-soft">
            <div className="flex-between mb-2">
              <strong style={{ fontSize: 13 }}>Purchase &amp; Lot Details</strong>
              <div className="flex gap-2" style={{ alignItems: 'center' }}>
                <span style={{ fontSize: 12, fontWeight: 600 }}>Bill Type *:</span>
                <button
                  type="button"
                  className={`btn btn-sm ${purchaseBillType === 'gst' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setPurchaseBillType('gst')}
                >
                  GST Purchase
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${purchaseBillType === 'estimate' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setPurchaseBillType('estimate')}
                >
                  Estimated Purchase
                </button>
              </div>
            </div>

            {isAdmin && (
              <>
                <div className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
                  <div className="form-group">
                    <label>
                      Supplier{' '}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ padding: '0 4px', fontSize: 11 }}
                        onClick={() => setShowQuickSupplier((v) => !v)}
                      >
                        + Quick Add
                      </button>
                    </label>
                    <input
                      className="input"
                      list="kc-supplier-list"
                      value={supplierName}
                      onChange={(e) => {
                        setSupplierName(e.target.value);
                        const match = suppliers.find((s) => s.name === e.target.value);
                        if (match?.phone) setSupplierPhone(match.phone);
                      }}
                      placeholder="Type or select supplier"
                    />
                    <datalist id="kc-supplier-list">
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.name} />
                      ))}
                    </datalist>
                  </div>
                  <div className="form-group">
                    <label>Supplier Invoice No</label>
                    <input className="input" value={supplierInvoiceNo} onChange={(e) => setSupplierInvoiceNo(e.target.value)} />
                  </div>
                  <div className="form-group">
                    <label>Purchase Date</label>
                    <input className="input" type="date" value={purchaseDate} onChange={(e) => setPurchaseDate(e.target.value)} />
                  </div>
                  <div className="form-group">
                    <label>Payment Status</label>
                    <select className="select" value={paymentStatus} onChange={(e) => setPaymentStatus(e.target.value)}>
                      <option value="paid">Paid</option>
                      <option value="partial">Partial</option>
                      <option value="unpaid">Unpaid</option>
                    </select>
                  </div>
                  {paymentStatus === 'partial' && (
                    <div className="form-group">
                      <label>Amount Paid (₹)</label>
                      <input className="input" type="number" step="0.01" value={amountPaid} onChange={(e) => setAmountPaid(e.target.value)} />
                    </div>
                  )}
                  <div className="form-group">
                    <label>Payment Mode</label>
                    <select className="select" value={paymentMode} onChange={(e) => setPaymentMode(e.target.value)}>
                      <option value="cash">Cash</option>
                      <option value="upi">UPI</option>
                      <option value="bank">Bank / NEFT</option>
                      <option value="credit">Credit</option>
                    </select>
                  </div>
                </div>

                {showQuickSupplier && (
                  <div className="flex gap-2 mt-2" style={{ alignItems: 'flex-end' }}>
                    <input
                      className="input"
                      placeholder="New supplier name *"
                      value={newSupName}
                      onChange={(e) => setNewSupName(e.target.value)}
                    />
                    <input
                      className="input"
                      placeholder="Phone"
                      value={newSupPhone}
                      onChange={(e) => setNewSupPhone(e.target.value)}
                    />
                    <button type="button" className="btn btn-primary btn-sm" onClick={handleQuickAddSupplier}>
                      Save Supplier
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          {queuedLines.length > 0 && (
            <div className="banner-info">
              <strong>Queued Items on This Purchase ({queuedLines.length}):</strong>
              <ul style={{ margin: '6px 0 0 18px', fontSize: 12.5 }}>
                {queuedLines.map((l, idx) => (
                  <li key={idx}>
                    {l._label}{' '}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setQueuedLines((p) => p.filter((_, i) => i !== idx))}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="form-group">
            <label>Product Type</label>
            <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
              {productTypes.map((pt) => (
                <button
                  key={pt.id}
                  type="button"
                  className={`tab-btn ${String(pt.id) === String(selectedTypeId) ? 'active' : ''}`}
                  onClick={() => setSelectedTypeId(String(pt.id))}
                >
                  {pt.name}
                </button>
              ))}
            </div>
          </div>

          {(isCosmeticFlow || isVariantFlow) && (
            <div className="card-soft">
              <form onSubmit={checkManufacturerBarcode} className="flex gap-2" style={{ alignItems: 'flex-end' }}>
                <div className="form-group" style={{ flex: 1 }}>
                  <label>
                    {isCosmeticFlow
                      ? 'Scan Manufacturer Barcode First'
                      : 'Already have QR / Barcode? Scan to Restock or Pre-fill Variant (optional)'}
                  </label>
                  <input
                    ref={barcodeRef}
                    className="input"
                    value={barcode}
                    onChange={(e) => {
                      setBarcode(e.target.value);
                      if (existingMatch || variants.length === 0) {
                        setBarcodeChecked(false);
                        setExistingMatch(null);
                      }
                    }}
                    placeholder={
                      isCosmeticFlow
                        ? 'Scan or type barcode and press Enter...'
                        : 'Optional: scan product QR / barcode to restock existing or pre-fill new variant...'
                    }
                    autoFocus={isCosmeticFlow}
                  />
                </div>
                <button type="submit" className="btn btn-primary">
                  Check Barcode / QR
                </button>
              </form>

              {barcodeChecked && existingMatch && (
                <div className="banner-info mt-3">
                  <strong>Product Already Exists:</strong> {existingMatch.product.name}
                  {existingMatch.variant?.variant_label ? ` (${existingMatch.variant.variant_label})` : ''} (Current Stock:{' '}
                  <strong>{existingMatch.variant.stock_qty}</strong>)
                  <div className="form-grid mt-2">
                    <div className="form-group">
                      <label>Add Stock Quantity</label>
                      <input
                        className="input"
                        type="number"
                        min={1}
                        value={addStockQty}
                        onChange={(e) => setAddStockQty(e.target.value)}
                      />
                    </div>
                    <div className="form-group">
                      <label>Purchase Cost (₹)</label>
                      <input
                        className="input"
                        type="number"
                        step="0.01"
                        value={addStockCost}
                        onChange={(e) => setAddStockCost(e.target.value)}
                        placeholder="Write-only purchase cost"
                      />
                    </div>
                  </div>
                  <div className="flex gap-2 mt-2">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => handleAddStockToExisting(false)}
                      disabled={saving}
                    >
                      <PackagePlus size={15} /> Save Purchase &amp; Add Stock
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => handleAddStockToExisting(true)}
                      disabled={saving}
                    >
                      + Queue &amp; Add More
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {(!isCosmeticFlow || (barcodeChecked && !existingMatch)) && (
            <form id="add-product-form" onSubmit={(e) => handleSaveProduct(e, false)}>
              <div className="form-grid">
                <div className="form-group">
                  <label>Product Name *</label>
                  <input className="input" value={name} onChange={(e) => setName(e.target.value)} required />
                </div>
                <div className="form-group">
                  <label>Brand</label>
                  <input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} />
                </div>
                <div className="form-group">
                  <label>Category</label>
                  <input
                    className="input"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    placeholder={isVariantFlow ? 'Bra / Panty / Briefs / Vest / Thermal' : 'Category'}
                  />
                </div>
                <div className="form-group">
                  <label>HSN Number</label>
                  <input
                    className="input"
                    value={hsnCode}
                    onChange={(e) => setHsnCode(e.target.value)}
                    placeholder="e.g. 3304 (Cosmetics) / 6212 (Garments)"
                  />
                </div>
                {isVariantFlow && (
                  <div className="form-group">
                    <label>Fabric (optional)</label>
                    <input
                      className="input"
                      value={fabric}
                      onChange={(e) => setFabric(e.target.value)}
                      placeholder="Cotton, Modal, Lace..."
                    />
                  </div>
                )}
                <div className="form-group">
                  <label>Cost Price (₹)</label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    value={costPrice}
                    onChange={(e) => setCostPrice(e.target.value)}
                  />
                  <label className="flex gap-2 mt-1" style={{ alignItems: 'center', fontSize: 11.5 }}>
                    <input
                      type="checkbox"
                      checked={costIncludesGst}
                      onChange={(e) => setCostIncludesGst(e.target.checked)}
                    />
                    Includes GST
                    {costIncludesGst && (
                      <input
                        className="input"
                        type="number"
                        step="0.1"
                        style={{ width: 58, padding: '2px 6px' }}
                        value={purchaseGstRate}
                        onChange={(e) => setPurchaseGstRate(e.target.value)}
                        placeholder="GST %"
                      />
                    )}
                  </label>
                </div>
                <div className="form-group">
                  <label>MRP (₹)</label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    value={mrp}
                    onChange={(e) => setMrp(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label>Selling Price (₹) *</label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    value={sellingPrice}
                    onChange={(e) => setSellingPrice(e.target.value)}
                    required
                  />
                </div>
                <div className="form-group">
                  <label>GST Override % (optional)</label>
                  <input
                    className="input"
                    type="number"
                    step="0.1"
                    value={gstOverride}
                    onChange={(e) => setGstOverride(e.target.value)}
                    placeholder={`Default (${selectedType?.slab_enabled ? 'Slab' : `${selectedType?.default_gst_pct}%`})`}
                  />
                </div>
                <div className="form-group">
                  <label>Low Stock Alert</label>
                  <input
                    className="input"
                    type="number"
                    value={lowStockAlert}
                    onChange={(e) => setLowStockAlert(e.target.value)}
                  />
                </div>

                {!isVariantFlow && (
                  <>
                    {!(isCosmeticFlow && variants.length > 0) && (
                      <div className="form-group">
                        <label>Opening Stock Qty</label>
                        <input
                          className="input"
                          type="number"
                          min={0}
                          value={stockQty}
                          onChange={(e) => setStockQty(e.target.value)}
                        />
                      </div>
                    )}
                    {!isCosmeticFlow && (
                      <div className="form-group">
                        <label>Existing Barcode / QR (optional)</label>
                        <input
                          className="input"
                          value={barcode}
                          onChange={(e) => setBarcode(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') e.preventDefault();
                          }}
                          placeholder="Scan QR or leave blank to auto-generate"
                        />
                      </div>
                    )}
                    {isCosmeticFlow && (
                      <>
                        <div className="form-group">
                          <label>Batch No (optional)</label>
                          <input className="input" value={batchNo} onChange={(e) => setBatchNo(e.target.value)} />
                        </div>
                        <div className="form-group">
                          <label>Expiry Date (optional)</label>
                          <input
                            className="input"
                            type="date"
                            value={expiryDate}
                            onChange={(e) => setExpiryDate(e.target.value)}
                          />
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>

              {(isVariantFlow || isCosmeticFlow) && (
                <div className="card-soft mt-3">
                  <div className="flex-between mb-2">
                    <strong>
                      {isCosmeticFlow
                        ? `Scanned Barcodes / Pieces (${variants.filter((v) => String(v.barcode || '').trim()).length})`
                        : `Size & Colour Variants (${variants.length})`}
                    </strong>
                    <div className="flex gap-2">
                      {isVariantFlow && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setShowBulkGrid((v) => !v)}
                        >
                          <Grid size={14} /> Bulk Create Variants
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          const nextIdx = variants.length;
                          setVariants((prev) => [...prev, { size: '', colour: '', barcode: '', stock_qty: 1 }]);
                          focusVariantBarcode(nextIdx);
                        }}
                      >
                        <Plus size={14} /> {isCosmeticFlow ? 'Add Barcode Row' : 'Add Variant Row'}
                      </button>
                    </div>
                  </div>
                  <div className="text-muted mb-2" style={{ fontSize: 12 }}>
                    Tip: Click a barcode field and scan continuously — pressing Enter automatically shifts to the next row.
                  </div>

                  {isVariantFlow && showBulkGrid && (
                    <div className="card mb-3" style={{ background: '#fff' }}>
                      <div className="mb-2">
                        <strong style={{ fontSize: 12 }}>Select Sizes:</strong>
                        <div className="flex gap-2 mt-2" style={{ flexWrap: 'wrap' }}>
                          {DEFAULT_SIZES.map((s) => (
                            <button
                              key={s}
                              type="button"
                              className={`btn btn-sm ${bulkSizes.includes(s) ? 'btn-primary' : 'btn-secondary'}`}
                              onClick={() => toggleBulkSize(s)}
                            >
                              {s}
                            </button>
                          ))}
                          <input
                            className="input"
                            style={{ width: 90 }}
                            placeholder="Custom..."
                            value={customSize}
                            onChange={(e) => setCustomSize(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              if (customSize.trim() && !bulkSizes.includes(customSize.trim())) {
                                setBulkSizes((p) => [...p, customSize.trim()]);
                                setCustomSize('');
                              }
                            }}
                          >
                            + Size
                          </button>
                        </div>
                      </div>

                      <div className="mb-2">
                        <strong style={{ fontSize: 12 }}>Select Colours:</strong>
                        <div className="flex gap-2 mt-2" style={{ flexWrap: 'wrap' }}>
                          {DEFAULT_COLOURS.map((c) => (
                            <button
                              key={c}
                              type="button"
                              className={`btn btn-sm ${bulkColours.includes(c) ? 'btn-primary' : 'btn-secondary'}`}
                              onClick={() => toggleBulkColour(c)}
                            >
                              {c}
                            </button>
                          ))}
                          <input
                            className="input"
                            style={{ width: 100 }}
                            placeholder="Custom..."
                            value={customColour}
                            onChange={(e) => setCustomColour(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => {
                              if (customColour.trim() && !bulkColours.includes(customColour.trim())) {
                                setBulkColours((p) => [...p, customColour.trim()]);
                                setCustomColour('');
                              }
                            }}
                          >
                            + Colour
                          </button>
                        </div>
                      </div>

                      <div className="table-wrap mt-2">
                        <table>
                          <thead>
                            <tr>
                              <th>Size \ Colour</th>
                              {bulkColours.map((c) => (
                                <th key={c}>{c}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {bulkSizes.map((s) => (
                              <tr key={s}>
                                <td>
                                  <strong>{s}</strong>
                                </td>
                                {bulkColours.map((c) => {
                                  const key = `${s}__${c}`;
                                  return (
                                    <td key={c}>
                                      <input
                                        className="input"
                                        type="number"
                                        min={0}
                                        style={{ width: 68 }}
                                        value={bulkStockMap[key] ?? '0'}
                                        onChange={(e) =>
                                          setBulkStockMap((p) => ({ ...p, [key]: e.target.value }))
                                        }
                                      />
                                    </td>
                                  );
                                })}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="mt-2 text-right">
                        <button type="button" className="btn btn-primary btn-sm" onClick={applyBulkGrid}>
                          Apply Variants Grid
                        </button>
                      </div>
                    </div>
                  )}

                  {variants.length > 0 && (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>{isCosmeticFlow ? 'Shade / Size (opt.)' : 'Size'}</th>
                            <th>{isCosmeticFlow ? 'Colour / Tone (opt.)' : 'Colour'}</th>
                            <th>{isCosmeticFlow ? 'Barcode * (scan regularly)' : 'Existing Barcode / QR (optional)'}</th>
                            <th>Stock Qty</th>
                            <th></th>
                          </tr>
                        </thead>
                        <tbody>
                          {variants.map((v, idx) => (
                            <tr key={idx}>
                              <td>
                                <input
                                  className="input"
                                  value={v.size}
                                  placeholder={isCosmeticFlow ? 'e.g. Ivory 110' : 'e.g. 34B'}
                                  onChange={(e) =>
                                    setVariants((p) =>
                                      p.map((x, i) => (i === idx ? { ...x, size: e.target.value } : x))
                                    )
                                  }
                                />
                              </td>
                              <td>
                                <input
                                  className="input"
                                  value={v.colour}
                                  placeholder="e.g. Black"
                                  onChange={(e) =>
                                    setVariants((p) =>
                                      p.map((x, i) => (i === idx ? { ...x, colour: e.target.value } : x))
                                    )
                                  }
                                />
                              </td>
                              <td>
                                <input
                                  ref={(el) => {
                                    variantBarcodeRefs.current[idx] = el;
                                  }}
                                  className="input"
                                  value={v.barcode || ''}
                                  placeholder={isCosmeticFlow ? 'Scan barcode & Enter' : 'Scan QR or auto'}
                                  onKeyDown={(e) => {
                                    if (e.key !== 'Enter') return;
                                    e.preventDefault();
                                    const currentCode = String(v.barcode || '').trim();
                                    if (currentCode) {
                                      const dupIdx = variants.findIndex(
                                        (x, i) => i !== idx && String(x.barcode || '').trim() === currentCode
                                      );
                                      if (dupIdx >= 0) {
                                        toast.error(`Barcode "${currentCode}" already exists in row ${dupIdx + 1}`);
                                        focusVariantBarcode(idx);
                                        return;
                                      }
                                    }
                                    if (idx + 1 < variants.length) {
                                      focusVariantBarcode(idx + 1);
                                    } else if (isCosmeticFlow && currentCode) {
                                      setVariants((prev) => [
                                        ...prev,
                                        { size: '', colour: '', barcode: '', stock_qty: 1 },
                                      ]);
                                      focusVariantBarcode(idx + 1);
                                    }
                                  }}
                                  onChange={(e) =>
                                    setVariants((p) =>
                                      p.map((x, i) => (i === idx ? { ...x, barcode: e.target.value } : x))
                                    )
                                  }
                                />
                              </td>
                              <td>
                                <input
                                  className="input"
                                  type="number"
                                  min={0}
                                  value={v.stock_qty}
                                  onChange={(e) =>
                                    setVariants((p) =>
                                      p.map((x, i) => (i === idx ? { ...x, stock_qty: e.target.value } : x))
                                    )
                                  }
                                />
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  onClick={() => setVariants((p) => p.filter((_, i) => i !== idx))}
                                >
                                  <X size={14} />
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </form>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          {(!isCosmeticFlow || (barcodeChecked && !existingMatch)) && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={saving}
              onClick={handleQueueCurrentLine}
            >
              + Add Line to Bill
            </button>
          )}
          {((!isCosmeticFlow || (barcodeChecked && !existingMatch)) || queuedLines.length > 0) && (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={saving}
                onClick={(e) => handleSaveProduct(e, false)}
              >
                Save {queuedLines.length > 0 ? `All (${queuedLines.length + (name.trim() ? 1 : 0)})` : 'Product & Stock'}
              </button>
              {!isCosmeticFlow && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={saving}
                  onClick={(e) => handleSaveProduct(e, true)}
                >
                  <Printer size={15} /> Save &amp; Print Labels
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function EditProductModal({ product, productTypes, isAdmin, onClose, onSaved }) {
  const [name, setName] = useState(product.name || '');
  const [brand, setBrand] = useState(product.brand || '');
  const [category, setCategory] = useState(product.category || '');
  const [fabric, setFabric] = useState(product.fabric || '');
  const [hsnCode, setHsnCode] = useState(product.hsn_code || '');
  const [costPrice, setCostPrice] = useState(String(product.cost_price ?? 0));
  const [mrp, setMrp] = useState(String(product.mrp ?? 0));
  const [sellingPrice, setSellingPrice] = useState(String(product.selling_price ?? 0));
  const [gstOverride, setGstOverride] = useState(
    product.gst_rate_override !== null && product.gst_rate_override !== undefined
      ? String(product.gst_rate_override)
      : ''
  );
  const [variants, setVariants] = useState(product.variants || []);
  const editVariantBarcodeRefs = useRef({});
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        name,
        brand,
        category,
        fabric,
        hsn_code: hsnCode.trim(),
        mrp: Number(mrp),
        selling_price: Number(sellingPrice),
        gst_rate_override: gstOverride === '' ? null : Number(gstOverride),
        variants,
      };
      if (isAdmin) {
        payload.cost_price = Number(costPrice);
      }
      await api.put(`/products/${product.id}`, payload);
      toast.success('Product updated');
      onSaved();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Update failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal modal-lg">
        <div className="modal-header">
          <h3>Edit Product — {product.name}</h3>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="form-grid">
              <div className="form-group">
                <label>Name</label>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} required />
              </div>
              <div className="form-group">
                <label>Brand</label>
                <input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} />
              </div>
              <div className="form-group">
                <label>Category</label>
                <input className="input" value={category} onChange={(e) => setCategory(e.target.value)} />
              </div>
              <div className="form-group">
                <label>HSN Number</label>
                <input
                  className="input"
                  value={hsnCode}
                  onChange={(e) => setHsnCode(e.target.value)}
                  placeholder="Enter HSN Number (e.g. 3304)"
                />
              </div>
              {isAdmin && (
                <div className="form-group">
                  <label>Cost Price</label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    value={costPrice}
                    onChange={(e) => setCostPrice(e.target.value)}
                  />
                </div>
              )}
              <div className="form-group">
                <label>MRP</label>
                <input className="input" type="number" step="0.01" value={mrp} onChange={(e) => setMrp(e.target.value)} />
              </div>
              <div className="form-group">
                <label>Selling Price</label>
                <input
                  className="input"
                  type="number"
                  step="0.01"
                  value={sellingPrice}
                  onChange={(e) => setSellingPrice(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>GST Rate Override %</label>
                <input
                  className="input"
                  type="number"
                  step="0.1"
                  value={gstOverride}
                  onChange={(e) => setGstOverride(e.target.value)}
                  placeholder="Default from type/slab"
                />
              </div>
            </div>

            {variants.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Barcode / QR</th>
                      <th>Size</th>
                      <th>Colour</th>
                      <th>Selling Price</th>
                      <th>Low Stock Alert</th>
                    </tr>
                  </thead>
                  <tbody>
                    {variants.map((v, idx) => (
                      <tr key={v.id || idx}>
                        <td>
                          <input
                            ref={(el) => {
                              editVariantBarcodeRefs.current[idx] = el;
                            }}
                            className="input"
                            value={v.barcode || ''}
                            placeholder="Scan QR or Auto"
                            onKeyDown={(e) => {
                              if (e.key !== 'Enter') return;
                              e.preventDefault();
                              if (idx + 1 < variants.length) {
                                const nextEl = editVariantBarcodeRefs.current[idx + 1];
                                if (nextEl) {
                                  nextEl.focus();
                                  nextEl.select();
                                }
                              }
                            }}
                            onChange={(e) =>
                              setVariants((p) =>
                                p.map((x, i) => (i === idx ? { ...x, barcode: e.target.value } : x))
                              )
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            value={v.size}
                            onChange={(e) =>
                              setVariants((p) =>
                                p.map((x, i) => (i === idx ? { ...x, size: e.target.value } : x))
                              )
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            value={v.colour}
                            onChange={(e) =>
                              setVariants((p) =>
                                p.map((x, i) => (i === idx ? { ...x, colour: e.target.value } : x))
                              )
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            type="number"
                            value={v.selling_price}
                            onChange={(e) =>
                              setVariants((p) =>
                                p.map((x, i) => (i === idx ? { ...x, selling_price: e.target.value } : x))
                              )
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            type="number"
                            value={v.low_stock_alert}
                            onChange={(e) =>
                              setVariants((p) =>
                                p.map((x, i) => (i === idx ? { ...x, low_stock_alert: e.target.value } : x))
                              )
                            }
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function StockAdjustModal({ product, variant, onClose, onSaved }) {
  const [qtyChange, setQtyChange] = useState('1');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const num = parseInt(qtyChange, 10);
    if (!Number.isInteger(num) || num === 0) {
      toast.error('Enter a non-zero integer (+ to add, - to deduct)');
      return;
    }
    if (!reason.trim()) {
      toast.error('Please enter a reason');
      return;
    }
    setSaving(true);
    try {
      await api.post(`/products/variants/${variant.id}/stock-adjust`, {
        qty_change: num,
        reason: reason.trim(),
      });
      toast.success('Stock adjusted');
      onSaved();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Adjustment failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal modal-sm">
        <div className="modal-header">
          <h3>Adjust Stock</h3>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <strong>{product.name}</strong>
              {(variant.size || variant.colour) && (
                <div className="text-muted">
                  {[variant.size, variant.colour].filter(Boolean).join(' | ')}
                </div>
              )}
              <div className="text-muted">Current Stock: {variant.stock_qty}</div>
            </div>
            <div className="form-group">
              <label>Quantity Change (+ add / - deduct)</label>
              <input
                className="input"
                type="number"
                value={qtyChange}
                onChange={(e) => setQtyChange(e.target.value)}
                required
              />
            </div>
            <div className="form-group">
              <label>Reason *</label>
              <input
                className="input"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Physical count correction, Damaged, Restock"
                required
              />
            </div>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              Save Adjustment
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
