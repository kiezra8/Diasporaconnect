import React, { useEffect, useState } from 'react';
import { api } from '../../services/api';
import { SaccoFarmStore, SaccoMember, requireReason } from '../../services/saccoFarmStore';
import GiveLogin from './MemberLogin';

export const waitingForLogin = (members: SaccoMember[]) => members.filter(m => !(m as any).loginAllowed && m.status !== 'SUSPENDED');

/** Members who cannot sign in until the Admin authorizes them. */
export default function LoginApprovals({ onNotify }: { onNotify: (m: string) => void }) {
  const [members, setMembers] = useState<SaccoMember[]>(() => SaccoFarmStore.getMembers());
  const [busy, setBusy] = useState('');
  const [q, setQ] = useState('');

  useEffect(() => {
    const r = () => setMembers(SaccoFarmStore.getMembers());
    window.addEventListener('dc_storage_update', r);
    return () => window.removeEventListener('dc_storage_update', r);
  }, []);

  const authorize = async (m: SaccoMember) => {
    const reason = requireReason(`Authorize the login of ${m.name} (${m.memberId})`);
    setBusy(m.memberId);
    try { onNotify(await api.authorizeMemberLogin(m.memberId, reason)); } catch (e: any) { onNotify(e?.message || 'Could not authorize.'); }
    setBusy('');
  };

  const term = q.trim().toLowerCase();
  const list = waitingForLogin(members).filter(m => !term || `${m.name} ${m.memberId} ${m.email}`.toLowerCase().includes(term));
  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-sm font-extrabold text-slate-900 dark:text-white">Member logins waiting for you</h4>
        <span className="text-xs font-mono font-bold px-2.5 py-1 rounded-full bg-blue-500/20 text-blue-700 dark:text-blue-300">{waitingForLogin(members).length}</span>
      </div>
      {waitingForLogin(members).length > 5 && <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search" className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white" />}
      {list.length === 0 && <p className="text-xs text-slate-500">No member is waiting.</p>}
      <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-96 overflow-y-auto">
        {list.slice(0, 100).map((m, i) => (
          <div key={m.memberId} className="py-3 flex flex-col sm:flex-row sm:items-center gap-3">
            <span className="text-[11px] font-mono text-slate-400 w-6">{i + 1}</span>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold text-slate-900 dark:text-white">{m.name} <span className="font-mono text-xs text-emerald-600">{m.memberId}</span></p>
              <p className="text-xs text-slate-500 truncate">{m.email || 'No email'}</p>
            </div>
            <GiveLogin member={m} />
            {m.email && <button type="button" disabled={busy === m.memberId} onClick={() => authorize(m)} className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-bold text-xs">{busy === m.memberId ? 'Please wait…' : 'Authorize'}</button>}
          </div>
        ))}
      </div>
    </div>
  );
}
