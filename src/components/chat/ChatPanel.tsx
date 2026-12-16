import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Flag, Image as ImageIcon, Mic, Send, Square, Trash2 } from 'lucide-react';
import { SaccoFarmStore, ChatMessage, MemberPaymentRequest, SaccoLoan, loanApr, holdReason, requireReason } from '../../services/saccoFarmStore';
import { MessageReport, ReportedMessages, useChatBlocks } from './ChatSafety';
import LoanDecision from '../loans/LoanDecision';
import { getSession } from '../../services/api';
import { database } from '../../services/database';
import { keepMedia } from '../../services/mediaStore';
import { MAX_VOICE_SECONDS, mediaUrl, uploadImage, uploadVoice } from '../../services/chatMedia';

/** Opens WhatsApp for a phone number (local numbers are taken as Ugandan). */
const SACCO_WHATSAPP = '256747325565';
export const whatsAppLink = (phone: string): string => {
  let d = (phone || '').replace(/[^0-9]/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = `256${d.slice(1)}`;
  else if (d.length === 9 && d.startsWith('7')) d = `256${d}`;
  return d.length >= 9 ? `https://wa.me/${d}` : '';
};

const READ_KEY = 'dc_chat_read';
const readMarks = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(READ_KEY) || '{}'); } catch { return {}; } };
const ugx = (n: number) => `UGX ${Number(n || 0).toLocaleString()}`;
const time = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); };

/** Secretary and Admin see every conversation; someone assigned "Send payment details" sees orders only. */
export function chatAccess(): 'desk' | 'orders' | null {
  const role = getSession()?.role;
  if (role === 'ADMIN' || role === 'SECRETARY') return 'desk';
  if (role && role !== 'MEMBER' && SaccoFarmStore.canPerform('payment_instructions')) return 'orders';
  return null;
}

/** The conversation on screen now (`MEMBER:DC…` or `STAFF:DC…`), so its messages need no pop-up. */
export let openThread = '';

/** Not yet seen by this side (member, or the SACCO office). */
export const isUnread = (m: ChatMessage, side: 'MEMBER' | 'STAFF') =>
  (side === 'MEMBER' ? m.from !== 'MEMBER' : m.from === 'MEMBER') && m.at > (readMarks()[`${side}:${m.memberId}`] || '');

/** Short text for a message: its words, or what it is. */
export const chatPreview = (m?: ChatMessage) => !m ? 'Start a conversation' : m.kind === 'text' ? (m.text || '') : ({ image: 'Photo', voice: 'Voice note', order: 'New order', loan: 'Loan application', payment_details: 'Payment details sent', tid: `TID ${m.text}`, payout: 'Withdrawal paid', received: 'Money received', status: 'Order updated' } as Record<string, string>)[m.kind];

const unreadIn = (list: ChatMessage[], memberId: string, side: 'MEMBER' | 'STAFF') => {
  const mark = readMarks()[`${side}:${memberId}`] || '';
  return list.filter(m => m.memberId === memberId && m.at > mark && (side === 'MEMBER' ? m.from !== 'MEMBER' : m.from === 'MEMBER')).length;
};

/** Number of unread messages, for the badge next to "Chat". */
export function useChatUnread(memberId?: string): number {
  const count = () => {
    const list = SaccoFarmStore.getChat();
    if (memberId) return unreadIn(list, memberId, 'MEMBER');
    return chatAccess() ? [...new Set<string>(list.map(m => m.memberId))].reduce((s, id) => s + unreadIn(list, id, 'STAFF'), 0) : 0;
  };
  const [n, setN] = useState(count);
  useEffect(() => {
    const r = () => {
      setN(count());
      const list = SaccoFarmStore.getChat().filter(m => m.path && (!memberId || m.memberId === memberId));
      if (list.length) keepMedia(list.sort((a, b) => b.at.localeCompare(a.at)).map(m => m.path!));
    };
    r();
    window.addEventListener('online', r);
    window.addEventListener('dc_storage_update', r);
    window.addEventListener('dc_chat_read', r);
    return () => { window.removeEventListener('online', r); window.removeEventListener('dc_storage_update', r); window.removeEventListener('dc_chat_read', r); };
  }, [memberId]);
  return n;
}

