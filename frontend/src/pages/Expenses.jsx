import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Plus, Search, Trash2, RotateCcw, Edit3, Download, X } from 'lucide-react';
import api from '../api/client';

const DEFAULT_CATEGORIES = [
  'Rent',
  'Electricity & Internet',
  'Staff Salary / Tea',
  'Packaging & Stationery',
  'Transport & Freight',
  'Shop Maintenance',
  'Marketing',
  'General',
];

const todayIso = () => new Date().toISOString().slice(0, 10);

export default function Expenses() {
  const [expenses, setExpenses] = useState([]);
  const [categories, setCategories] = useState([]);
  const [summary, setSummary] = useState({ count: 0, total_amount: 0, cash_total: 0, non_cash_total: 0, by_category: [] });
  const [loading, setLoading] = useState(true);

  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [q, setQ] = useState('');
  const [viewDeleted, setViewDeleted] = useState(false);

  const [editingId, setEditingId] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    expense_date: todayIso(),
    category: 'General',
    title: '',
    amount: '',
    payment_mode: 'cash',
    paid_to: '',
    notes: '',
  });

  const loadExpenses = async () => {
    setLoading(true);
    try {
      const { data } = await api.get('/expenses', {
        params: {
          from: from || undefined,
          to: to || undefined,
          category: categoryFilter || undefined,
          q: q || undefined,
          deleted: viewDeleted ? '1' : undefined,
        },
      });
      setExpenses(data.expenses || []);
      setCategories(data.categories || []);
      setSummary(data.summary || { count: 0, total_amount: 0, cash_total: 0, non_cash_total: 0, by_category: [] });
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load expenses');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadExpenses();
  }, [viewDeleted]);

  const openAdd = () => {
    setEditingId(null);
    setForm({
      expense_date: todayIso(),
      category: 'General',
      title: '',
      amount: '',
      payment_mode: 'cash',
      paid_to: '',
      notes: '',
    });
    setShowForm(true);
  };

  const openEdit = (ex) => {
    setEditingId(ex.id);
    setForm({
      expense_date: ex.expense_date || todayIso(),
      category: ex.category || 'General',
      title: ex.title || '',
      amount: String(ex.amount ?? ''),
      payment_mode: ex.payment_mode || 'cash',
      paid_to: ex.paid_to || '',
      notes: ex.notes || '',
    });
    setShowForm(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.title.trim()) return toast.error('Expense title is required');
    if (!Number(form.amount) || Number(form.amount) <= 0) return toast.error('Enter a valid positive amount');

    setSaving(true);
    try {
      const payload = {
        ...form,
        amount: Number(form.amount),
      };
      if (editingId) {
        await api.put(`/expenses/${editingId}`, payload);
        toast.success('Expense updated');
      } else {
        await api.post('/expenses', payload);
        toast.success('Expense added');
      }
      setShowForm(false);
      loadExpenses();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save expense');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (ex) => {
    try {
      await api.delete(`/expenses/${ex.id}`, {
        params: viewDeleted ? { permanent: '1' } : undefined,
      });
      toast.success(viewDeleted ? 'Expense permanently deleted' : 'Expense moved to trash');
      loadExpenses();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Delete failed');
    }
  };

  const handleRestore = async (id) => {
    try {
      await api.post(`/expenses/${id}/restore`);
      toast.success('Expense restored');
      loadExpenses();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Restore failed');
    }
  };

  const exportExpenses = async (format) => {
    try {
      const res = await api.get('/expenses/export', {
        params: {
          from: from || undefined,
          to: to || undefined,
          category: categoryFilter || undefined,
          q: q || undefined,
          deleted: viewDeleted ? '1' : undefined,
          format,
        },
        responseType: 'blob',
      });
      const url = URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.download = `expenses.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error('Export failed');
    }
  };

  const allCategoryChoices = Array.from(new Set([...DEFAULT_CATEGORIES, ...categories]));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Total Expenses</div>
          <div className="kpi-value">₹{Number(summary.total_amount || 0).toFixed(2)}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Expense Entries</div>
          <div className="kpi-value">{summary.count || 0}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Cash Expenses</div>
          <div className="kpi-value">₹{Number(summary.cash_total || 0).toFixed(2)}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">UPI / Bank / Card</div>
          <div className="kpi-value">₹{Number(summary.non_cash_total || 0).toFixed(2)}</div>
        </div>
      </div>

      <div className="card">
        <div className="flex-between" style={{ flexWrap: 'wrap', gap: 12 }}>
          <div className="flex gap-2" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <div className="form-group">
              <label>From</label>
              <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="form-group">
              <label>To</label>
              <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </div>
            <div className="form-group">
              <label>Category</label>
              <select className="select" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
                <option value="">All Categories</option>
                {allCategoryChoices.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label>Search</label>
              <div className="flex gap-2">
                <input
                  className="input"
                  placeholder="Title, paid to, note..."
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && loadExpenses()}
                />
                <button type="button" className="btn btn-secondary" onClick={loadExpenses}>
                  <Search size={15} /> Filter
                </button>
              </div>
            </div>
          </div>

          <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`btn btn-sm ${viewDeleted ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setViewDeleted((v) => !v)}
            >
              <Trash2 size={14} /> {viewDeleted ? 'Back to Active' : 'View Trash'}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => exportExpenses('xlsx')}>
              <Download size={14} /> Excel
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => exportExpenses('csv')}>
              <Download size={14} /> CSV
            </button>
            {!viewDeleted && (
              <button type="button" className="btn btn-primary" onClick={openAdd}>
                <Plus size={15} /> Add Expense
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>{viewDeleted ? 'Deleted Expenses (Trash)' : 'Shop Expenses Ledger'}</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Category</th>
                <th>Expense Description</th>
                <th>Paid To</th>
                <th>Mode</th>
                <th>Amount</th>
                <th style={{ width: 140 }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={7} className="text-muted">Loading...</td></tr>
              ) : expenses.length === 0 ? (
                <tr><td colSpan={7} className="text-muted">No expenses recorded for these filters.</td></tr>
              ) : (
                expenses.map((ex) => (
                  <tr key={ex.id}>
                    <td>{ex.expense_date}</td>
                    <td><span className="badge badge-brown">{ex.category}</span></td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{ex.title}</div>
                      {ex.notes && <div className="text-muted" style={{ fontSize: 12 }}>{ex.notes}</div>}
                    </td>
                    <td>{ex.paid_to || '—'}</td>
                    <td style={{ textTransform: 'uppercase', fontSize: 12 }}>{ex.payment_mode}</td>
                    <td><strong>₹{Number(ex.amount || 0).toFixed(2)}</strong></td>
                    <td>
                      <div className="flex gap-1">
                        {!viewDeleted ? (
                          <>
                            <button type="button" className="btn btn-ghost btn-sm" title="Edit" onClick={() => openEdit(ex)}>
                              <Edit3 size={14} />
                            </button>
                            <button type="button" className="btn btn-ghost btn-sm" title="Move to Trash" onClick={() => handleDelete(ex)}>
                              <Trash2 size={14} />
                            </button>
                          </>
                        ) : (
                          <>
                            <button type="button" className="btn btn-secondary btn-sm" title="Restore" onClick={() => handleRestore(ex.id)}>
                              <RotateCcw size={13} /> Restore
                            </button>
                            <button type="button" className="btn btn-ghost btn-sm" title="Delete Forever" onClick={() => handleDelete(ex)}>
                              <Trash2 size={14} />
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

      {showForm && (
        <div className="modal-backdrop">
          <div className="modal">
            <div className="modal-header">
              <h3>{editingId ? 'Edit Expense' : 'Add Shop Expense'}</h3>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowForm(false)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleSave}>
              <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="form-grid">
                  <div className="form-group">
                    <label>Date *</label>
                    <input
                      className="input"
                      type="date"
                      value={form.expense_date}
                      onChange={(e) => setForm((p) => ({ ...p, expense_date: e.target.value }))}
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label>Category *</label>
                    <input
                      className="input"
                      list="expense-categories"
                      value={form.category}
                      onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}
                      placeholder="e.g. Rent, Electricity, Salary"
                      required
                    />
                    <datalist id="expense-categories">
                      {allCategoryChoices.map((c) => (
                        <option key={c} value={c} />
                      ))}
                    </datalist>
                  </div>
                  <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                    <label>Title / Description *</label>
                    <input
                      className="input"
                      value={form.title}
                      onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
                      placeholder="e.g. December shop rent / Electricity bill"
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label>Amount (₹) *</label>
                    <input
                      className="input"
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={form.amount}
                      onChange={(e) => setForm((p) => ({ ...p, amount: e.target.value }))}
                      placeholder="0.00"
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label>Payment Mode</label>
                    <select
                      className="select"
                      value={form.payment_mode}
                      onChange={(e) => setForm((p) => ({ ...p, payment_mode: e.target.value }))}
                    >
                      <option value="cash">Cash</option>
                      <option value="upi">UPI</option>
                      <option value="bank">Bank / NEFT</option>
                      <option value="card">Card</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label>Paid To (optional)</label>
                    <input
                      className="input"
                      value={form.paid_to}
                      onChange={(e) => setForm((p) => ({ ...p, paid_to: e.target.value }))}
                      placeholder="Vendor / Landlord / Staff"
                    />
                  </div>
                  <div className="form-group">
                    <label>Notes (optional)</label>
                    <input
                      className="input"
                      value={form.notes}
                      onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))}
                      placeholder="Bill ref or remarks"
                    />
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowForm(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={saving}>
                  {saving ? 'Saving...' : editingId ? 'Update Expense' : 'Save Expense'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
