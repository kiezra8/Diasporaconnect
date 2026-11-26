import React, { useEffect, useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import { database } from '../../services/database';

type Item = Awaited<ReturnType<typeof database.binList>>[number];
const NAMES: Record<string, string> = {
  members: 'Member', member_applications: 'Application', kyc_submissions: 'ID document', payment_requests: 'Deposit / withdrawal', share_conversions: 'Share conversion',
  loans: 'Loan', transactions: 'Transaction', investors: 'Investor', dividends: 'Dividend', period_closes: 'Month close', sms_messages: 'SMS', staff: 'Staff',
  task_assignments: 'Task', chat_messages: 'Chat message', cattle: 'Cow', milk_logs: 'Daily milk', cow_milk_records: 'Milk per cow', health_records: 'Health',
  breeding_records: 'Breeding', feed_inventory: 'Feed', mobile_money_payments: 'Mobile money', next_of_kin: 'Next of kin',
};
const nameOf = (i: Item) => { const d = i.data?.data || {}; return String(d.name || d.fullName || d.memberName || d.cowName || d.category || d.feedType || d.text || d.label || i.row_id); };
const detailOf = (i: Item) => { const d = i.data?.data || {}; return [i.row_id, d.memberId !== i.row_id ? d.memberId : '', d.amount != null ? `UGX ${Number(d.amount).toLocaleString()}` : '', d.date].filter(Boolean).join(' · '); };

/** Admin: everything deleted, to restore or delete for good. */
export default function BinPanel({ onNotify }: { onNotify?: (m: string) => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(0);

  useEffect(() => { database.binList().then(setItems, e => setError(e.message)); }, []);

  const act = async (i: Item, restore: boolean) => {
    const why = window.prompt(`${restore ? 'Restore' : 'Delete for good'}: ${nameOf(i)}\n\nReason:`, '');
    if (!why || why.trim().length < 3) return;
    setBusy(i.id);
    const r = await database.binAction(i.id, i.tbl, restore, why.trim());
    setBusy(0);
    onNotify?.(r.msg);
    if (r.success) setItems(list => (list || []).filter(x => x.id !== i.id));
  };

  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (items || []).filter(i => { const t = `${NAMES[i.tbl] || i.tbl} ${nameOf(i)} ${detailOf(i)} ${i.reason || ''}`.toLowerCase(); return words.every(w => t.includes(w)); });

  return (
    <div className="space-y-3">
      <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search" aria-label="Search the bin"
        className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500" />
      {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}
      {!items && !error && <p className="p-6 text-center text-xs text-slate-500">Loading…</p>}
      {items && shown.length === 0 && <p className="p-6 text-center text-xs text-slate-500">The bin is empty.</p>}
      <div className="divide-y divide-slate-100 dark:divide-slate-800">
        {shown.map(i => (
          <div key={i.id} className="flex items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-slate-900 dark:text-white truncate"><span className="text-[11px] font-semibold text-slate-400 mr-1.5">{NAMES[i.tbl] || i.tbl}</span>{nameOf(i)}</p>
              <p className="text-[11px] text-slate-500 truncate">{detailOf(i)} · deleted {new Date(i.deleted_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}{i.reason ? ` · ${i.reason}` : ''}</p>
            </div>
            <button type="button" disabled={!!busy} onClick={() => act(i, true)} aria-label={`Restore ${nameOf(i)}`} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-bold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 disabled:opacity-50"><RotateCcw className="w-3.5 h-3.5" />{busy === i.id ? '…' : 'Restore'}</button>
            <button type="button" disabled={!!busy} onClick={() => act(i, false)} aria-label={`Delete ${nameOf(i)} for good`} className="p-2 rounded-xl text-slate-500 hover:text-rose-600 hover:bg-rose-500/10 disabled:opacity-50"><Trash2 className="w-4 h-4" /></button>
          </div>
        ))}
      </div>
    </div>
  );
}
