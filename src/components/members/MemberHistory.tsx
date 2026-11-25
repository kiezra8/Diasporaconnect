import React, { useEffect, useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { database } from '../../services/database';
import { getSession } from '../../services/api';
import { MONTH_KEYS, PettyCashTransaction, SaccoFarmStore } from '../../services/saccoFarmStore';

/** A member's transactions (the Admin can edit and delete them when onNotify is given). The member and every staff portal show this same list. */
export default function MemberHistory({ memberId, title = 'Transaction History', onNotify }: { memberId: string; title?: string; onNotify?: (m: string) => void }) {
  const [, refresh] = useState(0);
  const [shown, setShown] = useState(50);
  const [open, setOpen] = useState<{ id: string; mode: 'edit' | 'delete' } | null>(null);
  const canEdit = !!onNotify && getSession()?.role === 'ADMIN';
  useEffect(() => {
    const r = () => refresh(n => n + 1);
    window.addEventListener('dc_storage_update', r);
    return () => window.removeEventListener('dc_storage_update', r);
  }, []);
  const member: any = SaccoFarmStore.getMembers().find(m => m.memberId === memberId);
  const paidIn = SaccoFarmStore.memberHistoryTotal(memberId);
  const waiting = memberId ? SaccoFarmStore.getPaymentRequests().filter(r => r.memberId === memberId && (r.status === 'PENDING_VERIFICATION' || r.status === 'VERIFIED_AWAITING_ADMIN')) : [];
  const list = memberId ? SaccoFarmStore.getMemberHistory(memberId) : [];
  return (
    <div className="space-y-2">
      <h4 className="font-extrabold text-slate-900 dark:text-white text-sm">{title}</h4>
      {member && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          {[['Paid in', `UGX ${paidIn.toLocaleString()}`], ['Admin fee', `- UGX ${Math.min(Math.max(paidIn, 0), member.adminFee || 50000).toLocaleString()}`], ['Savings', `UGX ${member.savings.toLocaleString()}`], ['Shares', String(member.shares)]].map(([k, v]) => (
            <div key={k} className="p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <p className="text-[10px] font-bold text-slate-500">{k}</p><p className="font-mono font-black text-slate-900 dark:text-white">{v}</p>
            </div>
          ))}
        </div>
      )}
      {waiting.map(r => (
        <div key={r.id} className="p-3 rounded-xl border border-dashed border-amber-400 flex items-center justify-between gap-3 text-xs text-left">
          <div className="min-w-0 flex-1">
            <p className="font-bold text-slate-900 dark:text-white">{r.purposeLabel}</p>
            <p className="text-[11px] text-amber-600">{r.status === 'PENDING_VERIFICATION' ? 'Waiting for the Accountant' : 'Waiting for the Admin'}</p>
            <p className="text-[11px] text-slate-500 font-mono">{r.submittedAt} &middot; {r.reference || r.id}</p>
          </div>
          <span className="font-mono font-bold text-slate-500 whitespace-nowrap">UGX {Number(r.amount || 0).toLocaleString()}</span>
        </div>
      ))}
      {list.length === 0 && <p className="text-xs text-slate-500">No transactions yet.</p>}
      {list.slice(0, shown).map((t, i) => (
        <div key={t.id}>
          <HistoryRow t={t} n={i + 1} onEdit={canEdit ? () => setOpen({ id: t.id, mode: 'edit' }) : undefined} onDelete={canEdit ? () => setOpen({ id: t.id, mode: 'delete' }) : undefined} />
          {open?.id === t.id && <EntryForm key={open.mode} t={t} mode={open.mode} onClose={() => setOpen(null)} onDone={m => { setOpen(null); onNotify?.(m); }} />}
        </div>
      ))}
      {list.length > shown && <button type="button" onClick={() => setShown(s => s + 50)} className="text-xs font-bold text-emerald-700 dark:text-emerald-400">Show more</button>}
    </div>
  );
}

