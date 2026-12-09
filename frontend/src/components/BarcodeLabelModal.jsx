import React, { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import toast from 'react-hot-toast';
import { Printer, X, Eye, AlertTriangle, Crosshair } from 'lucide-react';
import api from '../api/client';

function BarcodeSvg({ value }) {
  const svgRef = useRef(null);
  useEffect(() => {
    if (svgRef.current && value) {
      try {
        JsBarcode(svgRef.current, String(value), {
          format: 'CODE128',
          displayValue: false,
          margin: 0,
          width: 1.2,
          height: 22,
        });
      } catch {
        // ignore invalid characters
      }
    }
  }, [value]);
  return <svg ref={svgRef} style={{ maxWidth: '100%', height: 22 }} />;
}

export function printPdfBlobInHiddenIframe(blob) {
  const url = URL.createObjectURL(blob);
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.src = url;
  document.body.appendChild(iframe);
  iframe.onload = () => {
    setTimeout(() => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch {
        window.open(url, '_blank');
      }
      setTimeout(() => {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        URL.revokeObjectURL(url);
      }, 60000);
    }, 250);
  };
}

export default function BarcodeLabelModal({ items: initialItems, settings, onClose }) {
  const [rows, setRows] = useState(() =>
    (initialItems || []).map((it) => ({
      ...it,
      copies: Math.max(1, Number(it.copies || 1)),
    }))
  );
  const [warnings, setWarnings] = useState([]);
  const [pdfUrl, setPdfUrl] = useState(null);
  const [loadingPdf, setLoadingPdf] = useState(false);

  useEffect(() => {
    const payload = rows.map((r) => ({
      variant_id: r.variant_id || r.id,
      barcode: r.barcode,
      name: r.name || r.product_name,
    }));
    if (payload.length === 0) return;
    api
      .post('/labels/validate', { items: payload })
      .then((res) => setWarnings(res.data.warnings || []))
      .catch(() => {});
  }, [rows.length]);

  useEffect(() => {
    return () => {
      if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    };
  }, [pdfUrl]);

  const generatePdfBlob = async () => {
    const payload = rows
      .filter((r) => r.copies > 0)
      .map((r) => ({
        variant_id: r.variant_id || r.id,
        barcode: r.barcode,
        name: r.name || r.product_name,
        size: r.size,
        colour: r.colour,
        mrp: r.mrp,
        selling_price: r.selling_price,
        copies: r.copies,
      }));
    if (payload.length === 0) {
      throw new Error('Set at least 1 copy to print');
    }
    const res = await api.post('/labels/pdf', { items: payload }, { responseType: 'blob' });
    return new Blob([res.data], { type: 'application/pdf' });
  };

  const handlePreview = async () => {
    setLoadingPdf(true);
    try {
      const blob = await generatePdfBlob();
      if (pdfUrl) URL.revokeObjectURL(pdfUrl);
      setPdfUrl(URL.createObjectURL(blob));
    } catch (err) {
      toast.error(err.response?.data?.error || err.message || 'Failed to generate preview');
    } finally {
      setLoadingPdf(false);
    }
  };

  const handlePrint = async () => {
    setLoadingPdf(true);
    try {
      const blob = await generatePdfBlob();
      printPdfBlobInHiddenIframe(blob);
      toast.success('Sent barcode labels to printer');
    } catch (err) {
      toast.error(err.response?.data?.error || err.message || 'Failed to print labels');
    } finally {
      setLoadingPdf(false);
    }
  };

  const handleCalibration = async () => {
    setLoadingPdf(true);
    try {
      const res = await api.post('/labels/calibration-pdf', {}, { responseType: 'blob' });
      const blob = new Blob([res.data], { type: 'application/pdf' });
      printPdfBlobInHiddenIframe(blob);
      toast.success('Calibration test sheet sent to printer');
    } catch {
      toast.error('Failed to print calibration sheet');
    } finally {
      setLoadingPdf(false);
    }
  };

  const updateCopies = (idx, val) => {
    const num = Math.max(0, parseInt(val || '0', 10) || 0);
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, copies: num } : r)));
  };

  const totalLabels = rows.reduce((s, r) => s + Number(r.copies || 0), 0);
  const wMm = settings?.label_width_mm || 35;
  const hMm = settings?.label_height_mm || 15;
  const cols = settings?.label_columns || 2;
  const dpi = settings?.label_dpi || 203;

  return (
    <div className="modal-backdrop">
      <div className="modal modal-lg">
        <div className="modal-header">
          <h3>Print Barcode Labels ({totalLabels} labels)</h3>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {warnings.length > 0 && (
            <div className="banner-warn">
              <div style={{ fontWeight: 700 }}>
                <AlertTriangle size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                Barcode too long for this label ({wMm}×{hMm}mm @ {dpi} DPI)
              </div>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12.5 }}>
                {warnings.map((w, idx) => (
                  <li key={idx}>{w.warning}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Variant</th>
                  <th>Barcode</th>
                  <th>Price</th>
                  <th style={{ width: 110 }}>Copies</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, idx) => (
                  <tr key={`${r.barcode}-${idx}`}>
                    <td>{r.name || r.product_name}</td>
                    <td>{[r.size, r.colour].filter(Boolean).join(' | ') || 'Standard'}</td>
                    <td>
                      <code>{r.barcode}</code>
                    </td>
                    <td>₹{Number(r.selling_price || 0).toFixed(0)}</td>
                    <td>
                      <input
                        className="input"
                        type="number"
                        min={0}
                        value={r.copies}
                        onChange={(e) => updateCopies(idx, e.target.value)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div>
            <div className="flex-between mb-2" style={{ flexWrap: 'wrap', gap: 8 }}>
              <strong>
                Label Visual Preview ({wMm}×{hMm}mm, {cols}-up, {dpi} DPI)
              </strong>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleCalibration}
                  disabled={loadingPdf}
                >
                  <Crosshair size={14} /> Calibration Test Sheet
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handlePreview}
                  disabled={loadingPdf}
                >
                  <Eye size={14} /> {loadingPdf ? 'Rendering PDF...' : 'Preview Exact PDF'}
                </button>
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(150px, 190px))',
                gap: 10,
                background: 'var(--soft)',
                padding: 12,
                borderRadius: 8,
                justifyContent: 'start',
              }}
            >
              {rows.slice(0, 4).map((r, idx) => (
                <div
                  key={idx}
                  style={{
                    background: '#fff',
                    border: '1px dashed var(--border)',
                    borderRadius: 4,
                    padding: '4px 6px',
                    textAlign: 'center',
                    fontSize: 9.5,
                    lineHeight: 1.2,
                  }}
                >
                  {settings?.label_show_shop_name === true && (
                    <div style={{ fontWeight: 700, fontSize: 8.5 }}>
                      {settings?.shop_name || 'KRISHNA COLLECTION'}
                    </div>
                  )}
                  {settings?.label_show_product_name !== false && (
                    <div
                      style={{
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {r.name || r.product_name}
                    </div>
                  )}
                  {settings?.label_show_size_colour !== false && (r.size || r.colour) && (
                    <div>{[r.size, r.colour].filter(Boolean).join(' ')}</div>
                  )}
                  <div style={{ margin: '2px 0' }}>
                    <BarcodeSvg value={r.barcode} />
                  </div>
                  {settings?.label_show_barcode_number !== false && (
                    <div style={{ fontSize: 8.5 }}>{r.barcode}</div>
                  )}
                  {settings?.label_show_price !== false && (
                    <div style={{ fontWeight: 700 }}>Rs.{Number(r.selling_price || 0).toFixed(0)}</div>
                  )}
                </div>
              ))}
            </div>

            {pdfUrl && (
              <div className="mt-3">
                <iframe
                  title="Barcode Labels PDF Preview"
                  src={pdfUrl}
                  style={{
                    width: '100%',
                    height: 260,
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                  }}
                />
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
          <button
            className="btn btn-primary"
            onClick={handlePrint}
            disabled={loadingPdf || totalLabels === 0}
          >
            <Printer size={15} /> Print Labels
          </button>
        </div>
      </div>
    </div>
  );
}
