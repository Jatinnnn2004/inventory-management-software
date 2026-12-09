import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { Download, Upload, X, CheckCircle2, AlertCircle } from 'lucide-react';
import api from '../api/client';

export default function BulkImportModal({ productTypes, onClose, onImported }) {
  const [typeId, setTypeId] = useState(productTypes[0]?.id ? String(productTypes[0].id) : '');
  const [duplicateMode, setDuplicateMode] = useState('skip');
  const [autoGenerate, setAutoGenerate] = useState(true);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);

  const selectedType = productTypes.find((t) => String(t.id) === String(typeId));

  const downloadTemplate = async (format) => {
    try {
      const res = await api.get('/import-export/template', {
        params: { type_id: typeId, format },
        responseType: 'blob',
      });
      const url = URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${selectedType?.slug || 'products'}-template.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error('Failed to download template');
    }
  };

  const handlePreview = async () => {
    if (!file) return toast.error('Select an Excel or CSV file first');
    setLoading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('type_id', typeId);
      fd.append('auto_generate_barcodes', autoGenerate ? 'true' : 'false');
      const { data } = await api.post('/import-export/products/preview', fd);
      setPreview(data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Preview failed');
    } finally {
      setLoading(false);
    }
  };

  const handleCommit = async () => {
    if (!file) return;
    setLoading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('type_id', typeId);
      fd.append('duplicate_mode', duplicateMode);
      fd.append('auto_generate_barcodes', autoGenerate ? 'true' : 'false');
      const { data } = await api.post('/import-export/products/commit', fd);
      toast.success(
        `Imported: ${data.summary.createdProducts} products, ${data.summary.createdVariants} variants, ${data.summary.updatedVariants} updated`
      );
      onImported();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Import failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal modal-lg">
        <div className="modal-header">
          <h3>Bulk Import Products / Opening Stock</h3>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="form-grid">
            <div className="form-group">
              <label>Product Type</label>
              <select className="select" value={typeId} onChange={(e) => { setTypeId(e.target.value); setPreview(null); }}>
                {productTypes.map((pt) => (
                  <option key={pt.id} value={pt.id}>{pt.name}</option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label>On Duplicate Barcode</label>
              <select className="select" value={duplicateMode} onChange={(e) => setDuplicateMode(e.target.value)}>
                <option value="skip">Skip existing</option>
                <option value="update">Update price &amp; add stock</option>
              </select>
            </div>
          </div>

          <div className="flex-between card-soft" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div className="flex gap-2">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadTemplate('xlsx')}>
                <Download size={14} /> Download Excel Template
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadTemplate('csv')}>
                <Download size={14} /> CSV Template
              </button>
            </div>
            {!selectedType?.has_manufacturer_barcode && (
              <label className="flex gap-2" style={{ alignItems: 'center', fontSize: 13 }}>
                <input type="checkbox" checked={autoGenerate} onChange={(e) => setAutoGenerate(e.target.checked)} />
                Auto-generate barcodes when blank
              </label>
            )}
          </div>

          <div className="flex gap-2" style={{ alignItems: 'center' }}>
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={(e) => {
                setFile(e.target.files?.[0] || null);
                setPreview(null);
              }}
            />
            <button type="button" className="btn btn-primary" onClick={handlePreview} disabled={loading || !file}>
              <Upload size={14} /> Validate &amp; Preview
            </button>
          </div>

          {preview && (
            <div>
              <div className="flex gap-3 mb-2">
                <span className="badge badge-brown">Rows: {preview.total_rows}</span>
                <span className="badge badge-success">Valid: {preview.valid_rows}</span>
                <span className="badge badge-warning">Duplicates: {preview.duplicate_rows}</span>
                <span className={`badge ${preview.error_count > 0 ? 'badge-danger' : 'badge-success'}`}>
                  Errors: {preview.error_count}
                </span>
              </div>

              <div className="table-wrap" style={{ maxHeight: 240 }}>
                <table>
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Product</th>
                      <th>Size / Colour</th>
                      <th>Barcode</th>
                      <th>Stock</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((r) => (
                      <tr key={r.row}>
                        <td>{r.row}</td>
                        <td>{r.product_name}</td>
                        <td>{[r.size, r.colour].filter(Boolean).join(' | ') || '—'}</td>
                        <td><code>{r.barcode || '(Auto)'}</code></td>
                        <td>{r.stock_qty}</td>
                        <td>
                          {!r.valid ? (
                            <span className="badge badge-danger">
                              <AlertCircle size={12} /> {r.errors.join(', ')}
                            </span>
                          ) : r.is_duplicate ? (
                            <span className="badge badge-warning">Duplicate ({duplicateMode})</span>
                          ) : (
                            <span className="badge badge-success">
                              <CheckCircle2 size={12} /> Ready
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button
            className="btn btn-primary"
            disabled={loading || !preview || preview.error_count > 0 || preview.total_rows === 0}
            onClick={handleCommit}
          >
            Import {preview?.valid_rows || 0} Rows
          </button>
        </div>
      </div>
    </div>
  );
}