function EntryForm({ t, mode, onClose, onDone }: { t: PettyCashTransaction; mode: 'edit' | 'delete'; onClose: () => void; onDone: (m: string) => void }) {
  const category = t.category || '';
  const isSavings = t.type === 'Income' && category.startsWith('Member Savings: ');
  const isShares = /^Share/.test(category);
  const start: Record<string, string> = {
    date: t.date || '', description: t.description || '', reference: t.reference || '', amount: String(t.amount ?? 0),
    ...(isSavings ? { month: (t.month || /Monthly savings for ([A-Za-z]{3})/.exec(t.description || '')?.[1] || MONTH_KEYS[Number((t.date || '').slice(5, 7)) - 1] || 'jan').toLowerCase() } : {}),
    ...(isShares ? { shareCount: String(t.shareCount ?? (/(?:Purchased|to) (\d+) share/.exec(t.description || '')?.[1] || 0)) } : {}),
  };
  const [form, setForm] = useState(start);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const cls = 'w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1.5 text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500';
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (reason.trim().length < 3) return setError('Give a reason.');
    const patch: Record<string, unknown> = {};
    if (mode === 'edit') {
      for (const k of Object.keys(form)) {
        if (form[k] === start[k]) continue;
        if (k === 'amount' || k === 'shareCount') {
          const n = Number(form[k]);
          if (form[k].trim() === '' || !Number.isFinite(n) || (k === 'amount' && n < 0)) return setError('Enter a number.');
          patch[k] = n;
        } else patch[k] = form[k].trim();
      }
      if (!Object.keys(patch).length) return setError('Nothing was changed.');
    }
    setBusy(true); setError('');
    const res = await database.adminChange('transactions', t.id, mode, patch, reason.trim());
    setBusy(false);
    if (res.success) onDone(res.msg); else setError(res.msg);
  };
  const names: Record<string, string> = { date: 'Date', description: 'Description', reference: 'Reference', amount: 'Amount', month: 'Month', shareCount: 'Shares' };
  return (
    <form onSubmit={save} className="p-3 mt-1 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2 text-xs text-left">
      {mode === 'edit' && <div className="grid grid-cols-2 gap-2">
        {Object.keys(start).map(k => (
          <label key={k} className={k === 'description' ? 'col-span-2' : ''}>
            <span className="block text-[11px] font-bold text-slate-500 mb-1">{names[k]}</span>
            {k === 'month'
              ? <select value={form[k]} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))} className={cls}>{MONTH_KEYS.map(m => <option key={m} value={m}>{m.charAt(0).toUpperCase() + m.slice(1)}</option>)}</select>
              : <input type={k === 'date' ? 'date' : k === 'amount' || k === 'shareCount' ? 'number' : 'text'} step="any" value={form[k]} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))} className={cls} />}
          </label>
        ))}
      </div>}
      <p className="text-amber-600">{/loan/i.test(category) ? (mode === 'delete' && /^Loan (Repayment|Interest)/.test(category) ? 'This repayment will be owed again.' : 'The loan balance does not change here.') : mode === 'delete' ? 'It leaves the ledger, the totals, and the savings or shares.' : 'Savings and shares follow this change.'}</p>
      <input value={reason} onChange={e => setReason(e.target.value)} maxLength={300} placeholder="Reason *" aria-label="Reason" className={cls} />
      {error && <p className="font-semibold text-rose-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="px-3 py-1.5 font-bold text-slate-500">Cancel</button>
        <button type="submit" disabled={busy} className={`px-4 py-1.5 rounded-lg text-white font-bold disabled:opacity-60 ${mode === 'edit' ? 'bg-emerald-600' : 'bg-rose-600'}`}>{busy ? 'Please wait…' : mode === 'edit' ? 'Save' : 'Delete'}</button>
      </div>
    </form>
  );
}

export function HistoryRow({ t, n, onEdit, onDelete }: { t: PettyCashTransaction; n: number; onEdit?: () => void; onDelete?: () => void }) {
  const sign = SaccoFarmStore.memberSign(t);
  return (
    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs text-left">
      <span className="font-mono text-[11px] text-slate-400">{n}</span>
      <div className="min-w-0 flex-1">
        <p className="font-bold text-slate-900 dark:text-white break-words">{(t.category || t.description || '').replace(/: .*$/, '')}</p>
        {t.description && <p className="text-[11px] text-slate-600 dark:text-slate-400 break-words">{t.description}</p>}
        <p className="text-[11px] text-slate-500 font-mono">{t.date} &middot; {t.reference || t.id}</p>
      </div>
      <span className={`font-mono font-black whitespace-nowrap ${sign > 0 ? 'text-emerald-700 dark:text-emerald-400' : sign < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-700 dark:text-slate-300'}`}>
        {sign > 0 ? '+ ' : sign < 0 ? '- ' : ''}UGX {Number(t.amount || 0).toLocaleString()}
      </span>
      {onEdit && <button type="button" onClick={onEdit} aria-label="Edit" className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-600"><Pencil className="w-3.5 h-3.5" /></button>}
      {onDelete && <button type="button" onClick={onDelete} aria-label="Delete" className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600"><Trash2 className="w-3.5 h-3.5" /></button>}
    </div>
  );
}
