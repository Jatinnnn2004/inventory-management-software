import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { AlertTriangle, Trash2, X } from 'lucide-react';
import api from '../api/client';

const ENTITY_EFFECTS = {
  product: [
    'If the product has sales or purchase history, it will be archived (hidden from POS and inventory, preserved in historical reports).',
    'If it has no history, it moves to Deleted Items where it can be restored or permanently removed.',
    'Open stock lots for this product are also hidden from POS.',
  ],
  variant: [
    'Hides this variant from POS and inventory; archived if it has sales/purchase history.',
    'Open stock lots for this variant are hidden until restored.',
  ],
  purchase: [
    'Removes unsold stock lots created by this purchase and adjusts variant stock quantities down.',
    'If any stock from this purchase was already sold, deletion is blocked unless Force Delete is enabled.',
  ],
  sale: [
    'Restores sold quantities back to the exact original stock lots.',
    'Reverses store credit consumed by this bill and reverses any linked sales returns.',
    'Recalculates target-based employee commissions for the affected period.',
    'Keeps the invoice number in the Deleted Items list for audit trail.',
  ],
  sales_return: [
    'If Usage return: deducts restored stock back out of inventory and original lots.',
    'If Exchange credit: deducts the issued credit from the customer balance (blocked if already spent unless Force Delete is checked).',
    'Reverses any commission adjustments created by this return.',
  ],
  customer: [
    'Soft-deletes the customer record from the active directory.',
    'Historical sales keep their customer name/phone snapshot.',
    'Blocked if store credit balance > 0 unless Force Delete is confirmed.',
  ],
  employee: [
    'Deactivates the employee; historical bills retain their salesperson name snapshot.',
  ],
  attendance: [
    'Soft-deletes the selected attendance entry (restorable from Deleted Items).',
  ],
  user: [
    'Deactivates the login account and invalidates all active tokens immediately.',
    'You cannot delete your own account or the last active admin.',
  ],
  supplier: [
    'Soft-deletes the supplier from the directory (past purchases keep the supplier name snapshot).',
  ],
  product_type: [
    'Disables and soft-deletes this product type (restorable from Deleted Items).',
  ],
};

export default function AdminDeleteModal({ target, onClose, onDone }) {
  const [adminPassword, setAdminPassword] = useState('');
  const [force, setForce] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  if (!target) return null;

  const isPurge = target.mode === 'purge';
  const effects = isPurge
    ? ['Permanently removes the selected record(s) from the database. This cannot be undone.']
    : ENTITY_EFFECTS[target.entityType] || ['Moves selected item(s) to Deleted Items (Audit Logged).'];

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!adminPassword) {
      toast.error('Admin password is required');
      return;
    }
    setSubmitting(true);
    try {
      const endpoint = isPurge ? '/trash/purge' : '/trash/delete';
      await api.post(endpoint, {
        entityType: target.entityType,
        ids: target.ids,
        adminPassword,
        force,
      });
      toast.success(
        isPurge
          ? `Permanently deleted ${target.ids.length} item(s)`
          : `Moved ${target.ids.length} item(s) to Deleted Items`
      );
      setAdminPassword('');
      setForce(false);
      onDone();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Action failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal modal-md">
        <div className="modal-header">
          <h3>{isPurge ? 'Delete Permanently?' : `Delete ${target.label || 'Selected'}?`}</h3>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="banner-warn">
              <AlertTriangle size={15} style={{ verticalAlign: 'middle', marginRight: 6 }} />
              <strong>
                {isPurge ? 'Permanent Erase' : 'Soft Delete'} ({target.ids.length} selected) — Effects:
              </strong>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12.5 }}>
                {effects.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>

            {target.hasGstWarning && !isPurge && (
              <div className="banner-info" style={{ fontSize: 12.5 }}>
                <strong>GST Invoice Audit Note:</strong> Deleting a GST invoice creates a number sequence gap that may require explanation during GST audit. Confirm this with your CA if needed.
              </div>
            )}

            {target.allowForce && !isPurge && (
              <label className="flex gap-2" style={{ alignItems: 'center', fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={force}
                  onChange={(e) => setForce(e.target.checked)}
                />
                Force delete even if linked stock was sold / store credit exists
              </label>
            )}

            <div className="form-group">
              <label>Confirm Admin Password *</label>
              <input
                className="input"
                type="password"
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
                placeholder="Enter your admin password..."
                autoFocus
                required
              />
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-danger" disabled={submitting}>
              <Trash2 size={14} />
              {submitting ? 'Processing...' : isPurge ? 'Delete Permanently' : 'Confirm Delete'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
