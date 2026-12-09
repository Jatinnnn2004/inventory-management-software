import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import {
  MessageCircle,
  RefreshCw,
  LogOut,
  Send,
  Save,
  QrCode,
  Wifi,
  WifiOff,
} from 'lucide-react';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';

export default function WhatsApp() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  const [connection, setConnection] = useState({ status: 'disconnected', qrDataUrl: null });
  const [autoSend, setAutoSend] = useState(true);
  const [template, setTemplate] = useState('');
  const [returnTemplate, setReturnTemplate] = useState('');
  const [logs, setLogs] = useState([]);

  const [testPhone, setTestPhone] = useState('');
  const [testMsg, setTestMsg] = useState('');
  const [sendingTest, setSendingTest] = useState(false);

  const loadStatus = async () => {
    try {
      const { data } = await api.get('/whatsapp/status');
      setConnection(data.connection || { status: 'disconnected' });
      setAutoSend(Boolean(data.config?.whatsapp_auto_send));
      setTemplate(data.config?.whatsapp_template || '');
      setReturnTemplate(data.config?.whatsapp_return_template || '');
      setLogs(data.logs || []);
    } catch {
      // ignore polling hiccup
    }
  };

  useEffect(() => {
    loadStatus();
    const timer = setInterval(loadStatus, 4000);
    return () => clearInterval(timer);
  }, []);

  const handleConnect = async () => {
    try {
      const { data } = await api.post('/whatsapp/connect');
      setConnection(data.connection);
      toast.success('Initializing WhatsApp client... QR will appear shortly.');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not start WhatsApp client');
    }
  };

  const handleReconnect = async () => {
    try {
      const { data } = await api.post('/whatsapp/reconnect');
      setConnection(data.connection);
      toast.success('Reconnecting WhatsApp...');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Reconnect failed');
    }
  };

  const handleLogout = async () => {
    try {
      const { data } = await api.post('/whatsapp/logout');
      setConnection(data.connection);
      toast.success('WhatsApp logged out');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Logout failed');
    }
  };

  const handleSendTest = async (e) => {
    e.preventDefault();
    if (!testPhone.trim()) return toast.error('Enter phone number');
    setSendingTest(true);
    try {
      await api.post('/whatsapp/test', { phone: testPhone.trim(), message: testMsg.trim() });
      toast.success('Test message sent!');
      setTestMsg('');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Test send failed');
    } finally {
      setSendingTest(false);
    }
  };

  const handleSaveConfig = async (e) => {
    e.preventDefault();
    try {
      await api.put('/whatsapp/config', {
        whatsapp_auto_send: autoSend,
        whatsapp_template: template,
        whatsapp_return_template: returnTemplate,
      });
      toast.success('WhatsApp template & settings saved');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save config');
    }
  };

  const statusBadge = () => {
    if (connection.status === 'connected') {
      return (
        <span className="badge badge-success">
          <Wifi size={13} /> Connected
        </span>
      );
    }
    if (connection.status === 'qr_ready') {
      return (
        <span className="badge badge-warning">
          <QrCode size={13} /> QR Ready — Scan Now
        </span>
      );
    }
    if (connection.status === 'connecting') {
      return <span className="badge badge-info">Connecting...</span>;
    }
    return (
      <span className="badge badge-danger">
        <WifiOff size={13} /> Disconnected
      </span>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
        <div className="card">
          <div className="card-header">
            <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <MessageCircle size={18} /> WhatsApp Connection
            </h3>
            {statusBadge()}
          </div>

          {connection.lastError && (
            <div className="banner-warn mb-3" style={{ fontSize: 12.5 }}>
              {connection.lastError}
            </div>
          )}

          {connection.status === 'qr_ready' && connection.qrDataUrl && (
            <div style={{ textAlign: 'center', marginBottom: 14 }}>
              <img
                src={connection.qrDataUrl}
                alt="WhatsApp QR Code"
                style={{ width: 220, height: 220, border: '1px solid var(--border)', borderRadius: 8, padding: 6, background: '#fff' }}
              />
              <p className="text-muted" style={{ fontSize: 12.5 }}>
                Open WhatsApp on your phone → Linked Devices → Link a Device → Scan this QR.
              </p>
            </div>
          )}

          {connection.status === 'connected' && (
            <div className="card-soft mb-3">
              <strong>Paired Device:</strong>{' '}
              {connection.connectedInfo?.pushname || 'WhatsApp Web'}{' '}
              {connection.connectedInfo?.wid ? `(${connection.connectedInfo.wid})` : ''}
            </div>
          )}

          <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
            {connection.status === 'disconnected' && (
              <button className="btn btn-primary" onClick={handleConnect}>
                Connect &amp; Generate QR
              </button>
            )}
            <button className="btn btn-secondary" onClick={handleReconnect}>
              <RefreshCw size={14} /> Reconnect
            </button>
            <button className="btn btn-danger" onClick={handleLogout}>
              <LogOut size={14} /> Logout
            </button>
          </div>
        </div>

        <div className="card">
          <h3>Send Test Message</h3>
          <form onSubmit={handleSendTest} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="form-group">
              <label>Mobile Number</label>
              <input
                className="input"
                value={testPhone}
                onChange={(e) => setTestPhone(e.target.value)}
                placeholder="10-digit mobile e.g. 9876543210"
                required
              />
            </div>
            <div className="form-group">
              <label>Message (optional)</label>
              <input
                className="input"
                value={testMsg}
                onChange={(e) => setTestMsg(e.target.value)}
                placeholder="Test message from Krishna Collection POS"
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={sendingTest}>
              <Send size={14} /> {sendingTest ? 'Sending...' : 'Send Test Message'}
            </button>
          </form>
        </div>
      </div>

      {isAdmin && (
        <form className="card" onSubmit={handleSaveConfig}>
          <div className="card-header">
            <h3>Auto-Send &amp; Message Templates</h3>
            <label className="flex gap-2" style={{ alignItems: 'center', fontWeight: 600 }}>
              <input
                type="checkbox"
                checked={autoSend}
                onChange={(e) => setAutoSend(e.target.checked)}
              />
              Auto-send bill PDF after every sale
            </label>
          </div>
          <div className="form-grid">
            <div className="form-group">
              <label>Invoice Message Template (supports {'{customer}'}, {'{invoice_no}'}, {'{total}'}, {'{shop}'})</label>
              <textarea
                className="textarea"
                rows={3}
                value={template}
                onChange={(e) => setTemplate(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label>Return Slip Template</label>
              <textarea
                className="textarea"
                rows={3}
                value={returnTemplate}
                onChange={(e) => setReturnTemplate(e.target.value)}
              />
            </div>
          </div>
          <div className="mt-3 text-right">
            <button type="submit" className="btn btn-primary">
              <Save size={14} /> Save WhatsApp Settings
            </button>
          </div>
        </form>
      )}

      <div className="card">
        <h3>Recent WhatsApp Delivery Log</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Invoice</th>
                <th>Phone</th>
                <th>Status</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="text-muted">No WhatsApp messages logged yet.</td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id}>
                    <td>{l.sent_at || l.created_at}</td>
                    <td>{l.invoice_no || (l.return_id ? `Return #${l.return_id}` : '—')}</td>
                    <td>{l.phone}</td>
                    <td>
                      <span className={`badge ${l.status === 'sent' ? 'badge-success' : l.status === 'failed' ? 'badge-danger' : 'badge-info'}`}>
                        {l.status}
                      </span>
                    </td>
                    <td className="text-muted">{l.error_message || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
