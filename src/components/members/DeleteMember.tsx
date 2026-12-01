import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { database } from '../../services/database';
import { SaccoFarmStore, SaccoMember } from '../../services/saccoFarmStore';

/** Admin: delete a member, with a reason. The member goes to the Bin and can be brought back from there. */
export default function DeleteMember({ member, small, onDone }: { member: SaccoMember; small?: boolean; onDone?: (msg: string) => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const loan = SaccoFarmStore.getLoans().some(l => l.memberId === member.memberId && (l.status === 'ACTIVE' || l.status === 'DEFAULTED'));

  const start = () => { setReason(''); setError(''); setOpen(true); };
  const close = () => { if (!busy) setOpen(false); };
  const remove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (reason.trim().length < 3) return setError('Give a reason.');
    setBusy(true); setError('');
    const res = await database.adminChange('members', member.id || member.memberId, 'delete', {}, reason.trim());
    setBusy(false);
    if (!res.success) return setError(res.msg);
    setOpen(false);
    onDone?.(`${member.name} was deleted. You can bring them back from All Data → Bin.`);
  };

  return (
    <>
      {small ? (
        <button type="button" onClick={start} title={`Delete ${member.name}`} className="px-2 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-[10px] inline-flex items-center gap-1">
          <Trash2 className="w-3 h-3" />DELETE
        </button>
      ) : (
        <button type="button" onClick={start} className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs transition inline-flex items-center gap-1.5">
          <Trash2 className="w-4 h-4" />DELETE MEMBER
        </button>
      )}

      {open && (
        <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center sm:p-4 bg-black/70" onClick={close}>
          <form onSubmit={remove} onClick={e => e.stopPropagation()} className="bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl w-full max-w-md p-5 space-y-3">
            <p className="font-extrabold text-slate-900 dark:text-white flex items-center gap-2"><Trash2 className="w-5 h-5 text-rose-600" />Delete {member.name} ({member.memberId})?</p>
            <ul className="text-xs text-slate-600 dark:text-slate-400 list-disc pl-5 space-y-1">
              <li>Their login stops working.</li>
              <li>Their payments stay in the ledger.</li>
              <li>You can bring them back from All Data → Bin.</li>
            </ul>
            {loan && <p className="text-xs font-bold text-amber-600">This member still has a loan.</p>}
            <input value={reason} onChange={e => setReason(e.target.value)} maxLength={300} placeholder="Reason *" aria-label="Reason" autoFocus
              className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-rose-500" />
            {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={close} className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500">Cancel</button>
              <button type="submit" disabled={busy} className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-rose-600 disabled:opacity-60">{busy ? 'Please wait…' : 'Delete'}</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
