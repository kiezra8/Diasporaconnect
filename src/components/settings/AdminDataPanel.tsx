import React, { useEffect, useMemo, useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { database } from '../../services/database';
import ReasonHistory from '../ReasonHistory';
import OtherSelect from '../OtherSelect';
import DataFiles from './DataFiles';
import BinPanel from './BinPanel';
import { MEMBER_TYPES } from '../../services/saccoFarmStore';

// Everything the Admin can edit or delete (the audit trail itself never changes)
const SECTIONS: { table: string; label: string }[] = [
  { table: 'members', label: 'Members' },
  { table: 'member_applications', label: 'Applications' },
  { table: 'payment_requests', label: 'Deposits & withdrawals' },
  { table: 'transactions', label: 'Transaction history' },
  { table: 'loans', label: 'Loans' },
  { table: 'share_conversions', label: 'Share conversions' },
  { table: 'investors', label: 'Investors' },
  { table: 'dividends', label: 'Dividends' },
  { table: 'period_closes', label: 'Month closes' },
  { table: 'chat_messages', label: 'Chat' },
  { table: 'sms_messages', label: 'SMS' },
  { table: 'staff', label: 'Staff' },
  { table: 'task_assignments', label: 'Tasks' },
  { table: 'cattle', label: 'Cows' },
  { table: 'milk_logs', label: 'Daily milk' },
  { table: 'cow_milk_records', label: 'Milk per cow' },
  { table: 'health_records', label: 'Health' },
  { table: 'breeding_records', label: 'Breeding' },
  { table: 'feed_inventory', label: 'Feeds' },
  { table: 'bin', label: 'Bin (deleted)' },
];
const LOCKED = new Set(['id', 'verifiedUid', 'accountantUid', 'postedTransactionId', 'viaChat', 'userId']);
const LOCKED_BY: Record<string, string[]> = {
  members: ['memberId', 'loginAllowed', 'total', 'savings', 'sharesValue', 'withdrawable'],
  payment_requests: ['memberId', 'status', 'verifiedBy', 'verifiedAt', 'approvedBy', 'approvedAt', 'tid', 'tidAt', 'payTo', 'payToBy', 'payoutTid', 'payoutAt', 'payoutBy', 'receivedAt'],
  share_conversions: ['memberId', 'status', 'accountantApproved', 'accountantApprovedAt', 'accountantApprovedBy', 'adminApproved', 'adminApprovedAt', 'adminApprovedBy'],
  member_applications: ['memberId', 'status', 'secretaryApproved', 'adminApproved', 'submittedAt'],
  task_assignments: ['taskId'],
  loans: ['loanNumber', 'memberId', 'principal', 'interestRate', 'durationMonths', 'totalPayable', 'monthlyRepayment', 'amountPaid', 'outstandingBalance', 'principalPaid', 'interestPaid', 'repaymentHistory'],
  period_closes: ['month'],
};
const label = (k: string) => k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());
const idOf = (table: string, r: any): string => table === 'task_assignments' ? r.taskId : table === 'period_closes' ? r.month : (r.id ?? r.memberId);
const title = (table: string, r: any) => r.name || r.fullName || r.memberName || r.animalName || r.cowName || r.feedType || r.borrower || r.category || r.text || r.label || idOf(table, r);
const detail = (r: any) => [r.memberId, r.status, r.date || r.at || r.submittedAt || r.joinDate, r.amount != null ? `UGX ${Number(r.amount).toLocaleString()}` : ''].filter(Boolean).join(' · ');
const isImage = (v: any) => typeof v === 'string' && v.startsWith('data:');

const input = 'w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500';

