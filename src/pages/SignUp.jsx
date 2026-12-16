import React, { useEffect, useState } from 'react';
import { useNavigate, useParams, useLocation, Link } from 'react-router-dom';
import { api } from '../services/api';
import { supabase } from '../services/supabase';
import PasswordInput from '../components/PasswordInput';
import GoogleButton from '../components/GoogleButton';
import OtherSelect from '../components/OtherSelect';
import { EMPTY_KIN, KinFields, kinProblem, PhotoPicker } from '../components/members/NextOfKin';
import { ArrowLeft, CheckCircle2, Clock } from 'lucide-react';

// One step per page: /signup/details → kin → password → done (no email code: the Admin's approval is the check)
const STEPS = [
  { slug: 'details',  title: 'About you',         sub: 'Your basic details.' },
  { slug: 'kin',      title: 'Next of kin',       sub: 'Who we contact for you.' },
  { slug: 'password', title: 'Create a password', sub: 'At least 10 characters, with letters and numbers.' },
];

const inputCls = 'w-full px-4 py-3.5 rounded-2xl text-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500';
const labelCls = 'block text-xs font-bold text-slate-500 dark:text-slate-400 mb-1.5';

export default function SignUp() {
  const navigate = useNavigate();
  const location = useLocation();
  const { step = 'details' } = useParams();

  // signed in but application not finished (sent here from the sign-in page)
  const [complete] = useState(() => location.state?.complete ? location.state : null);
  const steps = complete ? STEPS.filter(s => s.slug !== 'password') : STEPS;

  const [f, setF] = useState({
    firstName: '', lastName: '', email: complete?.email || '', phone: '', dob: '', gender: '', chapter: 'UK Diaspora Chapter', photoUrl: '',
    password: '', confirm: '', kin: EMPTY_KIN, agree: false,
  });
  const set = (k) => (e) => setF(p => ({ ...p, [k]: e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e }));
  const [appId, setAppId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const index = steps.findIndex(s => s.slug === step);
  const current = steps[index];

  // a page opened directly (or after a reload) starts again from the first step
  useEffect(() => {
    setError('');
    window.scrollTo(0, 0);
    if (index < 0 && step !== 'done') navigate('/signup/details', { replace: true });
    if (index > 0 && !f.firstName) navigate('/signup/details', { replace: true });
    if (step === 'done' && !f.email) navigate('/signup/details', { replace: true });
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  const problem = (slug) => {
    if (slug === 'details') {
      if (!f.firstName.trim() || !f.lastName.trim() || !f.email.trim() || !f.phone.trim() || !f.dob || !f.gender || !f.chapter.trim()) return 'Fill in every field.';
      if (![f.firstName, f.lastName].every(n => /^\p{L}[\p{L}\p{M} .'’-]+$/u.test(n.trim()))) return 'Type your real names, as on your ID.';
      if (!/^\S+@\S+\.\S+$/.test(f.email.trim())) return 'Enter a valid email address.';
      if (!((Date.now() - new Date(f.dob).getTime()) / (365.25 * 86400000) >= 18)) return 'Members must be 18 or older.';
    }
    if (slug === 'kin') return kinProblem(f.kin, true);
    if (slug === 'password') {
      if (f.password.length < 10 || !/[A-Za-z]/.test(f.password) || !/[0-9]/.test(f.password)) return 'Use at least 10 characters, with letters and numbers.';
      if (f.password !== f.confirm) return 'The passwords do not match.';
    }
    return '';
  };

  const application = () => ({
    fullName: `${f.firstName} ${f.lastName}`.replace(/\s+/g, ' ').trim(), email: f.email.trim().toLowerCase(), phone: f.phone.trim(), dob: f.dob, gender: f.gender, chapter: f.chapter.trim(), photoUrl: f.photoUrl, nextOfKin: f.kin,
  });

  const next = async (e) => {
    e.preventDefault();
    setError('');
    const p = problem(step);
    if (p) return setError(p);
    const last = index === steps.length - 1;
    if (last && !f.agree) return setError('Agree to the privacy policy first.');
    if (!last) return navigate(`/signup/${steps[index + 1].slug}`);

    for (const s of steps) { const q = problem(s.slug); if (q) { navigate(`/signup/${s.slug}`); return setError(q); } }
    setBusy(true);
    try {
      if (complete) {
        const id = await api.submitApplication(complete.userId, application());
        await supabase.auth.signOut();
        setAppId(id);
        navigate('/signup/done');
      } else {
        // no email code for now: the login is made with the application, and the Admin's approval confirms it
        const id = await api.applyWithoutEmail(application(), f.password);
        setAppId(id);
        setF(p => ({ ...p, password: '', confirm: '' }));
        navigate('/signup/done');
      }
    } catch (err) {
      setError(err?.message || 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const field = (label, k, props = {}) => (
    <div className={props.wide ? 'sm:col-span-2' : ''}>
      <label className={labelCls}>{label}</label>
      {props.type === 'password'
        ? <PasswordInput value={f[k]} onChange={set(k)} className={inputCls} {...props} />
        : <input value={f[k]} onChange={set(k)} className={inputCls} {...props} wide={undefined} />}
    </div>
  );
  const select = (label, k, options) => (
    <div>
      <label className={labelCls}>{label}</label>
      <select value={f[k]} onChange={set(k)} className={inputCls}>
        {options.map(o => <option key={o} value={o === 'Select' ? '' : o}>{o}</option>)}
      </select>
    </div>
  );
  const total = steps.length;
  const progress = step === 'done' ? 100 : Math.round(((index + 1) / total) * 100);
  const btn = 'w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.99] text-white font-extrabold text-sm transition disabled:opacity-60';

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white">
      {/* top bar */}
      <header className="px-5 pt-5 pb-3 max-w-xl w-full mx-auto">
        <div className="flex items-center justify-between">
          {index > 0 && step !== 'done'
            ? <button onClick={() => navigate(-1)} className="p-2 -ml-2 rounded-xl text-slate-500 hover:text-slate-900 dark:hover:text-white" aria-label="Back"><ArrowLeft className="w-5 h-5" /></button>
            : <Link to="/signin" className="p-2 -ml-2 rounded-xl text-slate-500 hover:text-slate-900 dark:hover:text-white" aria-label="Back to sign in"><ArrowLeft className="w-5 h-5" /></Link>}
          <img src="/images/logo.jpg" alt="Diaspora Connect" className="w-9 h-9 rounded-xl object-cover" />
          <span className="text-xs font-bold text-slate-400 w-9 text-right">{current ? `${index + 1}/${total}` : ''}</span>
        </div>
        <div className="mt-4 h-1 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
          <div className="h-full bg-emerald-500 transition-all duration-500" style={{ width: `${progress}%` }} />
        </div>
      </header>

      <main key={step} className="dc-step-in flex-1 flex flex-col px-5 pb-8 max-w-xl w-full mx-auto">
        {current && (
          <form onSubmit={next} className="flex-1 flex flex-col">
            <div className="pt-6 pb-6">
              <h1 className="text-3xl font-black tracking-tight">{current.title}</h1>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">{current.sub}</p>
              {complete && (
                <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                  <strong className="text-slate-700 dark:text-slate-200">{f.email}</strong> is not linked to a member.{' '}
                  <button type="button" onClick={async () => { await supabase.auth.signOut(); navigate('/signin'); }} className="font-bold text-emerald-600 dark:text-emerald-400">Use another account</button>
                </p>
              )}
            </div>

            <div className="flex-1 space-y-4">
              {step === 'details' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2"><PhotoPicker value={f.photoUrl} onChange={set('photoUrl')} /></div>
                  {field('First name (as on your ID)', 'firstName', { autoComplete: 'off' })}
                  {field('Other names (as on your ID)', 'lastName', { autoComplete: 'off' })}
                  {field('Email', 'email', { type: 'email', autoComplete: 'email', disabled: !!complete })}
                  {field('Phone', 'phone', { type: 'tel', autoComplete: 'tel' })}
                  {field('Date of birth', 'dob', { type: 'date' })}
                  {select('Gender', 'gender', ['Select', 'Female', 'Male'])}
                  <div>
                    <label className={labelCls}>Chapter</label>
                    <OtherSelect value={f.chapter} onChange={set('chapter')} options={['UK Diaspora Chapter', 'USA Diaspora Chapter', 'Europe Diaspora Chapter', 'Middle East Diaspora Chapter', 'Uganda (Home) Chapter']} placeholder="Type your chapter" className={inputCls} />
                  </div>
                </div>
              )}

              {step === 'kin' && <KinFields value={f.kin} onChange={set('kin')} required className={inputCls} />}

              {step === 'password' && (
                <div className="grid grid-cols-1 gap-4">
                  {field('Password', 'password', { type: 'password', autoComplete: 'new-password' })}
                  {field('Confirm password', 'confirm', { type: 'password', autoComplete: 'new-password' })}
                </div>
              )}
            </div>

            {index === total - 1 && (
              <label className="mt-5 flex items-start gap-3 text-sm text-slate-600 dark:text-slate-300">
                <input type="checkbox" checked={f.agree} onChange={set('agree')} className="mt-1 w-4 h-4 accent-emerald-600" />
                <span>I agree to the <a href="https://diasporaconnectt.com/privacy.html" target="_blank" rel="noopener noreferrer" className="font-bold text-emerald-600 dark:text-emerald-400">privacy policy</a>.</span>
              </label>
            )}
            {error && <p className="mt-5 text-sm font-semibold text-rose-600 dark:text-rose-400">{error}</p>}
            <div className="pt-6">
              <button type="submit" disabled={busy} className={btn}>
                {busy ? 'Please wait…' : index === total - 1 ? 'Submit' : 'Continue'}
              </button>
              {index === 0 && !complete && <GoogleButton onError={setError} className="mt-3 py-3.5 rounded-2xl" />}
              {index === 0 && (
                <p className="text-center text-sm text-slate-500 mt-4">
                  Have an account? <Link to="/signin" className="font-bold text-emerald-600 dark:text-emerald-400">Sign in</Link>
                </p>
              )}
            </div>
          </form>
        )}

        {step === 'done' && (
          <div className="flex-1 flex flex-col">
            <div className="flex-1 flex flex-col items-center justify-center text-center">
              <div className="w-16 h-16 rounded-3xl bg-emerald-500/15 flex items-center justify-center mb-5">
                <CheckCircle2 className="w-9 h-9 text-emerald-600" />
              </div>
              <h1 className="text-3xl font-black tracking-tight">Application sent</h1>
              {appId && <p className="text-sm font-mono text-slate-500 mt-2">{appId}</p>}
              <div className="mt-8 w-full max-w-sm space-y-2 text-left">
                {[['Details', true], ['Admin approval', false]].map(([label, done]) => (
                  <div key={label} className="flex items-center gap-3 p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-sm">
                    {done ? <CheckCircle2 className="w-5 h-5 text-emerald-600" /> : <Clock className="w-5 h-5 text-amber-500" />}
                    <span className="font-semibold">{label}</span>
                  </div>
                ))}
              </div>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-6">The SACCO will check your details. Once you are approved, sign in with your email and password.</p>
            </div>
            <div className="pt-6"><Link to="/signin" className={`${btn} block text-center`}>Back to sign in</Link></div>
          </div>
        )}
      </main>
    </div>
  );
}