function Media({ m }: { m: ChatMessage }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let on = true;
    const load = () => { if (m.path) mediaUrl(m.path).then(u => { if (on) { setUrl(u); setFailed(false); } }).catch(() => on && setFailed(true)); };
    load();
    window.addEventListener('online', load);
    return () => { on = false; window.removeEventListener('online', load); };
  }, [m.path]);
  if (failed) return <span className="italic opacity-70">{m.kind === 'image' ? 'Photo' : 'Voice note'} not available now</span>;
  if (!url) return <span className="opacity-70">…</span>;
  return m.kind === 'image'
    ? <a href={url} target="_blank" rel="noopener noreferrer"><img src={url} alt="Photo" className="max-h-64 rounded-xl" /></a>
    : <audio controls preload="metadata" src={url} className="w-56 max-w-full h-10" />;
}

const orderState = (r?: MemberPaymentRequest) => {
  if (!r) return '';
  if (r.status === 'REJECTED') return 'Not approved';
  if (r.kind === 'DEPOSIT') {
    if (r.status === 'APPROVED') return 'Completed';
    if (r.status === 'VERIFIED_AWAITING_ADMIN') return 'With the Admin';
    return r.tid ? 'With the Accountant' : r.payTo ? 'Waiting for transaction ID' : 'Waiting for payment details';
  }
  if (r.receivedAt) return 'Completed';
  if (r.payoutTid) return 'Paid: waiting for confirmation';
  return r.status === 'APPROVED' ? 'Approved: waiting for payout' : 'Being checked';
};

interface ThreadProps { memberId: string; side: 'MEMBER' | 'STAFF'; access: 'desk' | 'orders' | null; messages: ChatMessage[]; onBack?: () => void; title: string }