export default function AdminDataPanel({ onNotify }: { onNotify?: (m: string) => void }) {
  const [table, setTable] = useState('members');
  const [q, setQ] = useState('');
  const [shown, setShown] = useState(50);
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<{ mode: 'edit' | 'delete'; row: any } | null>(null);
  const [form, setForm] = useState<Record<string, any>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const r = () => setTick(t => t + 1);
    window.addEventListener('dc_storage_update', r);
    return () => window.removeEventListener('dc_storage_update', r);
  }, []);

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    const list = database.rowsOf(table).filter(r => r && idOf(table, r));
    return term ? list.filter(r => Object.values(r).some(v => (typeof v === 'string' || typeof v === 'number') && !isImage(v) && String(v).toLowerCase().includes(term))) : list;
  }, [table, q, tick]);

  const start = (mode: 'edit' | 'delete', row: any) => { setOpen({ mode, row }); setForm({}); setReason(''); setError(''); };
  const close = () => { if (!busy) setOpen(null); };
  const editable = (row: any) => Object.keys(row).filter(k => !LOCKED.has(k) && !(LOCKED_BY[table] || []).includes(k) && !isImage(row[k]));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!open || busy) return;
    if (reason.trim().length < 3) return setError('Give a reason.');
    const patch: Record<string, any> = {};
    if (open.mode === 'edit') {
      for (const [k, v] of Object.entries(form)) {
        const old = open.row[k];
        if (typeof old === 'number') {
          const n = Number(v);
          if (v === '' || !Number.isFinite(n)) return setError(`${label(k)} must be a number.`);
          if (n !== old) patch[k] = n;
        } else if (typeof old === 'object' && old !== null) {
          try { const parsed = JSON.parse(v); if (JSON.stringify(parsed) !== JSON.stringify(old)) patch[k] = parsed; } catch { return setError(`${label(k)} is not written correctly.`); }
        } else if (v !== (old ?? '')) patch[k] = v;
      }
      if (!Object.keys(patch).length) return setError('Nothing was changed.');
    }
    setBusy(true); setError('');
    const res = await database.adminChange(table, idOf(table, open.row), open.mode, patch, reason.trim());
    setBusy(false);
    if (!res.success) return setError(res.msg);
    setOpen(null);
    onNotify?.(res.msg);
  };

  const field = (k: string, v: any) => {
    const value = k in form ? form[k] : typeof v === 'object' && v !== null ? JSON.stringify(v, null, 1) : v ?? '';
    const set = (x: any) => setForm(f => ({ ...f, [k]: x }));
    if (typeof v === 'boolean') return (
      <select value={String(value)} onChange={e => set(e.target.value === 'true')} className={input}><option value="true">Yes</option><option value="false">No</option></select>
    );
    if (table === 'members' && k === 'category') return <OtherSelect value={value} onChange={set} options={MEMBER_TYPES} placeholder="Type the member type" className={input} />;
    if (table === 'members' && k === 'status') return <select value={value} onChange={e => set(e.target.value)} className={input}>{['ACTIVE', 'PENDING', 'SUSPENDED'].map(o => <option key={o}>{o}</option>)}</select>;
    if (table === 'staff' && k === 'role') return <select value={value} onChange={e => set(e.target.value)} className={input}>{['ADMIN', 'ACCOUNTANT', 'SECRETARY', 'BOARD_MEMBER', 'FARM_WORKER'].map(o => <option key={o}>{o}</option>)}</select>;
    if (typeof v === 'object' && v !== null) return <textarea rows={3} value={value} onChange={e => set(e.target.value)} className={`${input} font-mono`} />;
    return <input type={typeof v === 'number' ? 'number' : 'text'} step="any" value={value} onChange={e => set(e.target.value)} className={input} />;
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-extrabold text-slate-900 dark:text-white">All Data</h3>
        {table !== 'bin' && <DataFiles key={table} table={table} title={SECTIONS.find(s => s.table === table)?.label || table} rows={rows} all={database.rowsOf(table)}
          idOf={r => idOf(table, r)} locked={k => LOCKED.has(k) || (LOCKED_BY[table] || []).includes(k)} onNotify={onNotify} />}
      </div>
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row gap-2">
          <select value={table} onChange={e => { setTable(e.target.value); setShown(50); setQ(''); }} aria-label="Records" className={`${input} sm:w-60 font-bold`}>
            {SECTIONS.map(s => <option key={s.table} value={s.table}>{s.label}</option>)}
          </select>
          {table !== 'bin' && <input value={q} onChange={e => { setQ(e.target.value); setShown(50); }} placeholder="Search" className={input} />}
        </div>
        {table === 'bin' ? <BinPanel onNotify={onNotify} /> : <>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.length === 0 && <p className="p-6 text-center text-xs text-slate-500">No records.</p>}
          {rows.slice(0, shown).map((r, i) => (
            <div key={idOf(table, r)} className="flex items-center gap-3 py-2.5">
              <span className="text-[11px] font-mono text-slate-400 w-8 shrink-0">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-slate-900 dark:text-white truncate">{String(title(table, r))}</p>
                <p className="text-[11px] text-slate-500 truncate">{detail(r) || idOf(table, r)}</p>
              </div>
              {table !== 'chat_messages' && <button type="button" onClick={() => start('edit', r)} aria-label={`Edit ${title(table, r)}`} className="p-2 rounded-xl text-slate-500 hover:text-emerald-600 hover:bg-emerald-500/10"><Pencil className="w-4 h-4" /></button>}
              <button type="button" onClick={() => start('delete', r)} aria-label={`Delete ${title(table, r)}`} className="p-2 rounded-xl text-slate-500 hover:text-rose-600 hover:bg-rose-500/10"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
        </div>
        {rows.length > shown && <button type="button" onClick={() => setShown(n => n + 100)} className="text-xs font-bold text-emerald-700 dark:text-emerald-400">Show more ({rows.length - shown})</button>}
        </>}
      </div>

      {open && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center sm:p-4 bg-black/70" onClick={close}>
          <form onSubmit={save} onClick={e => e.stopPropagation()} className="bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl w-full max-w-2xl max-h-[90vh] flex flex-col">
            <div className="p-5 pb-3">
              <p className="font-extrabold text-slate-900 dark:text-white">{open.mode === 'edit' ? 'Edit' : 'Delete'}: {String(title(table, open.row))}</p>
              {table === 'payment_requests' && open.row.status === 'APPROVED' && <p className="text-xs text-amber-600 mt-1">This money is already posted. The member’s balance and the ledger do not change here.</p>}
              {table === 'transactions' && <p className="text-xs text-amber-600 mt-1">{/loan/i.test(open.row.category || '') ? 'The loan balance does not change here.' : 'A member’s savings and shares follow this change.'}</p>}
              {table === 'loans' && open.mode === 'edit' && <p className="text-xs text-amber-600 mt-1">Change the amount, interest and months in Loans → EDIT.</p>}
              {table === 'members' && open.mode === 'delete' && <p className="text-xs text-amber-600 mt-1">Their login stops working. Their payments stay in the ledger.</p>}
            </div>
            <div className="px-5 overflow-y-auto min-h-0">
            <ReasonHistory ids={[idOf(table, open.row), open.row.id, open.row.tagNumber, open.row.loanNumber, open.row.email]} memberId={table === 'members' ? idOf(table, open.row) : undefined} />
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {open.mode === 'edit' && editable(open.row).map(k => (
                <div key={k} className={typeof open.row[k] === 'object' && open.row[k] !== null ? 'sm:col-span-2' : ''}>
                  <label className="block text-[11px] font-bold text-slate-500 mb-1">{table === 'members' && k === 'category' ? 'Member type' : label(k)}</label>
                  {field(k, open.row[k])}
                </div>
              ))}
            </div>
            </div>
            <div className="p-5 space-y-3">
              <input value={reason} onChange={e => setReason(e.target.value)} maxLength={300} placeholder="Reason *" aria-label="Reason" className={input} />
              {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}
              <div className="flex justify-end gap-2">
                <button type="button" onClick={close} className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500">Cancel</button>
                <button type="submit" disabled={busy} className={`px-5 py-2 rounded-xl text-xs font-bold text-white disabled:opacity-60 ${open.mode === 'edit' ? 'bg-emerald-600' : 'bg-rose-600'}`}>{busy ? 'Please wait…' : open.mode === 'edit' ? 'Save' : 'Delete'}</button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
