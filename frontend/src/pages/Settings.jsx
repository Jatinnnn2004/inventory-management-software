import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Save, Upload, Plus, UserPlus, Download, Database, ShieldCheck, KeyRound, Trash2, RotateCcw, Info, Wifi, RefreshCw } from 'lucide-react';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import AdminDeleteModal from '../components/AdminDeleteModal';

export default function Settings() {
  const { user: currentUser, refreshMe } = useAuth();
  const [tab, setTab] = useState('shop');
  const [settings, setSettings] = useState({});
  const [productTypes, setProductTypes] = useState([]);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [newType, setNewType] = useState({
    name: '',
    barcode_prefix: 'KP',
    default_gst_pct: 5,
    has_manufacturer_barcode: false,
    has_variants: false,
    return_policy: 'allowed',
    return_window_days: 3,
  });

  const [newUser, setNewUser] = useState({
    username: '',
    full_name: '',
    password: '',
    role: 'staff',
  });
  const [recoveryPwd, setRecoveryPwd] = useState('');
  const [generatedCode, setGeneratedCode] = useState('');
  const [tempPwdInfo, setTempPwdInfo] = useState(null);
  const [myPwd, setMyPwd] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [viewDeletedTypes, setViewDeletedTypes] = useState(false);
  const [deletedTypes, setDeletedTypes] = useState([]);
  const [selectedTypeIds, setSelectedTypeIds] = useState([]);
  const [viewDeletedUsers, setViewDeletedUsers] = useState(false);
  const [deletedUsers, setDeletedUsers] = useState([]);
  const [selectedUserIds, setSelectedUserIds] = useState([]);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [networkInfo, setNetworkInfo] = useState(null);
  const [backupsList, setBackupsList] = useState([]);
  const [aboutInfo, setAboutInfo] = useState(null);
  const [updateFile, setUpdateFile] = useState(null);
  const [updateInspect, setUpdateInspect] = useState(null);
  const [updateAdminPwd, setUpdateAdminPwd] = useState('');
  const [confirmDowngrade, setConfirmDowngrade] = useState(false);
  const [updatingOverlay, setUpdatingOverlay] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    setSelectedTypeIds([]);
    setSelectedUserIds([]);
    try {
      const [setRes, usersRes, delTypesRes, delUsersRes, netRes, bkpRes, aboutRes] = await Promise.all([
        api.get('/settings'),
        api.get('/auth/users'),
        api.get('/settings/product-types', { params: { deleted: '1' } }),
        api.get('/auth/users', { params: { deleted: '1' } }),
        api.get('/settings/network').catch(() => ({ data: null })),
        api.get('/import-export/backups').catch(() => ({ data: { backups: [] } })),
        api.get('/updates/about').catch(() => ({ data: null })),
      ]);
      setSettings(setRes.data.settings || {});
      setProductTypes(setRes.data.productTypes || []);
      setUsers(usersRes.data.users || []);
      setDeletedTypes(delTypesRes.data.productTypes || []);
      setDeletedUsers(delUsersRes.data.users || []);
      setNetworkInfo(netRes.data);
      setBackupsList(bkpRes.data?.backups || []);
      setAboutInfo(aboutRes.data);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load settings');
    } finally {
      setLoading(false);
    }
  };

  const handleRestoreTrash = async (entityType, ids) => {
    try {
      await api.post('/trash/restore', { entityType, ids });
      toast.success(`Restored ${ids.length} item(s)`);
      loadAll();
      await refreshMe();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Restore failed');
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const setField = (k, v) => setSettings((prev) => ({ ...prev, [k]: String(v) }));

  const handleSaveSettings = async (e) => {
    if (e) e.preventDefault();
    setSaving(true);
    try {
      await api.put('/settings', { settings });
      await refreshMe();
      const netRes = await api.get('/settings/network').catch(() => ({ data: null }));
      if (netRes?.data) setNetworkInfo(netRes.data);
      toast.success('Settings saved');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  const handleLogoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const formData = new FormData();
    formData.append('logo', file);
    try {
      const { data } = await api.post('/settings/logo', formData);
      setField('shop_logo_path', data.shop_logo_path);
      toast.success('Logo uploaded');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Logo upload failed');
    }
  };

  const handleUpdateType = async (pt) => {
    try {
      await api.put(`/settings/product-types/${pt.id}`, pt);
      toast.success(`Updated ${pt.name}`);
      loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to update product type');
    }
  };

  const handleAddType = async (e) => {
    e.preventDefault();
    try {
      await api.post('/settings/product-types', newType);
      toast.success('Product type added');
      setNewType({
        name: '',
        barcode_prefix: 'KP',
        default_gst_pct: 5,
        has_manufacturer_barcode: false,
        has_variants: false,
        return_policy: 'allowed',
        return_window_days: 3,
      });
      loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to add product type');
    }
  };

  const handleCreateUser = async (e) => {
    e.preventDefault();
    try {
      await api.post('/auth/users', newUser);
      toast.success('User created');
      setNewUser({ username: '', full_name: '', password: '', role: 'staff' });
      loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to create user');
    }
  };

  const handleResetPassword = async (u) => {
    try {
      const { data } = await api.post(`/auth/users/${u.id}/reset-password`);
      setTempPwdInfo({ username: u.username, tempPassword: data.tempPassword });
      toast.success(`Temporary password generated for ${u.username}`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to reset password');
    }
  };

  const handleGenerateRecoveryCode = async (e) => {
    e.preventDefault();
    try {
      const { data } = await api.post('/auth/recovery-code/generate', { currentPassword: recoveryPwd });
      setGeneratedCode(data.recoveryCode);
      setRecoveryPwd('');
      toast.success('One-time recovery code generated');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not generate recovery code');
    }
  };

  const downloadRecoveryCode = (code) => {
    const blob = new Blob([`Beauty & More Admin Recovery Code\nCode: ${code}\nUsable once.\n`], {
      type: 'text/plain',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'krishna-admin-recovery-code.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleChangeOwnPassword = async (e) => {
    e.preventDefault();
    if (myPwd.newPassword.length < 8) {
      return toast.error('New password must be at least 8 characters');
    }
    if (myPwd.newPassword !== myPwd.confirmPassword) {
      return toast.error('Passwords do not match');
    }
    try {
      await api.post('/auth/change-password', {
        currentPassword: myPwd.currentPassword,
        newPassword: myPwd.newPassword,
      });
      setMyPwd({ currentPassword: '', newPassword: '', confirmPassword: '' });
      toast.success('Your admin password has been changed');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not change password');
    }
  };

  const handleToggleUser = async (u) => {
    try {
      await api.put(`/auth/users/${u.id}`, { is_active: !u.is_active });
      loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to update user');
    }
  };

  if (loading) return <div className="card">Loading settings...</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="tabs">
        {[
          { id: 'shop', label: 'Shop & Bill Footer' },
          { id: 'gst', label: 'GST & Product Types' },
          { id: 'labels', label: 'Barcode Labels' },
          { id: 'staff', label: 'Staff, Lots & Commission Rules' },
          { id: 'users', label: 'Users & Recovery' },
          { id: 'backup', label: 'Backup & Export' },
          { id: 'about', label: 'About & Updates' },
        ].map((t) => (
          <button
            key={t.id}
            className={`tab-btn ${tab === t.id ? 'active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'shop' && (
        <form className="card" onSubmit={handleSaveSettings}>
          <h3>Shop Details &amp; 80mm Bill Header/Footer</h3>
          <div className="form-grid">
            <div className="form-group">
              <label>Shop Name</label>
              <input className="input" value={settings.shop_name || ''} onChange={(e) => setField('shop_name', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Sub-heading</label>
              <input className="input" value={settings.shop_sub_heading || ''} onChange={(e) => setField('shop_sub_heading', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Address Line 1</label>
              <input className="input" value={settings.shop_address_line1 || ''} onChange={(e) => setField('shop_address_line1', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Address Line 2</label>
              <input className="input" value={settings.shop_address_line2 || ''} onChange={(e) => setField('shop_address_line2', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Phone</label>
              <input className="input" value={settings.shop_phone || ''} onChange={(e) => setField('shop_phone', e.target.value)} />
            </div>
            <div className="form-group">
              <label>GSTIN</label>
              <input className="input" value={settings.shop_gstin || ''} onChange={(e) => setField('shop_gstin', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Instagram</label>
              <input className="input" value={settings.shop_instagram || ''} onChange={(e) => setField('shop_instagram', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Shop Logo (optional)</label>
              <div className="flex gap-2">
                <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
                  <Upload size={14} /> Upload Logo
                  <input type="file" accept="image/*" hidden onChange={handleLogoUpload} />
                </label>
                {settings.shop_logo_path && (
                  <img src={settings.shop_logo_path} alt="Shop Logo" style={{ height: 34, borderRadius: 4 }} />
                )}
              </div>
            </div>
            <div className="form-group">
              <label>Support Phone (Launcher Help Page)</label>
              <input
                className="input"
                value={settings.support_phone || ''}
                onChange={(e) => setField('support_phone', e.target.value)}
                placeholder="Support / developer phone"
              />
            </div>
          </div>

          <div className="form-group mt-3">
            <label>Bill Footer Policy Text</label>
            <textarea
              className="textarea"
              rows={2}
              value={settings.bill_footer_text || ''}
              onChange={(e) => setField('bill_footer_text', e.target.value)}
            />
          </div>

          <div className="card-soft mt-3">
            <label className="flex gap-2" style={{ alignItems: 'center', fontWeight: 600 }}>
              <input
                type="checkbox"
                checked={settings.allow_lan_access === 'true'}
                onChange={(e) => setField('allow_lan_access', e.target.checked ? 'true' : 'false')}
              />
              <Wifi size={15} /> Allow other devices on this network (LAN Access — restart server/service after changing)
            </label>
            <div className="text-muted mt-1" style={{ fontSize: 12 }}>
              Off by default (listens on 127.0.0.1 only). Turn on to listen on 0.0.0.0 with Windows Firewall private network access. Login authentication always remains enabled.
            </div>
            {networkInfo?.allowLan && (networkInfo.lanUrls || []).length > 0 && (
              <div className="flex gap-3 mt-2" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
                {networkInfo.lanUrls.map((u) => (
                  <div key={u} className="card" style={{ padding: 8, textAlign: 'center' }}>
                    {networkInfo.qrDataUrls?.[u] && (
                      <img src={networkInfo.qrDataUrls[u]} alt={u} style={{ width: 96, height: 96 }} />
                    )}
                    <div style={{ fontSize: 12, fontWeight: 600 }}>{u}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="mt-3 text-right">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              <Save size={15} /> Save Shop Settings
            </button>
          </div>
        </form>
      )}

      {tab === 'gst' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="card">
            <div className="flex-between">
              <div>
                <h3 style={{ marginBottom: 4 }}>Global GST &amp; Barcode Tracking</h3>
                <p className="text-muted" style={{ margin: 0 }}>
                  Turn GST calculation on/off globally, or enable unique barcode per physical piece.
                </p>
              </div>
              <div className="flex gap-3">
                <label className="flex gap-2" style={{ alignItems: 'center', fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={settings.gst_enabled !== 'false'}
                    onChange={(e) => setField('gst_enabled', e.target.checked ? 'true' : 'false')}
                  />
                  Enable GST
                </label>
                <label className="flex gap-2" style={{ alignItems: 'center', fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={settings.unique_barcode_per_piece === 'true'}
                    onChange={(e) => setField('unique_barcode_per_piece', e.target.checked ? 'true' : 'false')}
                  />
                  Unique Barcode Per Piece
                </label>
                <button className="btn btn-primary btn-sm" onClick={handleSaveSettings}>
                  <Save size={14} /> Save
                </button>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="flex-between mb-2">
              <div className="tabs">
                <button type="button" className={`tab-btn ${!viewDeletedTypes ? 'active' : ''}`} onClick={() => { setViewDeletedTypes(false); setSelectedTypeIds([]); }}>
                  Product Types ({productTypes.length})
                </button>
                <button type="button" className={`tab-btn ${viewDeletedTypes ? 'active' : ''}`} onClick={() => { setViewDeletedTypes(true); setSelectedTypeIds([]); }}>
                  Deleted Types ({deletedTypes.length})
                </button>
              </div>
              {selectedTypeIds.length > 0 && (
                <div className="flex gap-2">
                  {!viewDeletedTypes ? (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => setDeleteTarget({ mode: 'delete', entityType: 'product_type', ids: selectedTypeIds, label: `${selectedTypeIds.length} product types` })}
                    >
                      <Trash2 size={13} /> Delete Selected
                    </button>
                  ) : (
                    <>
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => handleRestoreTrash('product_type', selectedTypeIds)}>
                        <RotateCcw size={13} /> Restore Selected
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => setDeleteTarget({ mode: 'purge', entityType: 'product_type', ids: selectedTypeIds, label: `${selectedTypeIds.length} product types` })}
                      >
                        <Trash2 size={13} /> Purge Selected
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 32 }}>
                      <input
                        type="checkbox"
                        checked={(viewDeletedTypes ? deletedTypes : productTypes).length > 0 && selectedTypeIds.length === (viewDeletedTypes ? deletedTypes : productTypes).length}
                        onChange={(e) => setSelectedTypeIds(e.target.checked ? (viewDeletedTypes ? deletedTypes : productTypes).map((x) => x.id) : [])}
                      />
                    </th>
                    <th>Name</th>
                    <th>Prefix</th>
                    <th>Default GST %</th>
                    <th>Price Slab Rule</th>
                    <th>Return Policy</th>
                    <th>Window (Days)</th>
                    <th>Active</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(viewDeletedTypes ? deletedTypes : productTypes).map((pt) => (
                    <tr key={pt.id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selectedTypeIds.includes(pt.id)}
                          onChange={() => setSelectedTypeIds((p) => (p.includes(pt.id) ? p.filter((x) => x !== pt.id) : [...p, pt.id]))}
                        />
                      </td>
                      <td>
                        <input
                          className="input"
                          value={pt.name}
                          onChange={(e) =>
                            setProductTypes((prev) =>
                              prev.map((x) => (x.id === pt.id ? { ...x, name: e.target.value } : x))
                            )
                          }
                        />
                      </td>
                      <td>
                        <input
                          className="input"
                          style={{ width: 64 }}
                          value={pt.barcode_prefix}
                          onChange={(e) =>
                            setProductTypes((prev) =>
                              prev.map((x) =>
                                x.id === pt.id ? { ...x, barcode_prefix: e.target.value } : x
                              )
                            )
                          }
                        />
                      </td>
                      <td>
                        <input
                          className="input"
                          type="number"
                          style={{ width: 72 }}
                          value={pt.default_gst_pct}
                          onChange={(e) =>
                            setProductTypes((prev) =>
                              prev.map((x) =>
                                x.id === pt.id ? { ...x, default_gst_pct: Number(e.target.value) } : x
                              )
                            )
                          }
                        />
                      </td>
                      <td>
                        <label className="flex gap-2" style={{ alignItems: 'center', fontSize: 12 }}>
                          <input
                            type="checkbox"
                            checked={Boolean(pt.slab_enabled)}
                            onChange={(e) =>
                              setProductTypes((prev) =>
                                prev.map((x) =>
                                  x.id === pt.id ? { ...x, slab_enabled: e.target.checked ? 1 : 0 } : x
                                )
                              )
                            }
                          />
                          &gt;₹{pt.slab_threshold}: {pt.slab_above_gst}% else {pt.slab_below_gst}%
                        </label>
                      </td>
                      <td>
                        <select
                          className="select"
                          value={pt.return_policy}
                          onChange={(e) =>
                            setProductTypes((prev) =>
                              prev.map((x) =>
                                x.id === pt.id ? { ...x, return_policy: e.target.value } : x
                              )
                            )
                          }
                        >
                          <option value="allowed">Returns Allowed</option>
                          <option value="exchange_only">Exchange Only</option>
                          <option value="no_return">No Return</option>
                        </select>
                      </td>
                      <td>
                        <input
                          className="input"
                          type="number"
                          style={{ width: 64 }}
                          value={pt.return_window_days}
                          onChange={(e) =>
                            setProductTypes((prev) =>
                              prev.map((x) =>
                                x.id === pt.id
                                  ? { ...x, return_window_days: Number(e.target.value) }
                                  : x
                              )
                            )
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          checked={Boolean(pt.is_active)}
                          onChange={(e) =>
                            setProductTypes((prev) =>
                              prev.map((x) =>
                                x.id === pt.id ? { ...x, is_active: e.target.checked ? 1 : 0 } : x
                              )
                            )
                          }
                        />
                      </td>
                      <td className="flex gap-2">
                        {!viewDeletedTypes ? (
                          <>
                            <button className="btn btn-secondary btn-sm" onClick={() => handleUpdateType(pt)}>
                              Save
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => setDeleteTarget({ mode: 'delete', entityType: 'product_type', ids: [pt.id], label: pt.name })}
                            >
                              <Trash2 size={13} />
                            </button>
                          </>
                        ) : (
                          <>
                            <button type="button" className="btn btn-primary btn-sm" onClick={() => handleRestoreTrash('product_type', [pt.id])}>
                              <RotateCcw size={13} /> Restore
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => setDeleteTarget({ mode: 'purge', entityType: 'product_type', ids: [pt.id], label: pt.name })}
                            >
                              <Trash2 size={13} /> Purge
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <form onSubmit={handleAddType} className="form-grid mt-3 card-soft">
              <div className="form-group">
                <label>New Type Name</label>
                <input
                  className="input"
                  value={newType.name}
                  onChange={(e) => setNewType({ ...newType, name: e.target.value })}
                  required
                />
              </div>
              <div className="form-group">
                <label>Barcode Prefix</label>
                <input
                  className="input"
                  value={newType.barcode_prefix}
                  onChange={(e) => setNewType({ ...newType, barcode_prefix: e.target.value })}
                />
              </div>
              <div className="form-group">
                <label>Default GST %</label>
                <input
                  className="input"
                  type="number"
                  value={newType.default_gst_pct}
                  onChange={(e) => setNewType({ ...newType, default_gst_pct: Number(e.target.value) })}
                />
              </div>
              <div className="form-group" style={{ justifyContent: 'flex-end' }}>
                <button type="submit" className="btn btn-primary">
                  <Plus size={14} /> Add Product Type
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {tab === 'labels' && (
        <form className="card" onSubmit={handleSaveSettings}>
          <div className="flex-between mb-3" style={{ flexWrap: 'wrap', gap: 8 }}>
            <h3 style={{ margin: 0 }}>Barcode Label Dimensions &amp; Printer Settings</h3>
            <div className="flex gap-2">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  setSettings((p) => ({
                    ...p,
                    label_width_mm: '35',
                    label_height_mm: '15',
                    label_columns: '2',
                    label_gap_mm: '3',
                    label_vertical_gap_mm: '3',
                    label_margin_left_mm: '1',
                    label_margin_right_mm: '1',
                    label_margin_top_mm: '0.5',
                    label_show_shop_name: 'false',
                  }))
                }
              >
                Preset: 35×15 mm (2-up)
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  setSettings((p) => ({
                    ...p,
                    label_width_mm: '35',
                    label_height_mm: '15',
                    label_columns: '2',
                    label_gap_mm: '0',
                    label_vertical_gap_mm: '0',
                    label_margin_left_mm: '0',
                    label_margin_right_mm: '30',
                    label_margin_top_mm: '1.5',
                    label_show_shop_name: 'false',
                  }))
                }
              >
                Preset: 35×15 (100mm roll, 30mm tail)
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  setSettings((p) => ({
                    ...p,
                    label_width_mm: '50',
                    label_height_mm: '25',
                    label_columns: '2',
                    label_gap_mm: '3',
                    label_vertical_gap_mm: '3',
                    label_margin_left_mm: '1',
                    label_margin_right_mm: '1',
                    label_margin_top_mm: '1',
                    label_show_shop_name: 'true',
                  }))
                }
              >
                Preset: 50×25 mm (2-up)
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  try {
                    const labelOverrides = Object.fromEntries(
                      Object.entries(settings).filter(([k]) => k.startsWith('label_'))
                    );
                    const res = await api.post(
                      '/labels/calibration-pdf',
                      { settings_override: labelOverrides },
                      { responseType: 'blob' }
                    );
                    const url = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
                    window.open(url, '_blank');
                  } catch {
                    toast.error('Failed to generate calibration sheet');
                  }
                }}
              >
                Calibration Test Sheet
              </button>
            </div>
          </div>

          <div className="form-grid">
            <div className="form-group">
              <label>Label Width (mm)</label>
              <input className="input" type="number" step="0.5" value={settings.label_width_mm || '35'} onChange={(e) => setField('label_width_mm', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Label Height (mm)</label>
              <input className="input" type="number" step="0.5" value={settings.label_height_mm || '15'} onChange={(e) => setField('label_height_mm', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Columns (Labels Per Row)</label>
              <input className="input" type="number" min={1} max={4} value={settings.label_columns || '2'} onChange={(e) => setField('label_columns', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Horizontal Gap (mm)</label>
              <input className="input" type="number" step="0.5" value={settings.label_gap_mm ?? '3'} onChange={(e) => setField('label_gap_mm', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Vertical Gap (mm)</label>
              <input className="input" type="number" step="0.5" value={settings.label_vertical_gap_mm ?? '3'} onChange={(e) => setField('label_vertical_gap_mm', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Left Offset / Side Margin (mm)</label>
              <input className="input" type="number" step="0.5" value={settings.label_margin_left_mm ?? '1'} onChange={(e) => setField('label_margin_left_mm', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Right Blank Space / Margin (mm)</label>
              <input className="input" type="number" step="0.5" min={0} value={settings.label_margin_right_mm ?? settings.label_margin_left_mm ?? '1'} onChange={(e) => setField('label_margin_right_mm', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Top Offset (mm)</label>
              <input className="input" type="number" step="0.5" value={settings.label_margin_top_mm ?? '0.5'} onChange={(e) => setField('label_margin_top_mm', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Printer DPI</label>
              <select className="select" value={settings.label_dpi || '203'} onChange={(e) => setField('label_dpi', e.target.value)}>
                <option value="203">203 DPI (Standard Thermal)</option>
                <option value="300">300 DPI (High Resolution)</option>
              </select>
            </div>
            <div className="form-group">
              <label>Computed PDF Page Size (mm, read-only)</label>
              <input
                className="input"
                readOnly
                style={{ background: 'var(--soft)' }}
                value={`${(
                  Number(settings.label_margin_left_mm ?? 1) +
                  Number(settings.label_columns || 2) * Number(settings.label_width_mm || 35) +
                  Math.max(0, Number(settings.label_columns || 2) - 1) * Number(settings.label_gap_mm ?? 3) +
                  Number(
                    settings.label_margin_right_mm !== undefined && settings.label_margin_right_mm !== ''
                      ? settings.label_margin_right_mm
                      : settings.label_margin_left_mm ?? 1
                  )
                ).toFixed(1)} × ${(
                  Number(settings.label_height_mm || 15) +
                  Number(settings.label_vertical_gap_mm ?? 3)
                ).toFixed(1)}`}
              />
            </div>
            <div className="form-group">
              <label>Generated Barcode Format (new items)</label>
              <select className="select" value={settings.generated_barcode_format || 'numeric'} onChange={(e) => setField('generated_barcode_format', e.target.value)}>
                <option value="numeric">Numeric Only (Code128C compact — default)</option>
                <option value="prefixed">With Prefix (KJ / KU)</option>
              </select>
            </div>
          </div>

          <div className="flex gap-3 mt-3" style={{ flexWrap: 'wrap' }}>
            {[
              ['label_show_shop_name', 'Show Shop Name (50×25)'],
              ['label_show_product_name', 'Show Product Name'],
              ['label_show_size_colour', 'Show Size & Colour'],
              ['label_show_barcode_number', 'Show Barcode Number'],
              ['label_show_price', 'Show Price'],
            ].map(([k, label]) => (
              <label key={k} className="flex gap-2" style={{ alignItems: 'center' }}>
                <input
                  type="checkbox"
                  checked={k === 'label_show_shop_name' ? settings[k] === 'true' : settings[k] !== 'false'}
                  onChange={(e) => setField(k, e.target.checked ? 'true' : 'false')}
                />
                {label}
              </label>
            ))}
          </div>

          <div className="banner-info mt-3" style={{ fontSize: 12.5 }}>
            <strong>Thermal-Transfer Printer Tips:</strong> Choose the exact custom paper size in your printer driver (Roll Width × Label Height), set Scale to <strong>100%</strong>, disable headers/footers and margins, and run your printer&apos;s gap/label calibration after loading a new ribbon or roll.
          </div>

          <div className="mt-3 text-right">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              <Save size={15} /> Save Label Settings
            </button>
          </div>
        </form>
      )}

      {tab === 'staff' && (
        <form className="card" onSubmit={handleSaveSettings}>
          <h3>Staff Permissions, Lots, Commission &amp; Security</h3>
          <div className="form-grid">
            <div className="form-group">
              <label>Auto-Lock Idle Minutes (0 = off)</label>
              <input className="input" type="number" min={0} value={settings.auto_lock_minutes || '15'} onChange={(e) => setField('auto_lock_minutes', e.target.value)} />
            </div>
            <div className="form-group">
              <label>Admin WhatsApp Mobile (for Forgot Password OTP)</label>
              <input className="input" value={settings.admin_phone || ''} onChange={(e) => setField('admin_phone', e.target.value)} placeholder="10-digit mobile" />
            </div>
            <div className="form-group">
              <label>Bill Type for Existing/Opening Stock</label>
              <select className="select" value={settings.existing_stock_bill_type || 'gst'} onChange={(e) => setField('existing_stock_bill_type', e.target.value)}>
                <option value="gst">GST Stock Lot</option>
                <option value="estimate">Estimated Stock Lot</option>
              </select>
            </div>
          </div>

          <div className="card-soft mt-3">
            <strong>Staff Permissions</strong>
            <div className="flex gap-3 mt-2" style={{ flexWrap: 'wrap' }}>
              <label className="flex gap-2" style={{ alignItems: 'center' }}>
                <input type="checkbox" checked={settings.staff_can_view_inventory !== 'false'} onChange={(e) => setField('staff_can_view_inventory', e.target.checked ? 'true' : 'false')} />
                Staff can view Inventory (stock &amp; selling prices; cost hidden)
              </label>
              <label className="flex gap-2" style={{ alignItems: 'center' }}>
                <input type="checkbox" checked={settings.staff_can_add_inventory !== 'false'} onChange={(e) => setField('staff_can_add_inventory', e.target.checked ? 'true' : 'false')} />
                Staff can add products / stock
              </label>
              <label className="flex gap-2" style={{ alignItems: 'center' }}>
                <input type="checkbox" checked={settings.staff_can_edit_inventory !== 'false'} onChange={(e) => setField('staff_can_edit_inventory', e.target.checked ? 'true' : 'false')} />
                Staff can edit products
              </label>
              <label className="flex gap-2" style={{ alignItems: 'center' }}>
                <input type="checkbox" checked={settings.allow_staff_est_to_gst !== 'false'} onChange={(e) => setField('allow_staff_est_to_gst', e.target.checked ? 'true' : 'false')} />
                Staff can move Estimated item to GST bill
              </label>
              <label className="flex gap-2" style={{ alignItems: 'center' }}>
                <input type="checkbox" checked={settings.block_gst_to_estimate !== 'false'} onChange={(e) => setField('block_gst_to_estimate', e.target.checked ? 'true' : 'false')} />
                Block moving GST stock onto Estimated bill
              </label>
              <label className="flex gap-2" style={{ alignItems: 'center' }}>
                <input type="checkbox" checked={settings.allow_staff_returns_with_admin_pin === 'true'} onChange={(e) => setField('allow_staff_returns_with_admin_pin', e.target.checked ? 'true' : 'false')} />
                Allow Staff to Process Returns with Admin Password
              </label>
            </div>
          </div>

          <div className="card-soft mt-3">
            <strong>Target-Based Employee Commission Rule</strong>
            <div className="form-grid mt-2">
              <div className="form-group">
                <label>Sales Target Amount (₹)</label>
                <input className="input" type="number" min={1} value={settings.commission_target_amount || '5000'} onChange={(e) => setField('commission_target_amount', e.target.value)} />
              </div>
              <div className="form-group">
                <label>Reward Per Target (₹)</label>
                <input className="input" type="number" min={0} value={settings.commission_target_reward || '100'} onChange={(e) => setField('commission_target_reward', e.target.value)} />
              </div>
              <div className="form-group">
                <label>Calculation Period</label>
                <select className="select" value={settings.commission_period || 'monthly'} onChange={(e) => setField('commission_period', e.target.value)}>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </div>
              <div className="form-group">
                <label>New Commission Rule Applies From</label>
                <input className="input" type="date" value={settings.commission_new_rule_from || ''} onChange={(e) => setField('commission_new_rule_from', e.target.value)} />
              </div>
            </div>
            <label className="flex gap-2 mt-2" style={{ alignItems: 'center' }}>
              <input type="checkbox" checked={settings.commission_include_estimated !== 'false'} onChange={(e) => setField('commission_include_estimated', e.target.checked ? 'true' : 'false')} />
              Include Estimated bills in net sales target
            </label>
          </div>

          <div className="mt-3 text-right">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              <Save size={15} /> Save Settings
            </button>
          </div>
        </form>
      )}

      {tab === 'users' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="card">
            <h3><ShieldCheck size={17} style={{ verticalAlign: 'middle', marginRight: 6 }} />Admin One-Time Recovery Code</h3>
            <p className="text-muted">
              Generate a one-time recovery code to reset the admin password even if WhatsApp is offline. Usable once, then automatically replaced.
            </p>
            <form onSubmit={handleGenerateRecoveryCode} className="flex gap-2" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div className="form-group" style={{ minWidth: 240 }}>
                <label>Confirm Current Admin Password *</label>
                <input className="input" type="password" value={recoveryPwd} onChange={(e) => setRecoveryPwd(e.target.value)} required />
              </div>
              <button type="submit" className="btn btn-primary">
                <KeyRound size={15} /> Generate Recovery Code
              </button>
            </form>
            {generatedCode && (
              <div className="banner-info mt-3 flex-between">
                <div>
                  <strong>Save this code now (shown once): </strong>
                  <code style={{ fontSize: 16 }}>{generatedCode}</code>
                </div>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadRecoveryCode(generatedCode)}>
                  <Download size={14} /> Download .txt
                </button>
              </div>
            )}
          </div>

          {tempPwdInfo && (
            <div className="banner-info flex-between">
              <div>
                <strong>Temporary password for <code>{tempPwdInfo.username}</code> (shown once):</strong>{' '}
                <code style={{ fontSize: 16, userSelect: 'all' }}>{tempPwdInfo.tempPassword}</code> (user will be forced to change it on next login)
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    navigator.clipboard?.writeText(tempPwdInfo.tempPassword);
                    toast.success('Copied temporary password');
                  }}
                >
                  Copy
                </button>
                <button className="btn btn-ghost btn-sm" onClick={() => setTempPwdInfo(null)}>Dismiss</button>
              </div>
            </div>
          )}

          <div className="card">
            <h3>Change My Admin Password</h3>
            <form onSubmit={handleChangeOwnPassword} className="form-grid">
              <div className="form-group">
                <label>Current Password *</label>
                <input
                  className="input"
                  type="password"
                  value={myPwd.currentPassword}
                  onChange={(e) => setMyPwd({ ...myPwd, currentPassword: e.target.value })}
                  required
                />
              </div>
              <div className="form-group">
                <label>New Password (min 8 chars) *</label>
                <input
                  className="input"
                  type="password"
                  minLength={8}
                  value={myPwd.newPassword}
                  onChange={(e) => setMyPwd({ ...myPwd, newPassword: e.target.value })}
                  required
                />
              </div>
              <div className="form-group">
                <label>Confirm New Password *</label>
                <input
                  className="input"
                  type="password"
                  minLength={8}
                  value={myPwd.confirmPassword}
                  onChange={(e) => setMyPwd({ ...myPwd, confirmPassword: e.target.value })}
                  required
                />
              </div>
              <div className="form-group" style={{ justifyContent: 'flex-end' }}>
                <button type="submit" className="btn btn-primary">
                  <KeyRound size={15} /> Update My Password
                </button>
              </div>
            </form>
          </div>

          <div className="card">
            <h3>Create Staff / Admin Login</h3>
            <form onSubmit={handleCreateUser} className="form-grid">
              <div className="form-group">
                <label>Username *</label>
                <input className="input" value={newUser.username} onChange={(e) => setNewUser({ ...newUser, username: e.target.value })} required />
              </div>
              <div className="form-group">
                <label>Full Name *</label>
                <input className="input" value={newUser.full_name} onChange={(e) => setNewUser({ ...newUser, full_name: e.target.value })} required />
              </div>
              <div className="form-group">
                <label>Password (min 8 chars) *</label>
                <input className="input" type="password" minLength={8} value={newUser.password} onChange={(e) => setNewUser({ ...newUser, password: e.target.value })} required />
              </div>
              <div className="form-group">
                <label>Role</label>
                <select className="select" value={newUser.role} onChange={(e) => setNewUser({ ...newUser, role: e.target.value })}>
                  <option value="staff">Staff (POS + Inventory + WhatsApp)</option>
                  <option value="admin">Admin (Full Access)</option>
                </select>
              </div>
              <div className="form-group" style={{ justifyContent: 'flex-end' }}>
                <button type="submit" className="btn btn-primary">
                  <UserPlus size={15} /> Create Login
                </button>
              </div>
            </form>
          </div>

          <div className="card">
            <div className="flex-between mb-2">
              <div className="tabs">
                <button type="button" className={`tab-btn ${!viewDeletedUsers ? 'active' : ''}`} onClick={() => { setViewDeletedUsers(false); setSelectedUserIds([]); }}>
                  Existing Logins ({users.length})
                </button>
                <button type="button" className={`tab-btn ${viewDeletedUsers ? 'active' : ''}`} onClick={() => { setViewDeletedUsers(true); setSelectedUserIds([]); }}>
                  Deleted Logins ({deletedUsers.length})
                </button>
              </div>
              {selectedUserIds.length > 0 && (
                <div className="flex gap-2">
                  {!viewDeletedUsers ? (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => setDeleteTarget({ mode: 'delete', entityType: 'user', ids: selectedUserIds, label: `${selectedUserIds.length} logins` })}
                    >
                      <Trash2 size={13} /> Delete Selected
                    </button>
                  ) : (
                    <>
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => handleRestoreTrash('user', selectedUserIds)}>
                        <RotateCcw size={13} /> Restore Selected
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => setDeleteTarget({ mode: 'purge', entityType: 'user', ids: selectedUserIds, label: `${selectedUserIds.length} logins` })}
                      >
                        <Trash2 size={13} /> Purge Selected
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: 32 }}>
                      <input
                        type="checkbox"
                        checked={(viewDeletedUsers ? deletedUsers : users).length > 0 && selectedUserIds.length === (viewDeletedUsers ? deletedUsers : users).length}
                        onChange={(e) => setSelectedUserIds(e.target.checked ? (viewDeletedUsers ? deletedUsers : users).map((x) => x.id) : [])}
                      />
                    </th>
                    <th>Username</th>
                    <th>Full Name</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(viewDeletedUsers ? deletedUsers : users).map((u) => (
                    <tr key={u.id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selectedUserIds.includes(u.id)}
                          onChange={() => setSelectedUserIds((p) => (p.includes(u.id) ? p.filter((x) => x !== u.id) : [...p, u.id]))}
                        />
                      </td>
                      <td><code>{u.username}</code></td>
                      <td>{u.full_name}</td>
                      <td>
                        <span className="badge badge-brown">{u.role}</span>
                      </td>
                      <td>
                        <span className={`badge ${u.is_active ? 'badge-success' : 'badge-danger'}`}>
                          {u.is_active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="flex gap-2">
                        {!viewDeletedUsers ? (
                          u.id === currentUser?.id ? (
                            <span className="text-muted" style={{ fontSize: 12 }}>
                              Current account (use Change My Admin Password above)
                            </span>
                          ) : (
                            <>
                              <button className="btn btn-secondary btn-sm" onClick={() => handleResetPassword(u)}>
                                Reset Password
                              </button>
                              <button className="btn btn-secondary btn-sm" onClick={() => handleToggleUser(u)}>
                                {u.is_active ? 'Disable' : 'Enable'}
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                onClick={() => setDeleteTarget({ mode: 'delete', entityType: 'user', ids: [u.id], label: u.username })}
                              >
                                <Trash2 size={13} />
                              </button>
                            </>
                          )
                        ) : (
                          <>
                            <button type="button" className="btn btn-primary btn-sm" onClick={() => handleRestoreTrash('user', [u.id])}>
                              <RotateCcw size={13} /> Restore
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => setDeleteTarget({ mode: 'purge', entityType: 'user', ids: [u.id], label: u.username })}
                            >
                              <Trash2 size={13} /> Purge
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'backup' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="card">
            <h3><Database size={17} style={{ verticalAlign: 'middle', marginRight: 6 }} />Automatic &amp; Manual Backups (SQLite + Uploads)</h3>
            <p className="text-muted">
              Automatic daily backups run using SQLite online backup (keeps newest 30 snapshots). A backup is also created before every migration and update.
            </p>

            <form onSubmit={handleSaveSettings} className="flex gap-2 mb-3" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div className="form-group" style={{ flex: 1, minWidth: 260 }}>
                <label>Optional Secondary Backup Folder (USB Drive or Synced Google Drive / OneDrive Folder)</label>
                <input
                  className="input"
                  value={settings.secondary_backup_dir || ''}
                  onChange={(e) => setField('secondary_backup_dir', e.target.value)}
                  placeholder="e.g. D:\\KrishnaBackups or C:\\Users\\Shop\\OneDrive\\Backups"
                />
              </div>
              <button type="submit" className="btn btn-secondary" disabled={saving}>
                <Save size={14} /> Save Folder
              </button>
            </form>

            <div className="flex gap-2" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={async () => {
                  try {
                    const { data } = await api.post('/import-export/backup-now', { reason: 'manual' });
                    setBackupsList(data.backups || []);
                    toast.success(`Backup saved: ${data.snapshot.fileName}`);
                    loadAll();
                  } catch (err) {
                    toast.error(err.response?.data?.error || 'Backup failed');
                  }
                }}
              >
                <Database size={15} /> Backup Now (DB + Uploads)
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                onClick={async () => {
                  try {
                    const res = await api.get('/import-export/backup?bundle=zip', { responseType: 'blob' });
                    const url = URL.createObjectURL(new Blob([res.data]));
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `krishna-collection-backup-${new Date().toISOString().slice(0, 10)}.zip`;
                    a.click();
                    URL.revokeObjectURL(url);
                    toast.success('Full backup ZIP downloaded');
                  } catch {
                    toast.error('Backup download failed');
                  }
                }}
              >
                <Download size={15} /> Download Full Backup (.zip)
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                onClick={async () => {
                  try {
                    const res = await api.get('/import-export/backup', { responseType: 'blob' });
                    const url = URL.createObjectURL(new Blob([res.data]));
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `krishna-collection-backup-${new Date().toISOString().slice(0, 10)}.db`;
                    a.click();
                    URL.revokeObjectURL(url);
                    toast.success('Database .db downloaded');
                  } catch {
                    toast.error('Backup download failed');
                  }
                }}
              >
                <Download size={15} /> Download .db Only
              </button>

              <label className="btn btn-secondary" style={{ cursor: 'pointer' }}>
                <Upload size={15} /> Restore from .db / .zip
                <input
                  type="file"
                  accept=".db,.sqlite,.zip"
                  hidden
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    if (!window.confirm('Restoring will replace current database data. Continue?')) return;
                    const fd = new FormData();
                    fd.append('backup', f);
                    try {
                      await api.post('/import-export/restore', fd);
                      toast.success('Database restored cleanly! Reloading...');
                      setTimeout(() => window.location.reload(), 900);
                    } catch (err) {
                      toast.error(err.response?.data?.error || 'Restore failed');
                    }
                  }}
                />
              </label>
            </div>

            {backupsList.length > 0 && (
              <div className="table-wrap mt-3">
                <table>
                  <thead>
                    <tr>
                      <th>Backup File</th>
                      <th>Date</th>
                      <th>Size</th>
                    </tr>
                  </thead>
                  <tbody>
                    {backupsList.slice(0, 10).map((b) => (
                      <tr key={b.fileName}>
                        <td><code>{b.fileName}</code></td>
                        <td>{new Date(b.createdAt).toLocaleString()}</td>
                        <td>{(b.sizeBytes / 1024).toFixed(1)} KB</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card">
            <h3>Export Data Tables (Excel)</h3>
            <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
              {['products', 'inventory', 'sales', 'customers', 'employees'].map((entity) => (
                <button
                  key={entity}
                  type="button"
                  className="btn btn-secondary"
                  onClick={async () => {
                    try {
                      const res = await api.get(`/import-export/export/${entity}`, {
                        params: { format: 'xlsx' },
                        responseType: 'blob',
                      });
                      const url = URL.createObjectURL(new Blob([res.data]));
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `${entity}.xlsx`;
                      a.click();
                      URL.revokeObjectURL(url);
                    } catch {
                      toast.error(`Failed to export ${entity}`);
                    }
                  }}
                >
                  <Download size={14} /> Export {entity}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'about' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="card">
            <div className="flex-between mb-3">
              <h3 style={{ margin: 0 }}><Info size={17} style={{ verticalAlign: 'middle', marginRight: 6 }} />About Beauty &amp; More POS</h3>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={async () => {
                  try {
                    const res = await api.get('/updates/diagnostics', { responseType: 'blob' });
                    const url = URL.createObjectURL(new Blob([res.data]));
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `krishna-diagnostics-${new Date().toISOString().slice(0, 10)}.zip`;
                    a.click();
                    URL.revokeObjectURL(url);
                    toast.success('Diagnostics ZIP exported (no DB or secrets included)');
                  } catch {
                    toast.error('Diagnostics export failed');
                  }
                }}
              >
                <Download size={14} /> Export Diagnostics (.zip)
              </button>
            </div>

            {aboutInfo && (
              <div className="form-grid" style={{ fontSize: 13 }}>
                <div className="card-soft"><strong>App Version:</strong> <code>v{aboutInfo.version}</code></div>
                <div className="card-soft"><strong>Build Date:</strong> {new Date(aboutInfo.buildDate).toLocaleString()}</div>
                <div className="card-soft"><strong>Service Status:</strong> <span className="badge badge-success">{aboutInfo.serviceStatus}</span></div>
                <div className="card-soft"><strong>Database Size:</strong> {(aboutInfo.dbSizeBytes / 1024).toFixed(1)} KB</div>
                <div className="card-soft"><strong>Last Backup:</strong> {aboutInfo.lastBackupAt ? new Date(aboutInfo.lastBackupAt).toLocaleString() : 'None yet'}</div>
                <div className="card-soft" style={{ gridColumn: '1 / -1' }}><strong>Data Folder:</strong> <code>{aboutInfo.dataDir}</code></div>
              </div>
            )}
          </div>

          <div className="card">
            <h3>Install Offline Update (.kcupdate)</h3>
            <p className="text-muted">
              Select a signed <code>krishna-update-*.kcupdate</code> package. Every signature and file SHA-256 hash is verified before updating, with automatic health check rollback.
            </p>
            <div className="flex gap-2" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                type="file"
                accept=".kcupdate,.zip"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  setUpdateFile(f || null);
                  setUpdateInspect(null);
                  if (!f) return;
                  const fd = new FormData();
                  fd.append('package', f);
                  try {
                    const { data } = await api.post('/updates/inspect', fd);
                    setUpdateInspect(data);
                  } catch (err) {
                    toast.error(err.response?.data?.error || 'Invalid update package');
                  }
                }}
              />
            </div>

            {updateInspect && (
              <div className="banner-info mt-3" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <strong>Verified Package: v{updateInspect.manifest.version}</strong> ({updateInspect.manifest.fileCount} files)
                  <div className="text-muted" style={{ fontSize: 12.5 }}>{updateInspect.manifest.changelog}</div>
                </div>
                {updateInspect.isDowngrade && (
                  <label className="flex gap-2" style={{ alignItems: 'center', color: 'var(--danger)' }}>
                    <input
                      type="checkbox"
                      checked={confirmDowngrade}
                      onChange={(e) => setConfirmDowngrade(e.target.checked)}
                    />
                    Confirm Downgrade (v{updateInspect.manifest.version} &lt; current v{updateInspect.currentVersion})
                  </label>
                )}
                <div className="flex gap-2" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <div className="form-group">
                    <label>Confirm Admin Password *</label>
                    <input
                      className="input"
                      type="password"
                      value={updateAdminPwd}
                      onChange={(e) => setUpdateAdminPwd(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!updateAdminPwd || (updateInspect.isDowngrade && !confirmDowngrade)}
                    onClick={async () => {
                      if (!updateFile) return;
                      const fd = new FormData();
                      fd.append('package', updateFile);
                      fd.append('adminPassword', updateAdminPwd);
                      fd.append('confirmDowngrade', String(confirmDowngrade));
                      try {
                        await api.post('/updates/apply', fd);
                        setUpdatingOverlay(true);
                        const poll = setInterval(async () => {
                          try {
                            const r = await fetch('/api/health');
                            if (r.ok) {
                              clearInterval(poll);
                              window.location.reload();
                            }
                          } catch {
                            // still restarting
                          }
                        }, 1500);
                      } catch (err) {
                        toast.error(err.response?.data?.error || 'Update failed');
                      }
                    }}
                  >
                    <RefreshCw size={14} /> Install Update
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="card">
            <h3>Rollback to Previous Version (Last 3 Snapshots)</h3>
            {(aboutInfo?.versionsAvailable || []).length === 0 ? (
              <p className="text-muted">No prior version snapshots recorded yet.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Snapshot</th>
                      <th>Saved At</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {aboutInfo.versionsAvailable.map((v) => (
                      <tr key={v.id}>
                        <td><code>{v.id}</code></td>
                        <td>{new Date(v.createdAt).toLocaleString()}</td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={async () => {
                              const pwd = window.prompt('Enter Admin Password to roll back to this version:');
                              if (!pwd) return;
                              try {
                                const { data } = await api.post('/updates/rollback', {
                                  snapshotId: v.id,
                                  adminPassword: pwd,
                                });
                                toast.success(data.message);
                              } catch (err) {
                                toast.error(err.response?.data?.error || 'Rollback failed');
                              }
                            }}
                          >
                            <RotateCcw size={13} /> Rollback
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
      )}

      {updatingOverlay && (
        <div className="modal-backdrop">
          <div className="modal modal-sm" style={{ textAlign: 'center', padding: 28 }}>
            <h3>Updating, do not close this window</h3>
            <p className="text-muted">
              Backing up data, installing update, and waiting for server health check...
            </p>
          </div>
        </div>
      )}
      <AdminDeleteModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDone={async () => {
          setDeleteTarget(null);
          await loadAll();
          await refreshMe();
        }}
      />
    </div>
  );
}
