import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { ImagePlus, CheckCircle2, XCircle } from 'lucide-react';

/**
 * CSC Adviser's Home card: approve or reject the organization logo the
 * department Governor uploaded. Shown only while one is waiting.
 */
export const OrgLogoReviewCard: React.FC = () => {
  const { currentUser, orgLogo, reviewOrgLogo } = useApp();
  const [rejecting, setRejecting] = useState(false);
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (currentUser.role !== 'csc_adviser' || orgLogo?.status !== 'Pending' || !orgLogo.pendingUrl) return null;

  const decide = async (decision: 'Approved' | 'Rejected') => {
    setBusy(true);
    setError('');
    const res = await reviewOrgLogo(decision, decision === 'Rejected' ? remarks.trim() : undefined);
    setBusy(false);
    if (!res.success) setError(res.message);
    else { setRejecting(false); setRemarks(''); }
  };

  return (
    <div className="bg-white rounded-2xl border-2 border-[#F2B705] overflow-hidden">
      <div className="bg-[#F2B705] text-[#0B3D2E] px-4 py-2 text-xs font-extrabold flex items-center gap-2">
        <ImagePlus className="w-4 h-4" /> Organization logo for approval
      </div>
      <div className="p-4 flex flex-col sm:flex-row sm:items-center gap-4">
        <div className="flex items-center gap-3">
          <img src={orgLogo.pendingUrl} alt="New organization logo" className="w-20 h-20 rounded-full object-cover border border-slate-200 bg-slate-50" />
          {orgLogo.approvedUrl && (
            <div className="text-[10px] text-slate-400 text-center">
              <img src={orgLogo.approvedUrl} alt="Current logo" className="w-10 h-10 rounded-full object-cover border border-slate-200 mx-auto opacity-70" />
              current
            </div>
          )}
        </div>
        <div className="flex-1 min-w-0 space-y-2">
          <p className="text-sm text-slate-700">
            The <b>{orgLogo.department_code}</b> Governor uploaded a new organization logo. Once approved it shows on the dashboard next to the department seal.
          </p>
          {error && <p className="text-xs text-red-700">{error}</p>}
          {rejecting ? (
            <div className="flex flex-col sm:flex-row gap-2">
              <input value={remarks} onChange={(e) => setRemarks(e.target.value)} autoFocus
                placeholder="Reason (e.g. use a clearer, square image)"
                className="flex-1 px-3 py-1.5 text-xs rounded-lg border border-rose-200 bg-rose-50" />
              <button onClick={() => setRejecting(false)} disabled={busy}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-[#0B3D2E]/20 text-[#0B3D2E] cursor-pointer">Back</button>
              <button onClick={() => decide('Rejected')} disabled={busy}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-red-600 hover:bg-red-700 text-white cursor-pointer disabled:opacity-50">Confirm Reject</button>
            </div>
          ) : (
            <div className="flex gap-2">
              <button onClick={() => decide('Approved')} disabled={busy}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold bg-[#0B3D2E] hover:bg-[#072A20] text-white cursor-pointer disabled:opacity-50">
                <CheckCircle2 className="w-3.5 h-3.5" /> Approve
              </button>
              <button onClick={() => setRejecting(true)} disabled={busy}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 cursor-pointer">
                <XCircle className="w-3.5 h-3.5" /> Reject
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default OrgLogoReviewCard;
