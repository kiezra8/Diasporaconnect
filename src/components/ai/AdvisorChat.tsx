import React, { useEffect, useRef, useState } from 'react';
import { Mic, Send, Square, Volume2, VolumeX, X } from 'lucide-react';
import { getSession } from '../../services/api';
import { converse, Proposal, transcribe } from '../../services/adminAgent';
import { listen, Listener } from '../../services/voice';
import { answerLocally, buildSaccoSnapshot, generateLocalReport } from '../../services/saccoAdvisor';

interface Msg { from: 'admin' | 'advisor' | 'error'; text: string }
const START = ['How is the SACCO doing today?', 'What needs my attention?', 'Who has not saved this month?'];

/** A real conversation with the advisor, typed or spoken. It can act; the Admin confirms each change. */
export default function AdvisorChat() {
  const okKey = `dc_ai_ok_${getSession()?.id || ''}`;
  const [ok, setOk] = useState(() => localStorage.getItem(okKey) === '1');
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [voice, setVoice] = useState<'off' | 'listening' | 'hearing'>('off');
  const [hands, setHands] = useState(false);
  const [aloud, setAloud] = useState(true);
  const [ask, setAsk] = useState<Proposal | null>(null);
  const answer = useRef<((yes: boolean) => void) | null>(null);
  const history = useRef<any[]>([]);
  const listener = useRef<Listener | null>(null);
  const run = useRef(0);
  const handsRef = useRef(false);
  const aloudRef = useRef(true);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => { aloudRef.current = aloud; if (!aloud) window.speechSynthesis?.cancel(); }, [aloud]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [msgs, busy, ask]);
  useEffect(() => () => { run.current++; handsRef.current = false; listener.current?.cancel(); answer.current?.(false); window.speechSynthesis?.cancel(); }, []);

  const speak = (t: string) => new Promise<void>(res => {
    const synth = window.speechSynthesis;
    if (!aloudRef.current || !synth) return res();
    synth.cancel();
    const u = new SpeechSynthesisUtterance(t.replace(/[*#_`]/g, '').slice(0, 1500));
    u.lang = 'en-GB';
    const finish = () => { clearInterval(beat); res(); };
    const beat = setInterval(() => window.dispatchEvent(new Event('dc_activity')), 20000); // the screen is in use
    u.onend = finish; u.onerror = finish;
    synth.speak(u);
  });

  const confirm = (p: Proposal) => new Promise<boolean>(res => {
    answer.current = yes => { answer.current = null; setAsk(null); res(yes); };
    setAsk(p);
    speak(`${p.title}. Please confirm.`);
  });

  const send = async (said: string, spoken = false) => {
    const q = said.trim();
    if (!q || busy) return;
    const mine = ++run.current;
    setText(''); setBusy(true);
    setMsgs(m => [...m, { from: 'admin', text: q }]);
    let reply = '';
    try {
      reply = await converse(history.current, q, confirm, () => mine !== run.current);
      if (mine === run.current) setMsgs(m => [...m, { from: 'advisor', text: reply }]);
    } catch (e: any) {
      if (mine === run.current) {
        const s = buildSaccoSnapshot();
        setMsgs(m => [...m, { from: 'error', text: e?.message || 'The advisor could not answer.' }, { from: 'advisor', text: `From your SACCO data:\n${answerLocally(q, s, generateLocalReport(s))}` }]);
        handsRef.current = false; setHands(false);
      }
    }
    if (mine !== run.current) return;
    setBusy(false);
    if (reply && (spoken || handsRef.current)) await speak(reply);
    if (handsRef.current && mine === run.current) start();
  };

  const stop = () => {
    run.current++;
    handsRef.current = false; setHands(false);
    listener.current?.cancel(); listener.current = null;
    answer.current?.(false);
    window.speechSynthesis?.cancel();
    setVoice('off'); setBusy(false);
  };

  const start = async () => {
    window.speechSynthesis?.cancel();
    const mine = ++run.current;
    try {
      listener.current = await listen();
      if (mine !== run.current) { listener.current.cancel(); return; }
      setVoice('listening');
      const wav = await listener.current.result;
      listener.current = null;
      if (mine !== run.current) return;
      if (!wav) { setVoice('off'); handsRef.current = false; setHands(false); return; }
      setVoice('hearing');
      const said = await transcribe(wav);
      if (mine !== run.current) return;
      setVoice('off');
      if (said) await send(said, true);
      else if (handsRef.current) { handsRef.current = false; setHands(false); }
    } catch (e: any) {
      listener.current = null;
      if (mine !== run.current) return;
      setVoice('off'); handsRef.current = false; setHands(false);
      setMsgs(m => [...m, { from: 'error', text: e?.message || 'The microphone did not work.' }]);
    }
  };

  if (!ok) return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3 text-sm text-slate-700 dark:text-slate-200">
      <h4 className="font-extrabold text-slate-900 dark:text-white">Advisor</h4>
      <p>Your questions, your voice and the SACCO records needed to answer are sent to Google Gemini. Members who did not allow it are sent as a number, without name, phone or email. When you speak, say their member number, not their name.</p>
      <button type="button" onClick={() => { localStorage.setItem(okKey, '1'); setOk(true); }} className="px-5 py-2.5 rounded-xl bg-emerald-600 text-white font-bold text-xs">Allow</button>
    </div>
  );

  const icon = 'p-2.5 rounded-xl disabled:opacity-40';
  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl flex flex-col h-[70vh] min-h-[26rem] overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
        <h4 className="text-sm font-extrabold text-slate-900 dark:text-white flex-1">Advisor</h4>
        <button type="button" onClick={() => setAloud(a => !a)} aria-label={aloud ? 'Stop reading answers aloud' : 'Read answers aloud'} className={`${icon} text-slate-500`}>{aloud ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}</button>
        <button type="button" onClick={() => { if (hands) return stop(); handsRef.current = true; setHands(true); if (!busy) start(); }}
          className={`px-3 py-1.5 rounded-full text-[11px] font-bold ${hands ? 'bg-rose-600 text-white' : 'bg-emerald-600 text-white'}`}>{hands ? 'End talk' : 'Talk'}</button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-2">
        {msgs.length === 0 && (
          <div className="flex flex-wrap gap-2">
            {START.map(q => <button key={q} type="button" onClick={() => send(q)} className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200">{q}</button>)}
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`p-3 rounded-2xl text-sm whitespace-pre-wrap break-words ${m.from === 'admin' ? 'bg-emerald-600 text-white ml-10' : m.from === 'error' ? 'text-rose-600 text-xs font-semibold' : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 mr-10'}`}>{m.text}</div>
        ))}
        {busy && !ask && <p className="text-xs text-slate-500">Thinking…</p>}
        {ask && (
          <div className={`p-4 rounded-2xl border-2 space-y-2 ${ask.danger ? 'border-rose-500' : 'border-emerald-500'}`}>
            <p className="text-sm font-extrabold text-slate-900 dark:text-white break-words">{ask.title}</p>
            {ask.lines.map(([k, v], i) => <p key={i} className="text-xs text-slate-600 dark:text-slate-300 break-words"><span className="font-bold">{k}:</span> {v}</p>)}
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={() => answer.current?.(true)} className={`flex-1 py-2.5 rounded-xl text-white text-xs font-bold ${ask.danger ? 'bg-rose-600' : 'bg-emerald-600'}`}>Confirm</button>
              <button type="button" onClick={() => answer.current?.(false)} className="flex-1 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold">Cancel</button>
            </div>
          </div>
        )}
        <div ref={end} />
      </div>

      <form onSubmit={e => { e.preventDefault(); send(text); }} className="flex items-center gap-2 p-3 border-t border-slate-200 dark:border-slate-800">
        {voice === 'listening'
          ? <button type="button" onClick={() => listener.current?.finish()} aria-label="Finish speaking" className={`${icon} bg-rose-600 text-white`}><Square className="w-5 h-5" /></button>
          : <button type="button" disabled={busy || voice !== 'off'} onClick={start} aria-label="Speak" className={`${icon} bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300`}><Mic className="w-5 h-5" /></button>}
        <input value={text} onChange={e => setText(e.target.value)} maxLength={4000} placeholder={voice === 'listening' ? 'Listening…' : voice === 'hearing' ? 'Please wait…' : 'Ask or tell the advisor'} aria-label="Message to the advisor"
          className="flex-1 min-w-0 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500" />
        {busy || voice !== 'off'
          ? <button type="button" onClick={stop} aria-label="Stop" className={`${icon} bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-white`}><X className="w-5 h-5" /></button>
          : <button type="submit" disabled={!text.trim()} aria-label="Send" className={`${icon} bg-emerald-600 text-white`}><Send className="w-5 h-5" /></button>}
      </form>
    </div>
  );
}
