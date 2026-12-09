import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { UserPlus, CalendarCheck, BarChart2, CheckCircle2, Trash2, RotateCcw } from 'lucide-react';
import api from '../api/client';
import AdminDeleteModal from '../components/AdminDeleteModal';

export default function Employees() {
  const [tab, setTab] = useState('list');
  const [employees, setEmployees] = useState([]);
  const [commissionConfig, setCommissionConfig] = useState({
    targetAmount: 5000,
    targetReward: 100,
    periodType: 'monthly',
  });
  const [report, setReport] = useState([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [periodTypeOverride, setPeriodTypeOverride] = useState('');
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));

  const [form, setForm] = useState({
    name: '',
    phone: '',
    role_title: 'Salesperson',
    commission_type: 'percent_all',
    target_amount_override: '',
    target_reward_override: '',
  });

  const [attDate, setAttDate] = useState(new Date().toISOString().slice(0, 10));
  const [attendance, setAttendance] = useState([]);
  const [viewDeletedEmp, setViewDeletedEmp] = useState(false);
  const [viewDeletedAtt, setViewDeletedAtt] = useState(false);
  const [selectedEmpIds, setSelectedEmpIds] = useState([]);
  const [selectedAttIds, setSelectedAttIds] = useState([]);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const loadAll = async () => {
    setSelectedEmpIds([]);
    try {
      const empRes = await api.get('/employees', {
        params: { deleted: viewDeletedEmp ? '1' : undefined },
      });
      setEmployees(empRes.data.employees || []);
      if (empRes.data.commissionConfig) {
        setCommissionConfig(empRes.data.commissionConfig);
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load employees');
    }
  };

  const loadReport = async () => {
    try {
      const { data } = await api.get('/employees/commission-report', {
        params: {
          from: from || undefined,
          to: to || undefined,
          period_type: periodTypeOverride || undefined,
        },
      });
      setReport(data.report || []);
      if (data.config) setCommissionConfig(data.config);
    } catch {
      toast.error('Failed to load commission report');
    }
  };

  const loadAttendance = async (d = attDate) => {
    setSelectedAttIds([]);
    try {
      const { data } = await api.get('/employees/attendance', {
        params: { date: d, deleted: viewDeletedAtt ? '1' : undefined },
      });
      setAttendance(data.attendance || []);
    } catch {
      toast.error('Failed to load attendance');
    }
  };

  useEffect(() => {
    loadAll();
    loadReport();
  }, [viewDeletedEmp]);

  useEffect(() => {
    if (tab === 'attendance') loadAttendance();
  }, [tab, attDate, viewDeletedAtt]);

  const handleRestore = async (entityType, ids) => {
    try {
      await api.post('/trash/restore', { entityType, ids });
      toast.success(`Restored ${ids.length} item(s)`);
      if (entityType === 'attendance') loadAttendance();
      else loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Restore failed');
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    try {
      await api.post('/employees', {
        name: form.name,
        phone: form.phone,
        role_title: form.role_title,
        commission_type: form.commission_type,
        target_amount_override:
          form.target_amount_override === '' ? null : Number(form.target_amount_override),
        target_reward_override:
          form.target_reward_override === '' ? null : Number(form.target_reward_override),
      });
      toast.success('Employee added');
      setForm({
        name: '',
        phone: '',
        role_title: 'Salesperson',
        commission_type: 'percent_all',
        target_amount_override: '',
        target_reward_override: '',
      });
      loadAll();
      loadReport();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to add employee');
    }
  };

  const handleMarkPaid = async (row) => {
    try {
      await api.post('/employees/commission-periods/pay', {
        employee_id: row.employee_id,
        period_key: row.period_key,
        period_type: row.period_type,
        paid_at: payDate,
      });
      toast.success(`Marked ${row.name} (${row.period_key}) as Paid`);
      loadReport();
      loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not mark period as paid');
    }
  };

  const handleSaveAttendance = async () => {
    try {
      await api.post('/employees/attendance', { date: attDate, records: attendance });
      toast.success('Attendance saved');
    } catch {
      toast.error('Could not save attendance');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="tabs">
        <button className={`tab-btn ${tab === 'list' ? 'active' : ''}`} onClick={() => setTab('list')}>
          Employees &amp; Target Progress
        </button>
        <button className={`tab-btn ${tab === 'report' ? 'active' : ''}`} onClick={() => { setTab('report'); loadReport(); }}>
          <BarChart2 size={14} style={{ verticalAlign: 'middle', marginRight: 4 }} />
          Commission Report
        </button>
        <button className={`tab-btn ${tab === 'attendance' ? 'active' : ''}`} onClick={() => setTab('attendance')}>
          <CalendarCheck size={14} style={{ verticalAlign: 'middle', marginRight: 4 }} />
          Attendance
        </button>
      </div>

      {tab === 'list' && (
        <>
          <div className="card">
            <div className="flex-between mb-2">
              <h3 style={{ margin: 0 }}>Add Employee</h3>
              <span className="badge badge-brown">
                Global Rule: ₹{commissionConfig.targetReward} per full ₹{commissionConfig.targetAmount} ({commissionConfig.periodType})
              </span>
            </div>
            <form onSubmit={handleCreate} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="form-grid">
                <div className="form-group">
                  <label>Name *</label>
                  <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
                </div>
                <div className="form-group">
                  <label>Phone</label>
                  <input className="input" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                </div>
                <div className="form-group">
                  <label>Role</label>
                  <input className="input" value={form.role_title} onChange={(e) => setForm({ ...form, role_title: e.target.value })} />
                </div>
                <div className="form-group">
                  <label>Commission Participation</label>
                  <select className="select" value={form.commission_type} onChange={(e) => setForm({ ...form, commission_type: e.target.value })}>
                    <option value="percent_all">Target-Based Commission</option>
                    <option value="none">No Commission</option>
                  </select>
                </div>
                {form.commission_type !== 'none' && (
                  <>
                    <div className="form-group">
                      <label>Target Override ₹ (optional)</label>
                      <input
                        className="input"
                        type="number"
                        min="1"
                        placeholder={`Default ₹${commissionConfig.targetAmount}`}
                        value={form.target_amount_override}
                        onChange={(e) => setForm({ ...form, target_amount_override: e.target.value })}
                      />
                    </div>
                    <div className="form-group">
                      <label>Reward Override ₹ (optional)</label>
                      <input
                        className="input"
                        type="number"
                        min="0"
                        placeholder={`Default ₹${commissionConfig.targetReward}`}
                        value={form.target_reward_override}
                        onChange={(e) => setForm({ ...form, target_reward_override: e.target.value })}
                      />
                    </div>
                  </>
                )}
              </div>

              <div className="text-right">
                <button type="submit" className="btn btn-primary">
                  <UserPlus size={15} /> Add Employee
                </button>
              </div>
            </form>
          </div>

          <div className="card">
            <div className="flex-between mb-3">
              <div className="tabs">
                <button className={`tab-btn ${!viewDeletedEmp ? 'active' : ''}`} onClick={() => setViewDeletedEmp(false)}>
                  Staff List &amp; Current Period Progress
                </button>
                <button className={`tab-btn ${viewDeletedEmp ? 'active' : ''}`} onClick={() => setViewDeletedEmp(true)}>
                  Deleted Employees
                </button>
              </div>
              {selectedEmpIds.length > 0 && (
                <div className="flex gap-2">
                  {!viewDeletedEmp ? (
                    <button
                      className="btn btn-danger btn-sm"
                      onClick={() =>
                        setDeleteTarget({ mode: 'delete', entityType: 'employee', ids: selectedEmpIds, label: `${selectedEmpIds.length} employees` })
                      }
                    >
                      <Trash2 size={13} /> Delete Selected ({selectedEmpIds.length})
                    </button>
                  ) : (
                    <>
                      <button className="btn btn-primary btn-sm" onClick={() => handleRestore('employee', selectedEmpIds)}>
                        <RotateCcw size={13} /> Restore Selected
                      </button>
                      <button
                        className="btn btn-danger btn-sm"
                        onClick={() =>
                          setDeleteTarget({ mode: 'purge', entityType: 'employee', ids: selectedEmpIds, label: `${selectedEmpIds.length} employees` })
                        }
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
                        checked={employees.length > 0 && selectedEmpIds.length === employees.length}
                        onChange={(e) => setSelectedEmpIds(e.target.checked ? employees.map((x) => x.id) : [])}
                      />
                    </th>
                    <th>Name</th>
                    <th>Phone / Role</th>
                    <th>Target Rule</th>
                    <th>Current Period Net Sales</th>
                    <th>Earned</th>
                    <th>Next Target Progress</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {employees.map((e) => {
                    const cur = e.current_period;
                    const tAmt = e.target_amount_override || commissionConfig.targetAmount;
                    const tRew = e.target_reward_override ?? commissionConfig.targetReward;
                    return (
                      <tr key={e.id}>
                        <td>
                          <input
                            type="checkbox"
                            checked={selectedEmpIds.includes(e.id)}
                            onChange={() =>
                              setSelectedEmpIds((p) => (p.includes(e.id) ? p.filter((x) => x !== e.id) : [...p, e.id]))
                            }
                          />
                        </td>
                        <td><strong>{e.name}</strong></td>
                        <td>
                          <div>{e.role_title}</div>
                          <div className="text-muted" style={{ fontSize: 11.5 }}>{e.phone || '—'}</div>
                        </td>
                        <td>
                          {e.commission_type === 'none'
                            ? 'No Commission'
                            : `₹${tRew} per ₹${tAmt}`}
                        </td>
                        <td>
                          {cur ? (
                            <>
                              <strong>₹{cur.net_sales.toFixed(2)}</strong>{' '}
                              <span className="text-muted" style={{ fontSize: 11.5 }}>
                                ({cur.targets_reached} targets)
                              </span>
                            </>
                          ) : '—'}
                        </td>
                        <td><strong>₹{cur ? cur.net_payable.toFixed(2) : '0.00'}</strong></td>
                        <td style={{ fontSize: 12.5, color: 'var(--primary-dark)' }}>
                          {cur ? cur.progress_text : '—'}
                        </td>
                        <td>
                          <span className={`badge ${e.is_active ? 'badge-success' : 'badge-danger'}`}>
                            {e.is_active ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        <td>
                          {!viewDeletedEmp ? (
                            <button
                              className="btn btn-danger btn-sm"
                              onClick={() =>
                                setDeleteTarget({ mode: 'delete', entityType: 'employee', ids: [e.id], label: e.name })
                              }
                            >
                              <Trash2 size={13} />
                            </button>
                          ) : (
                            <div className="flex gap-2">
                              <button className="btn btn-primary btn-sm" onClick={() => handleRestore('employee', [e.id])}>
                                <RotateCcw size={13} /> Restore
                              </button>
                              <button
                                className="btn btn-danger btn-sm"
                                onClick={() =>
                                  setDeleteTarget({ mode: 'purge', entityType: 'employee', ids: [e.id], label: e.name })
                                }
                              >
                                <Trash2 size={13} /> Purge
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {tab === 'report' && (
        <div className="card">
          <div className="flex-between mb-3" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div>
              <h3 style={{ margin: 0 }}>Target-Based Commission Report</h3>
              <div className="text-muted" style={{ fontSize: 12 }}>
                Rule from Settings: ₹{commissionConfig.targetReward} per full ₹{commissionConfig.targetAmount} net sales ({commissionConfig.periodType})
              </div>
            </div>
            <div className="flex gap-2" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
              <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              <select className="select" value={periodTypeOverride} onChange={(e) => setPeriodTypeOverride(e.target.value)}>
                <option value="">Setting Period ({commissionConfig.periodType})</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
              <button className="btn btn-primary" onClick={loadReport}>Filter</button>
            </div>
          </div>

          <div className="flex gap-2 mb-3" style={{ alignItems: 'center' }}>
            <label style={{ fontSize: 12.5, fontWeight: 600 }}>Payment Date when Marking Paid:</label>
            <input className="input" type="date" style={{ width: 160 }} value={payDate} onChange={(e) => setPayDate(e.target.value)} />
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Period</th>
                  <th>Net Sales</th>
                  <th>Targets</th>
                  <th>Earned</th>
                  <th>Adjustments</th>
                  <th>Net Payable</th>
                  <th>Progress</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {report.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="text-muted">No period commission records yet.</td>
                  </tr>
                ) : (
                  report.map((r) => (
                    <tr key={`${r.employee_id}-${r.period_key}`}>
                      <td><strong>{r.name}</strong></td>
                      <td><code>{r.period_key}</code> ({r.period_type})</td>
                      <td>
                        <strong>₹{r.net_sales.toFixed(2)}</strong>
                        <div className="text-muted" style={{ fontSize: 11 }}>
                          Gross ₹{r.gross_sales.toFixed(0)} − Ret ₹{r.returns_total.toFixed(0)}
                        </div>
                      </td>
                      <td>{r.targets_reached}</td>
                      <td>₹{r.commission_earned.toFixed(2)}</td>
                      <td style={{ color: r.adjustments < 0 ? 'var(--danger)' : undefined }}>
                        {r.adjustments !== 0 ? `₹${r.adjustments.toFixed(2)}` : '—'}
                      </td>
                      <td><strong>₹{r.net_payable.toFixed(2)}</strong></td>
                      <td style={{ fontSize: 12 }}>{r.progress_text}</td>
                      <td>
                        {r.status === 'paid' ? (
                          <span className="badge badge-success">Paid ({r.paid_at})</span>
                        ) : (
                          <span className="badge badge-warning">Unpaid</span>
                        )}
                      </td>
                      <td>
                        {r.status !== 'paid' && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => handleMarkPaid(r)}
                          >
                            <CheckCircle2 size={13} /> Mark Paid
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'attendance' && (
        <div className="card">
          <div className="flex-between mb-3" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div className="tabs">
              <button className={`tab-btn ${!viewDeletedAtt ? 'active' : ''}`} onClick={() => setViewDeletedAtt(false)}>
                Daily Attendance
              </button>
              <button className={`tab-btn ${viewDeletedAtt ? 'active' : ''}`} onClick={() => setViewDeletedAtt(true)}>
                Deleted Attendance
              </button>
            </div>
            <div className="flex gap-2">
              {selectedAttIds.length > 0 && !viewDeletedAtt && (
                <button
                  className="btn btn-danger btn-sm"
                  onClick={() =>
                    setDeleteTarget({ mode: 'delete', entityType: 'attendance', ids: selectedAttIds, label: `${selectedAttIds.length} entries` })
                  }
                >
                  <Trash2 size={13} /> Delete Selected
                </button>
              )}
              {selectedAttIds.length > 0 && viewDeletedAtt && (
                <>
                  <button className="btn btn-primary btn-sm" onClick={() => handleRestore('attendance', selectedAttIds)}>
                    <RotateCcw size={13} /> Restore Selected
                  </button>
                  <button
                    className="btn btn-danger btn-sm"
                    onClick={() =>
                      setDeleteTarget({ mode: 'purge', entityType: 'attendance', ids: selectedAttIds, label: `${selectedAttIds.length} entries` })
                    }
                  >
                    <Trash2 size={13} /> Purge
                  </button>
                </>
              )}
              {!viewDeletedAtt && (
                <>
                  <input className="input" type="date" value={attDate} onChange={(e) => setAttDate(e.target.value)} />
                  <button className="btn btn-primary" onClick={handleSaveAttendance}>Save Attendance</button>
                </>
              )}
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 32 }}>
                    <input
                      type="checkbox"
                      checked={
                        attendance.filter((a) => a.attendance_id).length > 0 &&
                        selectedAttIds.length === attendance.filter((a) => a.attendance_id).length
                      }
                      onChange={(e) =>
                        setSelectedAttIds(e.target.checked ? attendance.map((a) => a.attendance_id).filter(Boolean) : [])
                      }
                    />
                  </th>
                  <th>Employee</th>
                  {viewDeletedAtt && <th>Date</th>}
                  <th>Status</th>
                  <th>Note</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {attendance.map((a, idx) => (
                  <tr key={a.attendance_id || a.employee_id}>
                    <td>
                      {a.attendance_id && (
                        <input
                          type="checkbox"
                          checked={selectedAttIds.includes(a.attendance_id)}
                          onChange={() =>
                            setSelectedAttIds((p) =>
                              p.includes(a.attendance_id) ? p.filter((x) => x !== a.attendance_id) : [...p, a.attendance_id]
                            )
                          }
                        />
                      )}
                    </td>
                    <td><strong>{a.name}</strong></td>
                    {viewDeletedAtt && <td>{a.attendance_date}</td>}
                    <td>
                      <select
                        className="select"
                        value={a.status}
                        disabled={viewDeletedAtt}
                        onChange={(e) =>
                          setAttendance((p) =>
                            p.map((x, i) => (i === idx ? { ...x, status: e.target.value } : x))
                          )
                        }
                      >
                        <option value="present">Present</option>
                        <option value="half_day">Half Day</option>
                        <option value="absent">Absent</option>
                        <option value="leave">Leave</option>
                      </select>
                    </td>
                    <td>
                      <input
                        className="input"
                        value={a.note}
                        disabled={viewDeletedAtt}
                        onChange={(e) =>
                          setAttendance((p) =>
                            p.map((x, i) => (i === idx ? { ...x, note: e.target.value } : x))
                          )
                        }
                      />
                    </td>
                    <td>
                      {a.attendance_id && !viewDeletedAtt && (
                        <button
                          className="btn btn-danger btn-sm"
                          onClick={() =>
                            setDeleteTarget({ mode: 'delete', entityType: 'attendance', ids: [a.attendance_id], label: `${a.name} attendance` })
                          }
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                      {a.attendance_id && viewDeletedAtt && (
                        <div className="flex gap-2">
                          <button className="btn btn-primary btn-sm" onClick={() => handleRestore('attendance', [a.attendance_id])}>
                            <RotateCcw size={13} /> Restore
                          </button>
                          <button
                            className="btn btn-danger btn-sm"
                            onClick={() =>
                              setDeleteTarget({ mode: 'purge', entityType: 'attendance', ids: [a.attendance_id], label: `${a.name} attendance` })
                            }
                          >
                            <Trash2 size={13} /> Purge
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <AdminDeleteModal
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDone={() => {
          setDeleteTarget(null);
          loadAll();
          if (tab === 'attendance') loadAttendance();
        }}
      />
    </div>
  );
}
