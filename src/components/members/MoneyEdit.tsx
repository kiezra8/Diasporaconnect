import React, { useState } from 'react';
import { database } from '../../services/database';
import { MONTH_KEYS, SaccoFarmStore, SaccoMember, requireReason } from '../../services/saccoFarmStore';

/** Admin and Secretary: the member's monthly savings and shares. Only what was changed is saved. */
export default function MoneyEdit({ member, onNotify }: { member: SaccoMember; onNotify: (m: string) => void }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const now: any = SaccoFarmStore.getMembers().find(m => m.memberId === member.memberId) || member;
  const fields: [string, string][] = [['broughtForward', 'Brought forward'], ...MONTH_KEYS.map(k => [k, k.charAt(0).toUpperCase() + k.slice(1)] as [string, string]), ['shares', 'Shares'], ['adminFee', 'Admin fee']];

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const patch: Record<string, number> = {};
    for (const [k, label] of fields) {
      if (!(k in form)) continue;
      const v = Number(form[k]);
      if (form[k].trim() === '' || !Number.isFinite(v) || v < 0) return setError(`${label}: enter a number.`);
      if (k === 'shares' && !Number.isInteger(v)) return setError('Shares must be a whole number.');
      if (v !== Number(now[k] || 0)) patch[k] = v;
    }
    if (!Object.keys(patch).length) return setError('Nothing was changed.');
    const changes = Object.entries(patch).map(([k, v]) => `${k} ${Number(now[k] || 0).toLocaleString()} → ${v.toLocaleString()}`).join(', ');
    const reason = requireReason(`${member.name} (${member.memberId}): ${changes}`);
    setBusy(true); setError('');
    const res = await database.setMemberMoney(member.memberId, patch, reason);
    setBusy(false);
    if (!res.success) return setError(res.msg);
    setForm({}); setOpen(false);
    onNotify(res.msg);
  };

  if (!open) return <button type="button" onClick={() => { setForm({}); setError(''); setOpen(true); }} className="px-4 py-2 rounded-xl border border-blue-500/40 text-blue-600 dark:text-blue-400 font-bold text-xs hover:bg-blue-500/10">Change money and shares</button>;
  const gap = SaccoFarmStore.memberHistoryTotal(member.memberId) - Number(now.total || 0);
  return (
    <form onSubmit={save} className="rounded-2xl border border-slate-200 dark:border-slate-800 p-3 space-y-3 text-xs text-left">
      <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 max-h-64 overflow-y-auto">
        {fields.map(([k, label]) => (
          <label key={k} className="block">
            <span className="block text-[11px] font-bold text-slate-500 mb-1">{label}</span>
            <input type="number" min="0" step={k === 'shares' ? 1 : 'any'} aria-label={label} value={k in form ? form[k] : String(now[k] || 0)} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))}
              className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1.5 font-mono text-slate-900 dark:text-white focus:outline-none focus:border-blue-500" />
          </label>
        ))}
      </div>
      {gap !== 0 && <p className="font-semibold text-amber-600">The ledger shows UGX {Math.abs(gap).toLocaleString()} {gap > 0 ? 'more' : 'less'} than these savings.</p>}
      {error && <p className="font-semibold text-rose-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => setOpen(false)} className="px-3 py-1.5 font-bold text-slate-500">Cancel</button>
        <button type="submit" disabled={busy} className="px-4 py-1.5 rounded-lg bg-blue-600 text-white font-bold disabled:opacity-60">{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
  );
}