function Thread({ memberId, side, access, messages, onBack, title }: ThreadProps) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [decideLoan, setDecideLoan] = useState<SaccoLoan | null>(null); // Admin: application being decided
  const [report, setReport] = useState<ChatMessage | null>(null);
  const [note, setNote] = useState('');
  const [blocks, reloadBlocks] = useChatBlocks(memberId);
  const [recording, setRecording] = useState(0); // seconds, 0 = not recording
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const recorder = useRef<{ rec: MediaRecorder; stream: MediaStream; timer: ReturnType<typeof setInterval>; keep: boolean; secs: number } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const requests = SaccoFarmStore.getPaymentRequests().filter(r => r.memberId === memberId);
  const byId = new Map<string, MemberPaymentRequest>(requests.map(r => [r.id, r] as [string, MemberPaymentRequest]));
  const wa = side === 'MEMBER' ? whatsAppLink(SACCO_WHATSAPP) : whatsAppLink(SaccoFarmStore.getMembers().find(m => m.memberId === memberId)?.phone || '');
  const blocked = blocks.some(b => b.who === 'MEMBER'); // the office blocked this member
  const hidden = side === 'MEMBER' ? blocks.filter(b => b.who !== 'MEMBER') : []; // staff this member blocked
  const unblock = async (who?: string) => {
    const why = who ? '' : requireReason(`Unblock ${title} in the chat`);
    const res = await (who ? database.chatSafety('unblock_sender', { p_who: who }) : database.chatSafety('block_member_chat', { p_member_id: memberId, p_block: false, p_reason: why }));
    if (res.success) setNote(res.msg); else setError(res.msg);
    reloadBlocks();
  };
  const canPay = side === 'STAFF' && SaccoFarmStore.canPerform('payment_instructions');
  const hiddenNames = hidden.map(b => b.who_name || '').join('\n');
  const list = useMemo(() => messages.filter(m => m.memberId === memberId && !(m.from === 'STAFF' && ['text', 'image', 'voice'].includes(m.kind) && hiddenNames.split('\n').includes(m.senderName))).sort((a, b) => a.at.localeCompare(b.at)), [messages, memberId, hiddenNames]);

  // The open order, so that a person who only handles orders sees the replies about it
  const open = requests.find(r => r.viaChat && list.some(m => m.requestId === r.id) && r.status !== 'REJECTED' && !(r.kind === 'DEPOSIT' ? r.status === 'APPROVED' : r.receivedAt));
  const lastOrder = [...list].reverse().find(m => m.requestId)?.requestId;
  const requestId = side === 'MEMBER' ? open?.id : access === 'orders' ? (open?.id || lastOrder) : undefined;
  const scope = requestId ? 'order' as const : 'chat' as const;
  const from = side;

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
    const last = list[list.length - 1];
    if (!last) return;
    const marks = readMarks();
    const key = `${side}:${memberId}`;
    if ((marks[key] || '') < last.at) {
      localStorage.setItem(READ_KEY, JSON.stringify({ ...marks, [key]: last.at }));
      window.dispatchEvent(new Event('dc_chat_read'));
    }
  }, [list.length, memberId]);

  useEffect(() => () => { const r = recorder.current; if (r) { r.keep = false; stopRecording(false); } }, []);
  useEffect(() => { openThread = `${side}:${memberId}`; return () => { if (openThread === `${side}:${memberId}`) openThread = ''; }; }, [side, memberId]);

  const send = (kind: ChatMessage['kind'], extra: Partial<ChatMessage>) =>
    SaccoFarmStore.addChat({ memberId, from, kind, requestId, ...extra } as any);

  const sendText = (e?: React.FormEvent) => {
    e?.preventDefault();
    const t = text.trim().slice(0, 2000);
    if (!t) return;
    send('text', { text: t });
    setText('');
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await fn(); } catch (err: any) { setError(err?.message || 'Could not send it.'); } finally { setBusy(false); }
  };

  const pickImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) run(async () => { send('image', { path: await uploadImage(memberId, scope, file) }); });
  };

  const startRecording = async () => {
    setError('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { setError('Voice notes do not work in this browser.'); return; }
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { setError('Allow the microphone to send voice notes.'); return; }
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 32000 });
    const chunks: Blob[] = [];
    const state = { rec, stream, keep: true, secs: 0, timer: setInterval(() => {
      state.secs++;
      setRecording(state.secs);
      window.dispatchEvent(new Event('dc_activity')); // recording counts as using the app
      if (state.secs >= MAX_VOICE_SECONDS) stopRecording(true);
    }, 1000) };
    rec.ondataavailable = ev => { if (ev.data.size) chunks.push(ev.data); };
    rec.onstop = () => {
      const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
      if (state.keep && blob.size) run(async () => { send('voice', { path: await uploadVoice(memberId, scope, blob), seconds: Math.max(1, state.secs) }); });
    };
    recorder.current = state;
    rec.start();
    setRecording(1);
  };

  function stopRecording(keep: boolean) {
    const r = recorder.current;
    if (!r) return;
    recorder.current = null;
    r.keep = keep;
    clearInterval(r.timer);
    if (r.rec.state !== 'inactive') r.rec.stop();
    r.stream.getTracks().forEach(t => t.stop());
    setRecording(0);
  }

  // order steps: payment details, transaction ID, payout, receipt
  const step = (r: MemberPaymentRequest, kind: 'payment_details' | 'tid' | 'payout' | 'received') => {
    const value = (drafts[r.id] || '').trim();
    if (kind !== 'received' && value.length < 3) return;
    if (side === 'STAFF') {
      const what = `${kind === 'payout' ? 'Paid out' : 'Payment details for'} ${r.kind.toLowerCase()} ${r.id}, ${r.memberName}, ${ugx(r.amount)}`;
      requireReason(what);
      SaccoFarmStore.audit(kind === 'payout' ? 'sendPayout' : 'sendPaymentDetails', 'PaymentRequest', r.id, `${what}: ${value}`);
    }
    SaccoFarmStore.addChat({ memberId, from, kind, requestId: r.id, text: kind === 'received' ? undefined : value.slice(0, 500) });
    setDrafts(d => ({ ...d, [r.id]: '' }));
  };

  const has = (rid: string, kind: string) => list.some(m => m.requestId === rid && m.kind === kind);
  const previousDetails = canPay ? [...new Set<string>(messages.filter(m => m.kind === 'payment_details').map(m => m.text || ''))].filter(Boolean).slice(0, 10) : [];
  const inputCls = 'flex-1 min-w-0 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500';
  const btn = 'px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shrink-0';

  const OrderAction = ({ r }: { r: MemberPaymentRequest }) => {
    const field = (kind: 'payment_details' | 'tid' | 'payout', placeholder: string, label: string) => (
      <form onSubmit={e => { e.preventDefault(); step(r, kind); }} className="flex gap-2 mt-2">
        <input value={drafts[r.id] || ''} onChange={e => setDrafts(d => ({ ...d, [r.id]: e.target.value }))} placeholder={placeholder} maxLength={500}
          list={kind === 'payment_details' ? 'dc-pay-details' : undefined} className={inputCls} />
        <button type="submit" className={btn}>{label}</button>
      </form>
    );
    if (r.kind === 'DEPOSIT' && r.status === 'PENDING_VERIFICATION') {
      if (canPay && !has(r.id, 'tid')) return field('payment_details', 'Number, merchant or account to pay to', has(r.id, 'payment_details') ? 'Send again' : 'Send');
      if (side === 'MEMBER' && (r.payTo || has(r.id, 'payment_details')) && !has(r.id, 'tid')) return field('tid', 'Transaction ID (TID)', 'I have paid');
    }
    if (r.kind === 'WITHDRAWAL' && r.status === 'APPROVED') {
      if (canPay && !r.payoutTid && !has(r.id, 'payout')) return field('payout', 'Transaction ID of the payout', 'Paid');
      if (side === 'MEMBER' && (r.payoutTid || has(r.id, 'payout')) && !has(r.id, 'received'))
        return <button type="button" onClick={() => step(r, 'received')} className={`${btn} mt-2 w-full`}>I have received the money</button>;
    }
    return null;
  };

  // Admin only: what the member has, what this order changes, and the button that posts it
  const isAdmin = side === 'STAFF' && getSession()?.role === 'ADMIN';
  const confirmOrder = (r: MemberPaymentRequest) => {
    if (busy) return;
    const reason = requireReason(`Confirm ${r.kind.toLowerCase()} ${r.id}, ${r.memberName}, ${ugx(r.amount)}`);
    run(async () => {
      const res = await database.approvePayment(r.id);
      if (!res.success) throw new Error(res.msg);
      holdReason(reason);
      SaccoFarmStore.paymentApproved(r);
    });
  };
  const AdminAccount = ({ r }: { r: MemberPaymentRequest }) => {
    if (!isAdmin || r.status === 'REJECTED') return null;
    const a = SaccoFarmStore.paymentEffect(r);
    if (!a) return null;
    const line = (label: string, value: string, strong = false) => (
      <p className={`flex justify-between gap-4 ${strong ? 'font-black' : ''}`}><span>{label}</span><span className="font-mono">{value}</span></p>
    );
    const box = 'mt-2 rounded-xl border border-emerald-500/50 bg-emerald-500/10 p-2.5 text-xs space-y-1';
    const shares = (n: number) => `${n.toLocaleString()}${a.par ? ` (${ugx(n * a.par)})` : ''}`;
    if (r.purpose === 'loan') {
      if (!a.loan) return <div className={box}><p className="font-bold text-rose-600 dark:text-rose-400">This loan was deleted.</p></div>;
      return (
        <div className={box}>
          {line('Savings now', ugx(a.savings))}
          {line(`Loan ${a.loan.number} left now`, ugx(a.loan.left))}
          {r.status !== 'APPROVED' && line('Loan payment', `− ${ugx(r.amount)}`)}
          {r.status !== 'APPROVED' && (a.loan.tooMuch
            ? <p className="font-bold text-rose-600 dark:text-rose-400">More than what is left on this loan.</p>
            : line('Loan left after', ugx(a.loan.after), true))}
          {r.status === 'PENDING_VERIFICATION' && <p className="opacity-80">You can confirm after the Accountant checks it.</p>}
          {r.status === 'VERIFIED_AWAITING_ADMIN' && !a.loan.tooMuch && SaccoFarmStore.canPerform('approve_payments') && (
            <button type="button" disabled={busy} onClick={() => confirmOrder(r)} className={`${btn} mt-1 w-full disabled:opacity-60`}>{busy ? 'Please wait…' : 'Confirm loan payment'}</button>
          )}
        </div>
      );
    }
    if (r.status === 'APPROVED') return <div className={box}>{line('Savings now', ugx(a.savings))}{line('Shares now', shares(a.shares))}</div>;
    const forShares = r.kind === 'DEPOSIT' && r.purpose === 'shares';
    const changes = r.kind === 'WITHDRAWAL' || forShares || r.purpose === 'savings';
    return (
      <div className={box}>
        {line('Savings now', ugx(a.savings))}
        {line('Shares now', shares(a.shares))}
        {line(r.kind === 'WITHDRAWAL' ? 'Withdraw' : 'Deposit', `${r.kind === 'WITHDRAWAL' ? '−' : '+'} ${ugx(r.amount)}`)}
        {forShares ? line('Shares after', shares(a.sharesAfter), true) : a.tooMuch !== null ? null : changes ? line('Savings after', ugx(a.savingsAfter), true) : <p>Savings and shares stay the same.</p>}
        {a.tooMuch !== null && <p className="font-bold text-rose-600 dark:text-rose-400">More than the member can withdraw ({ugx(a.tooMuch)}).</p>}
        {r.status === 'PENDING_VERIFICATION' && <p className="opacity-80">You can confirm after the Accountant checks it.</p>}
        {r.status === 'VERIFIED_AWAITING_ADMIN' && a.tooMuch === null && SaccoFarmStore.canPerform('approve_payments') && (
          <button type="button" disabled={busy} onClick={() => confirmOrder(r)} className={`${btn} mt-1 w-full disabled:opacity-60`}>
            {busy ? 'Please wait…' : r.kind === 'WITHDRAWAL' ? 'Confirm withdrawal' : 'Confirm payment'}
          </button>
        )}
      </div>
    );
  };

  const body = (m: ChatMessage) => {
    const r = m.requestId ? byId.get(m.requestId) : undefined;
    switch (m.kind) {
      case 'image': case 'voice': return <Media m={m} />;
      case 'order': return (
        <div className="space-y-0.5 min-w-[12rem]">
          <p className="text-[10px] font-bold uppercase tracking-wider opacity-70">{r?.kind === 'WITHDRAWAL' ? 'Withdrawal order' : r?.purpose === 'loan' ? 'Loan payment order' : 'Deposit order'}</p>
          <p className="text-lg font-black font-mono">{r ? ugx(r.amount) : m.requestId}</p>
          {r && <p className="text-xs">{r.kind === 'WITHDRAWAL' ? `Send to: ${r.destination || r.method}` : `${r.purposeLabel} · ${r.method}`}</p>}
          {r?.notes && r.purpose !== 'loan' && <p className="text-xs opacity-80">{r.notes}</p>}
          {r && <p className="text-[11px] font-bold pt-1">{orderState(r)}</p>}
          {r && AdminAccount({ r })}
          {r && OrderAction({ r })}
        </div>
      );
      case 'loan': {
        const l = SaccoFarmStore.getLoans().find(x => x.id === m.loanId);
        const waiting = l?.status === 'PENDING_APPROVAL';
        return (
          <div className="space-y-0.5 min-w-[12rem]">
            <p className="text-[10px] font-bold uppercase tracking-wider opacity-70">Loan application {m.loanId}</p>
            {l ? <>
              <p className="text-lg font-black font-mono">{ugx(l.principal)}</p>
              <p className="text-xs">{l.durationMonths} months · {l.interestRate}% per year (APR {loanApr(l.interestRate, l.durationMonths).toFixed(1)}%) · {ugx(l.totalPayable)} to pay</p>
              {l.purpose && <p className="text-xs opacity-80">{l.purpose}</p>}
            </> : <p className="text-xs">{m.text}</p>}
            <p className="text-[11px] font-bold pt-1">{waiting ? 'Waiting for the Admin' : l ? 'Approved' : 'Closed'}</p>
            {l && waiting && isAdmin && <button type="button" onClick={() => setDecideLoan(l)} className={`${btn} mt-1 w-full`}>Approve or refuse</button>}
          </div>
        );
      }
      case 'payment_details': return (
        <div><p className="text-[10px] font-bold uppercase tracking-wider opacity-70">Pay to</p><p className="font-bold font-mono whitespace-pre-wrap break-words">{m.text}</p></div>
      );
      case 'tid': return <div><p className="text-[10px] font-bold uppercase tracking-wider opacity-70">Payment confirmed · TID</p><p className="font-bold font-mono break-all">{m.text}</p></div>;
      case 'payout': return <div><p className="text-[10px] font-bold uppercase tracking-wider opacity-70">Withdrawal paid · TID</p><p className="font-bold font-mono break-all">{m.text}</p></div>;
      case 'received': return <p className="font-bold">✓ Money received</p>;
      default: return <p className="whitespace-pre-wrap break-words">{m.text}</p>;
    }
  };

  return (
    <div className="flex flex-col h-[70vh] min-h-[24rem]">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
        {onBack && <button type="button" onClick={onBack} aria-label="Back" className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 md:hidden"><ArrowLeft className="w-4 h-4" /></button>}
        <p className="font-extrabold text-sm text-slate-900 dark:text-white">{title}</p>
        {wa && <a href={wa} target="_blank" rel="noopener noreferrer" className="ml-auto shrink-0 px-2.5 py-1 rounded-full bg-[#25D366] hover:bg-[#1fb857] text-slate-900 text-[11px] font-bold">WhatsApp</a>}
      </div>
      <datalist id="dc-pay-details">{previousDetails.map(d => <option key={d} value={d} />)}</datalist>

      <div className="flex-1 overflow-y-auto p-4 space-y-2 bg-slate-50 dark:bg-slate-950/60">
        {list.length === 0 && <p className="text-center text-xs text-slate-500 pt-8">No messages yet.</p>}
        {list.map(m => {
          if (m.kind === 'status') return (
            <p key={m.id} className="text-center text-[11px] text-slate-500 dark:text-slate-400">
              {m.requestId} · {m.text === 'APPROVED' ? 'Approved' : m.text === 'REJECTED' ? `Not approved${m.reason ? `: ${m.reason}` : ''}` : m.text === 'VERIFIED_AWAITING_ADMIN' ? 'Checked by the Accountant' : m.text} · {time(m.at)}
            </p>
          );
          const mine = side === 'MEMBER' ? m.from === 'MEMBER' : m.from === 'STAFF';
          const official = m.kind === 'payment_details' || m.kind === 'payout';
          return (
            <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm shadow-sm ${official ? 'bg-emerald-100 dark:bg-emerald-900/50 border-2 border-emerald-500 text-slate-900 dark:text-white'
                : mine && m.kind !== 'order' && m.kind !== 'loan' ? 'bg-emerald-600 text-white' : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white'}`}>
                {!mine && <p className="text-[10px] font-bold opacity-70 mb-0.5">{m.senderName}{m.from === 'STAFF' && m.senderRole ? ` · ${m.senderRole.charAt(0) + m.senderRole.slice(1).toLowerCase().split('_').join(' ')}` : ''}</p>}
                {body(m)}
                <p className="text-[10px] opacity-60 text-right mt-0.5">{time(m.at)}</p>
                {!mine && ['text', 'image', 'voice'].includes(m.kind) && access !== 'orders' && (
                  <button type="button" onClick={() => { setNote(''); setReport(m); }} className="mt-1 flex items-center gap-1 text-[10px] font-bold text-slate-500 dark:text-slate-400"><Flag className="w-3 h-3" /> Report</button>
                )}
              </div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>

      {report && <MessageReport message={report} side={side} canBlock={report.from === 'STAFF' || (report.from === 'MEMBER' && !blocked)} onClose={() => setReport(null)} onDone={m => { setReport(null); setNote(m); reloadBlocks(); }} />}
      {note && <p role="status" className="px-4 pt-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400">{note}</p>}
      {hidden.map(b => <p key={b.who} className="px-4 pt-2 text-xs text-slate-500">You blocked {b.who_name}. <button type="button" onClick={() => unblock(b.who)} className="font-bold text-emerald-700 dark:text-emerald-400">Unblock</button></p>)}
      {blocked && (side === 'MEMBER'
        ? <p className="px-4 pt-2 text-xs font-semibold text-rose-600">You cannot write in the chat now. Call or email the office.</p>
        : <p className="px-4 pt-2 text-xs text-slate-500">This member is blocked in the chat. <button type="button" onClick={() => unblock()} className="font-bold text-emerald-700 dark:text-emerald-400">Unblock</button></p>)}
      {decideLoan && <LoanDecision loan={decideLoan} onClose={() => setDecideLoan(null)} onDone={() => setDecideLoan(null)} />}
      {side === 'MEMBER' && <p className="px-4 pt-2 text-[11px] text-slate-500">Pay only to details shown in a green “Pay to” box.</p>}
      {error && <p className="px-4 pt-2 text-xs font-semibold text-rose-600">{error}</p>}
      <form onSubmit={sendText} className="flex items-center gap-2 p-3 pb-4">
        {recording > 0 ? (
          <>
            <button type="button" onClick={() => stopRecording(false)} aria-label="Discard voice note" className="p-2.5 rounded-xl text-rose-600 hover:bg-rose-500/10"><Trash2 className="w-5 h-5" /></button>
            <p className="flex-1 text-sm font-mono text-rose-600">● {Math.floor(recording / 60)}:{String(recording % 60).padStart(2, '0')}</p>
            <button type="button" onClick={() => stopRecording(true)} aria-label="Send voice note" className={`${btn} flex items-center gap-1.5`}><Square className="w-3.5 h-3.5" /> Send</button>
          </>
        ) : (
          <>
            <label aria-label="Send a photo" className={`p-2.5 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer ${busy ? 'opacity-50 pointer-events-none' : ''}`}>
              <ImageIcon className="w-5 h-5" /><input type="file" accept="image/*" className="hidden" onChange={pickImage} />
            </label>
            <button type="button" disabled={busy} onClick={startRecording} aria-label="Record a voice note" className="p-2.5 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"><Mic className="w-5 h-5" /></button>
            <input value={text} onChange={e => setText(e.target.value)} maxLength={2000} placeholder={busy ? 'Sending…' : 'Message'} className={inputCls} />
            <button type="submit" disabled={!text.trim()} aria-label="Send" className="p-2.5 rounded-xl bg-emerald-600 text-white disabled:opacity-40"><Send className="w-5 h-5" /></button>
          </>
        )}
      </form>
    </div>
  );
}

/** memberId given = that member's own chat; otherwise the staff inbox (`open` = the conversation to show first). */
export default function ChatPanel({ memberId, open }: { memberId?: string; open?: string }) {
  const [messages, setMessages] = useState<ChatMessage[]>(() => SaccoFarmStore.getChat());
  const [selected, setSelected] = useState(open || '');
  const [q, setQ] = useState('');
  const [, refresh] = useState(0);

  useEffect(() => {
    const r = () => { setMessages(SaccoFarmStore.getChat()); refresh(n => n + 1); };
    window.addEventListener('dc_storage_update', r);
    return () => window.removeEventListener('dc_storage_update', r);
  }, []);

  const card = 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl overflow-hidden shadow-sm';
  if (memberId) return <div className={card}><Thread memberId={memberId} side="MEMBER" access={null} messages={messages} title="Diaspora Connect" /></div>;

  const access = chatAccess();
  if (!access) return null;
  const members = SaccoFarmStore.getMembers();
  const nameOf = (id: string) => members.find(m => m.memberId === id)?.name || id;
  const last = new Map<string, ChatMessage>();
  messages.forEach(m => { const l = last.get(m.memberId); if (!l || m.at > l.at) last.set(m.memberId, m); });
  const term = q.trim().toLowerCase();
  // conversations first; searching also finds members who have not written yet (Secretary / Admin)
  const ids = [...last.keys()].sort((a, b) => last.get(b)!.at.localeCompare(last.get(a)!.at));
  if (term && access === 'desk') members.forEach(m => { if (!last.has(m.memberId)) ids.push(m.memberId); });
  const shown = ids.filter(id => !term || `${nameOf(id)} ${id}`.toLowerCase().includes(term)).slice(0, 200);
  const preview = chatPreview;

  return (
    <>
    {getSession()?.role === 'ADMIN' && <ReportedMessages onOpen={setSelected} />}
    <div className={`${card} grid md:grid-cols-[18rem_1fr]`}>
      <div className={`border-r border-slate-200 dark:border-slate-800 ${selected ? 'hidden md:block' : ''}`}>
        <div className="p-3"><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search member" className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500" /></div>
        <div className="max-h-[62vh] overflow-y-auto">
          {shown.length === 0 && <p className="p-6 text-center text-xs text-slate-500">No conversations yet.</p>}
          {shown.map((id, i) => {
            const n = unreadIn(messages, id, 'STAFF');
            return (
              <button key={id} type="button" onClick={() => setSelected(id)} className={`w-full text-left px-4 py-3 flex gap-2 items-start border-t border-slate-100 dark:border-slate-800/60 ${selected === id ? 'bg-emerald-500/10' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'}`}>
                <span className="text-[11px] font-mono text-slate-400 pt-0.5">{i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold text-slate-900 dark:text-white truncate">{nameOf(id)}</span>
                  <span className="block text-xs text-slate-500 truncate">{preview(last.get(id))}</span>
                </span>
                {n > 0 && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-600 text-white">{n}</span>}
              </button>
            );
          })}
        </div>
      </div>
      <div className={selected ? '' : 'hidden md:block'}>
        {selected
          ? <Thread key={selected} memberId={selected} side="STAFF" access={access} messages={messages} onBack={() => setSelected('')} title={`${nameOf(selected)} · ${selected}`} />
          : <p className="p-10 text-center text-xs text-slate-500">Choose a conversation.</p>}
      </div>
    </div>
    </>
  );
}
