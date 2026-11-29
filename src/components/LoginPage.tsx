import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import {
  LogIn,
  Mail,
  KeyRound,
  Eye,
  EyeOff,
  AlertCircle,
  CheckCircle2,
  ShieldCheck,
  Building2,
  Sparkles,
  ArrowLeft
} from 'lucide-react';

interface LoginPageProps {
  onGoToRegister: () => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ onGoToRegister }) => {
  const { loginUser, requestPasswordReset, verifyPasswordResetOtp, mfaChallengePending, mfaVerifyLogin, cancelMfaChallenge } = useApp();

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [resetMessage, setResetMessage] = useState('');
  const [resetSending, setResetSending] = useState(false);
  // Step 2 of forgot-password: 6-digit code (Section 5) — shown after
  // requestPasswordReset sends it, instead of relying on a clicked link.
  const [resetOtpStep, setResetOtpStep] = useState(false);
  const [resetOtpCode, setResetOtpCode] = useState('');
  const [resetOtpError, setResetOtpError] = useState('');
  const [resetOtpVerifying, setResetOtpVerifying] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaError, setMfaError] = useState('');
  const [mfaVerifying, setMfaVerifying] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!identifier.trim()) {
      setError('Please enter your Email Address or Student/Officer ID.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }

    setIsLoading(true);
    const res = await loginUser(identifier.trim(), password);
    setIsLoading(false);
    if (!res.success) {
      setError(res.message);
    }
  };

  const handleVerifyMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaCode.trim()) return;
    setMfaVerifying(true);
    setMfaError('');
    const res = await mfaVerifyLogin(mfaCode.trim());
    setMfaVerifying(false);
    if (!res.success) {
      setMfaError(res.message);
      setMfaCode('');
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetEmail.trim()) return;
    setResetSending(true);
    const res = await requestPasswordReset(resetEmail.trim());
    setResetSending(false);
    setResetMessage(res.message);
    if (res.success) setResetOtpStep(true);
  };

  const handleVerifyResetOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetOtpCode.trim()) return;
    setResetOtpVerifying(true);
    setResetOtpError('');
    const res = await verifyPasswordResetOtp(resetEmail.trim(), resetOtpCode.trim());
    setResetOtpVerifying(false);
    if (!res.success) {
      setResetOtpError(res.message);
      setResetOtpCode('');
      return;
    }
    // isPasswordRecovery flips true in context on success — AuthGate swaps
    // straight to ResetPasswordPage on the next render, no navigation needed here.
  };

  // NCF seal (larger) centered over the row of college / department seals.
  const sealBlock = (dark: boolean) => (
    <div className="flex flex-col items-center gap-3">
      <img src="/ncf-logo.png" alt="Naga College Foundation" className={`${dark ? 'w-24 h-24' : 'w-16 h-16'} object-contain drop-shadow-md`} />
      <div className="flex flex-nowrap items-center justify-center gap-1">
        {['CAF', 'CAS', 'CHS', 'CCJE', 'CBM', 'CCS', 'COE', 'CTED'].map(code => (
          <img key={code} src={`/dept-logos/${code}.png`} alt={code} title={code}
            className={`${dark ? 'w-8 h-8' : 'w-7 h-7'} shrink-0 object-contain drop-shadow`} />
        ))}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen w-full bg-slate-100 flex items-center justify-center p-3 sm:p-6">
      <div className="w-full max-w-4xl bg-white rounded-3xl shadow-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-5">
        {/* Left Branding Panel */}
        <div className="hidden lg:flex lg:col-span-2 flex-col justify-between bg-[#0B3D2E] text-white p-8 relative overflow-hidden">
          <div className="absolute -right-10 -top-10 w-52 h-52 rounded-full bg-white/10"></div>
          <div className="absolute -left-16 bottom-0 w-64 h-64 rounded-full bg-white/5"></div>
          <div className="relative z-10">
            {sealBlock(true)}
            <h1 className="text-2xl font-black tracking-tight leading-tight text-center mt-6">NCF PREDICT</h1>
            <p className="text-emerald-100/90 text-sm mt-1 text-center whitespace-nowrap">Budget & Student Activity Fund System</p>
          </div>
          <div className="relative z-10 space-y-3 text-xs text-emerald-50/90">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4" />
              <span>AI-assisted budget forecasting</span>
            </div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4" />
              <span>5-Stage transparent approval workflow</span>
            </div>
            <div className="flex items-center gap-2">
              <Building2 className="w-4 h-4" />
              <span>Naga College Foundation • College Student Council</span>
            </div>
          </div>
        </div>

        {/* Login Panel */}
        <div className="lg:col-span-3 p-6 sm:p-10 max-h-[92vh] overflow-y-auto">
          {/* Phones: the green panel is hidden, so show the seals here. */}
          <div className="lg:hidden mb-6">{sealBlock(false)}</div>
          <div className="mb-6">
            <div className="w-11 h-11 rounded-2xl bg-[#0B3D2E]/10 flex items-center justify-center mb-4">
              <LogIn className="w-5 h-5 text-[#0B3D2E]" />
            </div>
            <h2 className="text-2xl font-black text-slate-900">Log in to your account</h2>
            <p className="text-xs text-slate-500 mt-1">You must log in before you can access the system.</p>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2.5 mb-4">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {mfaChallengePending ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-slate-800">
                <ShieldCheck className="w-5 h-5 text-[#0B3D2E]" />
                <p className="text-sm font-bold">Two-Factor Verification</p>
              </div>
              <p className="text-xs text-slate-500">
                Enter the 6-digit code from your authenticator app to finish signing in.
              </p>
              {mfaError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{mfaError}</span>
                </div>
              )}
              <form onSubmit={handleVerifyMfa} className="space-y-3">
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="000000"
                  className="w-full px-3.5 py-3 text-center text-2xl tracking-[0.5em] font-mono border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#0B3D2E] focus:border-[#0B3D2E]"
                  autoFocus
                  required
                />
                <button
                  type="submit"
                  disabled={mfaVerifying || mfaCode.length < 6}
                  className="w-full py-2.5 px-4 bg-[#0B3D2E] hover:bg-[#072A20] text-white font-bold text-sm rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  {mfaVerifying ? 'Verifying...' : 'Verify & Continue'}
                </button>
              </form>
              <button
                type="button"
                onClick={() => cancelMfaChallenge()}
                className="w-full flex items-center justify-center gap-1.5 text-center text-xs font-bold text-slate-500 hover:text-[#072A20] cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Back to login
              </button>
            </div>
          ) : showForgotPassword ? (
            <div className="space-y-4">
              {resetOtpStep ? (
                <>
                  <p className="text-xs text-slate-500">
                    Enter the 6-digit code we sent to <span className="font-bold text-slate-700">{resetEmail}</span> to reset your password.
                  </p>
                  {resetOtpError && (
                    <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2.5">
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <span>{resetOtpError}</span>
                    </div>
                  )}
                  <form onSubmit={handleVerifyResetOtp} className="space-y-3">
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={resetOtpCode}
                      onChange={(e) => setResetOtpCode(e.target.value.replace(/\D/g, ''))}
                      placeholder="000000"
                      className="w-full px-3.5 py-3 text-center text-2xl tracking-[0.5em] font-mono border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#0B3D2E] focus:border-[#0B3D2E]"
                      autoFocus
                      required
                    />
                    <button
                      type="submit" disabled={resetOtpVerifying || resetOtpCode.length < 6}
                      className="w-full py-2.5 px-4 bg-[#0B3D2E] hover:bg-[#072A20] text-white font-bold text-sm rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
                    >
                      {resetOtpVerifying ? 'Verifying...' : 'Verify Code'}
                    </button>
                  </form>
                  <button
                    type="button"
                    onClick={() => { setResetOtpStep(false); setResetOtpCode(''); setResetOtpError(''); setResetMessage(''); }}
                    className="w-full flex items-center justify-center gap-1.5 text-center text-xs font-bold text-slate-500 hover:text-[#072A20] cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" /> Use a different email
                  </button>
                </>
              ) : (
                <>
                  <p className="text-xs text-slate-500">Enter your account email and we'll send a 6-digit code to reset your password.</p>
                  {resetMessage && (
                    <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-start gap-2.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      <span>{resetMessage}</span>
                    </div>
                  )}
                  <form onSubmit={handleForgotPassword} className="space-y-3">
                    <div className="relative">
                      <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="email" value={resetEmail} onChange={(e) => setResetEmail(e.target.value)}
                        placeholder="your.email@ncf.edu.ph"
                        className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#0B3D2E]"
                        required
                      />
                    </div>
                    <button
                      type="submit" disabled={resetSending}
                      className="w-full py-2.5 px-4 bg-[#0B3D2E] hover:bg-[#072A20] text-white font-bold text-sm rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
                    >
                      {resetSending ? 'Sending...' : 'Send Code'}
                    </button>
                  </form>
                  <button
                    type="button"
                    onClick={() => { setShowForgotPassword(false); setResetMessage(''); }}
                    className="w-full text-center text-xs font-bold text-slate-500 hover:text-[#072A20] cursor-pointer"
                  >
                    &larr; Back to login
                  </button>
                </>
              )}
            </div>
          ) : (
          <>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                Email or Student / Officer ID
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="e.g. mbautista@gbox.ncf.edu.ph"
                  className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#0B3D2E] focus:border-[#0B3D2E] transition outline-hidden"
                  autoFocus
                  required
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Password
                </label>
                <button
                  type="button"
                  onClick={() => { setShowForgotPassword(true); setResetEmail(identifier.includes('@') ? identifier : ''); }}
                  className="text-[11px] font-bold text-[#0B3D2E] hover:text-[#072A20] cursor-pointer"
                >
                  Forgot password?
                </button>
              </div>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full pl-9 pr-10 py-2.5 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#0B3D2E] focus:border-[#0B3D2E] transition outline-hidden"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-0 top-0 bottom-0 pr-3 flex items-center text-slate-400 hover:text-[#0B3D2E]"
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full py-2.5 px-4 bg-[#0B3D2E] hover:bg-[#072A20] text-white font-bold text-sm rounded-xl shadow-xs transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <LogIn className="w-4 h-4" />
              <span>{isLoading ? 'Signing in...' : 'Log In'}</span>
            </button>
          </form>

          <div className="mt-5 text-center text-xs text-slate-500">
            Don't have an account?{' '}
            <button
              onClick={onGoToRegister}
              className="font-bold text-[#0B3D2E] hover:text-[#072A20] cursor-pointer underline underline-offset-2"
            >
              Register here
            </button>
          </div>
          </>
          )}

        </div>
      </div>
    </div>
  );
};

export default LoginPage;
