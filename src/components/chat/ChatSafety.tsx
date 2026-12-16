import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../services/supabase';
import { database } from '../../services/database';
import { ChatMessage } from '../../services/saccoFarmStore';

export interface ChatBlock { member_id: string; who: string; who_name: string | null }
const input = 'w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500';

/** Who is blocked in one conversation. `who` is MEMBER when the office blocked the member. */
export function useChatBlocks(memberId: string): [ChatBlock[], () => void] {
  const [blocks, setBlocks] = useState<ChatBlock[]>([]);
  const load = useCallback(() => {
    supabase.from('chat_blocks').select('member_id,who,who_name').eq('member_id', memberId)
      .then(({ data, error }) => { if (!error) setBlocks(data || []); }, () => { /* tried again when opened */ });
  }, [memberId]);
  useEffect(() => { load(); window.addEventListener('online', load); return () => window.removeEventListener('online', load); }, [load]);
  return [blocks, load];
}

/** Report a message to the Admin, or block the person who wrote it. */
export function MessageReport({ message, side, canBlock, onClose, onDone }: { message: ChatMessage; side: 'MEMBER' | 'STAFF'; canBlock: boolean; onClose: () => void; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const act = async (what: 'report' | 'block') => {
    if (busy) return;
    if ((what === 'report' || side === 'STAFF') && reason.trim().length < 3) return setError('Write what is wrong.');
    setBusy(true); setError('');
    const res = what === 'report' ? await database.chatSafety('report_message', { p_id: message.id, p_reason: reason.trim() })
      : side === 'MEMBER' ? await database.chatSafety('block_sender', { p_message_id: message.id })
      : await database.chatSafety('block_member_chat', { p_member_id: message.memberId, p_block: true, p_reason: reason.trim() });
    setBusy(false);
    if (!res.success) return setError(res.msg);
    onDone(res.msg);
  };
  return (
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center sm:p-4 bg-black/70" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-label="Report message" onClick={e => e.stopPropagation()} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white rounded-t-3xl sm:rounded-3xl w-full max-w-md p-5 space-y-3">
        <p className="font-extrabold">Message from {message.senderName}</p>
        <p className="text-xs text-slate-500 break-words line-clamp-3">{message.kind === 'text' ? message.text : message.kind === 'image' ? 'Photo' : 'Voice note'}</p>
        <input value={reason} onChange={e => setReason(e.target.value)} maxLength={300} placeholder="What is wrong?" aria-label="What is wrong" className={input} />
        {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500">Cancel</button>
          {canBlock && <button type="button" onClick={() => act('block')} disabled={busy} className="px-5 py-2 rounded-xl text-xs font-bold border border-rose-500/50 text-rose-600 disabled:opacity-60">Block {side === 'MEMBER' ? 'this person' : 'this member'}</button>}
          <button type="button" onClick={() => act('report')} disabled={busy} className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-rose-600 disabled:opacity-60">{busy ? 'Please wait…' : 'Report'}</button>
        </div>
      </div>
    </div>
  );
}

interface Report { id: number; message_id: string; member_id: string; said_by: string | null; said: string | null; reason: string; reporter: string | null; created_at: string }

/** Admin: messages people reported. Remove the message, open the conversation, or close the report. */
export function ReportedMessages({ onOpen }: { onOpen: (memberId: string) => void }) {
  const [list, setList] = useState<Report[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    supabase.from('chat_reports').select('id,message_id,member_id,said_by,said,reason,reporter,created_at').eq('status', 'OPEN').order('id', { ascending: false }).limit(50)
      .then(({ data, error: e }) => { if (!e) setList(data || []); }, () => { /* tried again when opened */ });
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);
  const act = async (r: Report, remove: boolean) => {
    if (busy) return;
    setBusy(true); setError('');
    if (remove) {
      const gone = await database.adminChange('chat_messages', r.message_id, 'delete', {}, `Reported: ${r.reason}`.slice(0, 300));
      if (!gone.success) { setBusy(false); return setError(gone.msg); }
    }
    const res = await database.chatSafety('close_report', { p_id: r.id });
    setBusy(false);
    if (!res.success) setError(res.msg);
    load();
  };
  if (!list.length) return null;
  const btn = 'px-3 py-1.5 rounded-xl text-xs font-bold disabled:opacity-60';
  return (
    <div className="mb-4 bg-white dark:bg-slate-900 border-2 border-rose-500/40 rounded-3xl p-4 space-y-3 text-slate-900 dark:text-white">
      <p className="font-extrabold text-sm">Reported messages ({list.length})</p>
      {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}
      {list.map(r => (
        <div key={r.id} className="border-t border-slate-200 dark:border-slate-800 pt-3 space-y-1 text-xs">
          <p className="break-words"><b>{r.said_by}</b>: {r.said}</p>
          <p className="text-slate-500">{r.reporter}: {r.reason} · {r.member_id}</p>
          <div className="flex flex-wrap gap-2 pt-1">
            <button type="button" onClick={() => onOpen(r.member_id)} className={`${btn} bg-slate-100 dark:bg-slate-800`}>Open chat</button>
            <button type="button" disabled={busy} onClick={() => act(r, true)} className={`${btn} bg-rose-600 text-white`}>Remove message</button>
            <button type="button" disabled={busy} onClick={() => act(r, false)} className={`${btn} text-slate-500`}>Close</button>
          </div>
        </div>
      ))}
    </div>
  );
}
