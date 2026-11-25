import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { database } from '../../services/database';
import { getSession } from '../../services/api';
import { PettyCashTransaction, requireReason } from '../../services/saccoFarmStore';

/** Admin: deletes a transaction from the ledger, every total, and the member's or loan's balance. */
export default function EntryDelete({ t, onNotify }: { t: Pick<PettyCashTransaction, 'id' | 'category' | 'amount'>; onNotify?: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  if (getSession()?.role !== 'ADMIN') return null;
  const remove = async () => {
    const reason = requireReason(`Delete ${t.category}, UGX ${Number(t.amount || 0).toLocaleString()}`);
    setBusy(true);
    const r = await database.adminChange('transactions', t.id, 'delete', {}, reason);
    setBusy(false);
    if (onNotify) onNotify(r.msg); else if (!r.success) window.alert(r.msg);
  };
  return <button type="button" disabled={busy} onClick={remove} aria-label={`Delete ${t.category}`} className="inline-flex align-middle p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-500/10 disabled:opacity-40"><Trash2 className="w-3.5 h-3.5" /></button>;
}
