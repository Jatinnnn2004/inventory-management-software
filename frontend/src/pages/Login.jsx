import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { Lock, Store, KeyRound, MessageCircle, ShieldCheck, X, Download } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import api from '../api/client';

export default function Login() {
  const { login, config } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [showForgot, setShowForgot] = useState(false);
  const [forgotTab, setForgotTab] = useState('otp'); // 'staff' | 'otp' | 'code'
  const [fUser, setFUser] = useState('admin');
  const [otpRequested, setOtpRequested] = useState(false);
  const [otp, setOtp] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [newCodeResult, setNewCodeResult] = useState('');
  const [forgotBusy, setForgotBusy] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      toast.error('Please enter username and password');
      return;
    }
    setSubmitting(true);
    try {
      const loggedUser = await login(username.trim(), password);
      toast.success(`Welcome, ${loggedUser.full_name}`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Login failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestOtp = async (e) => {
    e.preventDefault();
    setForgotBusy(true);
    try {
      const { data } = await api.post('/auth/forgot/request-otp', { username: fUser });
      toast.success(data.message);
      setOtpRequested(true);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not send OTP');
    } finally {
      setForgotBusy(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    if (newPassword.length < 8) return toast.error('Password must be at least 8 characters');
    if (newPassword !== confirmPassword) return toast.error('Passwords do not match');
    setForgotBusy(true);
    try {
      const { data } = await api.post('/auth/forgot/verify-otp', {
        username: fUser,
        otp,
        newPassword,
      });
      toast.success(data.message);
      setShowForgot(false);
      setOtp('');
      setNewPassword('');
      setConfirmPassword('');
      setOtpRequested(false);
    } catch (err) {
      toast.error(err.response?.data?.error || 'OTP reset failed');
    } finally {
      setForgotBusy(false);
    }
  };

  const handleUseRecoveryCode = async (e) => {
    e.preventDefault();
    if (newPassword.length < 8) return toast.error('Password must be at least 8 characters');
    if (newPassword !== confirmPassword) return toast.error('Passwords do not match');
    setForgotBusy(true);
    try {
      const { data } = await api.post('/auth/forgot/use-recovery-code', {
        username: fUser,
        recoveryCode,
        newPassword,
      });
      toast.success(data.message);
      setNewCodeResult(data.newRecoveryCode || '');
      setRecoveryCode('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Recovery code failed');
    } finally {
      setForgotBusy(false);
    }
  };

  const downloadCodeTxt = (code) => {
    const blob = new Blob(
      [`Krishna Collection Admin Recovery Code\nUsername: ${fUser}\nCode: ${code}\nKeep this safe — usable once.\n`],
      { type: 'text/plain' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `krishna-recovery-code.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <div style={{ textAlign: 'center', marginBottom: 22 }}>
          <div
            style={{
              width: 54,
              height: 54,
              borderRadius: 14,
              background: 'var(--soft)',
              border: '1px solid var(--border)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--primary)',
              marginBottom: 10,
            }}
          >
            <Store size={28} />
          </div>
          <h1 style={{ fontSize: 24, marginBottom: 4 }}>
            {config?.shop_name || 'KRISHNA COLLECTION'}
          </h1>
          <p className="text-muted" style={{ margin: 0, fontSize: 13 }}>
            Inventory, POS &amp; Billing System
          </p>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="form-group">
            <label>Username</label>
            <input
              className="input"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Enter username"
              autoFocus
            />
          </div>

          <div className="form-group">
            <label>Password</label>
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter password"
            />
          </div>

          <button className="btn btn-primary btn-lg" type="submit" disabled={submitting}>
            <Lock size={16} />
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>

          <div style={{ textAlign: 'center', marginTop: 4 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setNewCodeResult('');
                setShowForgot(true);
              }}
            >
              <KeyRound size={14} /> Forgot password?
            </button>
          </div>
        </form>
      </div>

      {showForgot && (
        <div className="modal-backdrop">
          <div className="modal">
            <div className="modal-header">
              <h3>Password Recovery</h3>
              <button className="btn btn-ghost btn-sm" onClick={() => setShowForgot(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="tabs">
                <button
                  type="button"
                  className={`tab-btn ${forgotTab === 'otp' ? 'active' : ''}`}
                  onClick={() => setForgotTab('otp')}
                >
                  <MessageCircle size={14} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                  Admin WhatsApp OTP
                </button>
                <button
                  type="button"
                  className={`tab-btn ${forgotTab === 'code' ? 'active' : ''}`}
                  onClick={() => setForgotTab('code')}
                >
                  <ShieldCheck size={14} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                  One-Time Recovery Code
                </button>
                <button
                  type="button"
                  className={`tab-btn ${forgotTab === 'staff' ? 'active' : ''}`}
                  onClick={() => setForgotTab('staff')}
                >
                  Staff Account
                </button>
              </div>

              {forgotTab === 'staff' && (
                <div className="banner-info">
                  <strong>Staff Password Reset:</strong> Please ask your Shop Admin to reset your
                  password from <strong>Settings → Users &amp; Passwords</strong>. You will get a
                  one-time temporary password and set a new password on your next login.
                </div>
              )}

              {forgotTab === 'otp' && (
                <>
                  <form onSubmit={handleRequestOtp} className="flex gap-2" style={{ alignItems: 'flex-end' }}>
                    <div className="form-group" style={{ flex: 1 }}>
                      <label>Admin Username</label>
                      <input className="input" value={fUser} onChange={(e) => setFUser(e.target.value)} required />
                    </div>
                    <button type="submit" className="btn btn-secondary" disabled={forgotBusy}>
                      Send WhatsApp OTP
                    </button>
                  </form>

                  {otpRequested && (
                    <form onSubmit={handleVerifyOtp} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div className="form-group">
                        <label>6-Digit OTP</label>
                        <input className="input" value={otp} onChange={(e) => setOtp(e.target.value)} placeholder="123456" required />
                      </div>
                      <div className="form-group">
                        <label>New Password (min 8 characters)</label>
                        <input className="input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required />
                      </div>
                      <div className="form-group">
                        <label>Confirm New Password</label>
                        <input className="input" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required />
                      </div>
                      <button type="submit" className="btn btn-primary" disabled={forgotBusy}>
                        Verify OTP &amp; Reset Password
                      </button>
                    </form>
                  )}
                </>
              )}

              {forgotTab === 'code' && (
                <>
                  {newCodeResult ? (
                    <div className="banner-info">
                      <strong>Password updated! Save your new one-time recovery code:</strong>
                      <div style={{ fontSize: 18, fontWeight: 700, margin: '8px 0' }}>
                        <code>{newCodeResult}</code>
                      </div>
                      <div className="flex gap-2">
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadCodeTxt(newCodeResult)}>
                          <Download size={14} /> Download as .txt
                        </button>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowForgot(false)}>
                          Back to Sign In
                        </button>
                      </div>
                    </div>
                  ) : (
                    <form onSubmit={handleUseRecoveryCode} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div className="form-group">
                        <label>Admin Username</label>
                        <input className="input" value={fUser} onChange={(e) => setFUser(e.target.value)} required />
                      </div>
                      <div className="form-group">
                        <label>One-Time Recovery Code</label>
                        <input className="input" value={recoveryCode} onChange={(e) => setRecoveryCode(e.target.value)} placeholder="KC-XXXX-XXXX-XXXX" required />
                      </div>
                      <div className="form-group">
                        <label>New Password (min 8 characters)</label>
                        <input className="input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required />
                      </div>
                      <div className="form-group">
                        <label>Confirm New Password</label>
                        <input className="input" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required />
                      </div>
                      <button type="submit" className="btn btn-primary" disabled={forgotBusy}>
                        Reset Password with Recovery Code
                      </button>
                    </form>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
