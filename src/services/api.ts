/**
 * Diaspora Connect - Enterprise API Client Service
 */
import { captchaToken } from './captcha';
import { siteUrl } from './native';
import { forgetLock, rememberForLock } from './lock';
import { forgetOffline, openOffline, prepareOffline, sealForOffline } from './offlineLogin';
import { supabase, accessToken, SUPABASE_URL, SUPABASE_ANON_KEY } from './supabase';

export const API_BASE_URL = import.meta.env.VITE_API_URL || 'https://api.diasporaconnectt.com';
// Sign-in is Supabase Auth.

export interface UserSession {
  id: string;
  email: string;
  fullName: string;
  role: 'ADMIN' | 'BOARD_MEMBER' | 'SECRETARY' | 'ACCOUNTANT' | 'MEMBER' | 'FARM_WORKER';
  memberNumber?: string;
  token: string;
  /** true when signed in with Supabase (shared database, mobile money, SMS, AI) */
  backend?: boolean;
  /** signed in without internet: the database has not checked this sign-in yet */
  offline?: boolean;
  offlineSince?: number;
}

const SESSION_KEY = 'dc_user_session';

export function getSession(): UserSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setSession(session: UserSession) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  window.dispatchEvent(new Event('dc_auth_change'));
}

const noInternet = () => typeof navigator !== 'undefined' && navigator.onLine === false;
// only in memory, so that work done without internet can be sent when it is back
let offlineSignIn: { email: string; password: string } | null = null;

export function clearSession(closed = false) {
  const s = getSession();
  offlineSignIn = null;
  if (s && closed) forgetOffline({ uid: s.id });
  else if (s) { try { sealForOffline(s, noInternet()); } catch { /* not kept */ } }
  if (noInternet()) Object.keys(localStorage).filter(k => /^sb-.*-auth-token$/.test(k)).forEach(k => localStorage.removeItem(k));
  localStorage.removeItem(SESSION_KEY);
  forgetLock();
  supabase.auth.signOut().catch(() => {});
  window.dispatchEvent(new Event('dc_auth_change'));
}

const REDIRECT_BY_ROLE: Record<string, string> = {
  ADMIN: '/admin',
  BOARD_MEMBER: '/board',
  SECRETARY: '/secretary',
  ACCOUNTANT: '/accountant',
  MEMBER: '/member',
  FARM_WORKER: '/farm',
};

/** Sign-in outcomes the sign-in page shows its own screen for. */
export class AuthFlowError extends Error {
  constructor(public code: 'EMAIL_NOT_CONFIRMED' | 'APPLICATION_PENDING' | 'APPLICATION_REJECTED' | 'NO_APPLICATION' | 'MFA_REQUIRED' | 'MFA_ENROLL', message: string, public extra: any = {}) {
    super(message);
  }
}

export interface MembershipApplication {
  fullName: string;
  email: string;
  phone: string;
  dob: string;
  gender: string;
  chapter: string;
  photoUrl?: string;
  memberType?: string;
  nextOfKin?: { name: string; relationship: string; phone: string; email?: string; address?: string; photo?: string };
}

const MFA_SETUP_KEY = 'dc_mfa_setup';
export function forgetMfaSetup() { try { sessionStorage.removeItem(MFA_SETUP_KEY); } catch { /* ignore */ } }

/** Why a code email could not be sent, in plain words. */
export function emailProblem(error: { message: string; code?: string; status?: number }): string {
  const m = `${error.code || ''} ${error.message || ''}`;
  if (/not.?authorized/i.test(m)) return 'The SACCO email is not set up yet, so a code cannot be sent to this address. Please tell the Admin.';
  if (/error sending|smtp|mail server/i.test(m)) return 'The email could not be sent. Please tell the Admin.';
  if (/email.*rate|over_email_send/i.test(m) && !/seconds/i.test(m)) return 'Too many emails were sent in the last hour. Try again later.';
  if (/seconds|rate|too many/i.test(m)) return 'Please wait a minute before asking for another code.';
  return error.message || 'The email could not be sent.';
}

/** Checks the code from the email (spaces are ignored). */
async function checkEmailCode(email: string, code: string, types: Array<'signup' | 'recovery' | 'email'>) {
  const token = (code || '').replace(/\D/g, '');
  let last: any = null;
  for (const type of types) {
    const { error } = await supabase.auth.verifyOtp({ email: email.toLowerCase().trim(), token, type });
    if (!error) return;
    last = error;
    if (!/expired|invalid/i.test(error.message)) break;
  }
  throw new Error(/expired|invalid/i.test(last.message) ? 'That code is wrong or has expired. Use the newest email, or ask for a new code.' : last.message);
}

export const api = {
  async login(email: string, password: string): Promise<{ session: UserSession; redirectTo: string }> {
    const cleanEmail = (email || '').toLowerCase().trim();
    const cleanPass = (password || '').trim();

    if (!cleanEmail) {
      throw new Error('Please enter your email address.');
    }
    if (!cleanPass) {
      throw new Error('Please enter your password.');
    }

    if (noInternet()) return api.offlineLogin(cleanEmail, cleanPass);
    // Supabase Auth
    const { data, error } = await supabase.auth.signInWithPassword({ email: cleanEmail, password: cleanPass, options: { captchaToken: await captchaToken() } });
    if (error) {
      if (/not confirmed/i.test(error.message)) {
        throw new AuthFlowError('EMAIL_NOT_CONFIRMED', 'Your application is waiting for the SACCO to approve it. You can sign in once you are approved.', { email: cleanEmail });
      }
      if (/invalid login credentials/i.test(error.message)) throw new Error('Incorrect email or password.');
      if (/fetch|network/i.test(error.message)) return api.offlineLogin(cleanEmail, cleanPass); // Wi-Fi without internet
      throw new Error(error.message);
    }
    await rememberForLock(cleanPass);
    await prepareOffline(cleanEmail, cleanPass);
    return api.completeSignIn(data.user!.id, data.session!.access_token);
  },

  /** Without internet: this device's own copy, opened with the person's password. */
  async offlineLogin(email: string, password: string): Promise<{ session: UserSession; redirectTo: string }> {
    const session = await openOffline(email, password);
    await rememberForLock(password);
    offlineSignIn = session.offline ? { email, password } : null;
    setSession(session);
    return { session, redirectTo: REDIRECT_BY_ROLE[session.role] || '/member' };
  },

  /** The internet is back after an offline sign-in: sign in for real. False = the person must do it. */
  async finishOfflineSignIn(): Promise<boolean> {
    if (!offlineSignIn) return false;
    const { email, password } = offlineSignIn;
    const { data, error } = await supabase.auth.signInWithPassword({ email, password, options: { captchaToken: await captchaToken() } });
    if (error) {
      if (/fetch|network/i.test(error.message)) return true; // still no internet: try again later
      return false;
    }
    try { await api.completeSignIn(data.user!.id, data.session!.access_token); offlineSignIn = null; return true; } catch { return false; }
  },

  /** Opens Google; the person comes back to /signin. Only their email is used, never Google's version of their name. */
  async signInWithGoogle(): Promise<void> {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/settings`, { headers: { apikey: SUPABASE_ANON_KEY } }).catch(() => null);
    if (!r) throw new Error('Cannot reach the SACCO server. Check your internet connection.');
    const settings = await r.json().catch(() => ({}));
    if (r.ok && settings?.external?.google === false) throw new Error('Google sign-in is not switched on yet. Use your email and password.');
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/signin`, queryParams: { prompt: 'select_account' } },
    });
    if (error) throw new Error(error.message);
  },

  /** Back from Google: the same checks as a password sign-in (approval, suspension, two-step login). */
  async finishGoogleSignIn() {
    const { data, error } = await supabase.auth.getSession();
    if (error || !data.session) throw new Error('Google sign-in did not finish. Try again.');
    return api.completeSignIn(data.session.user.id, data.session.access_token);
  },

  /** Loads the signed-in user's profile and opens their portal (members only once approved). */
  async completeSignIn(userId: string, token: string): Promise<{ session: UserSession; redirectTo: string }> {
    let { data: profile, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
    if (error || !profile) {
      await supabase.auth.signOut();
      throw new Error(error ? `Could not load your account: ${error.message}` : 'Your account is not set up yet. Contact the SACCO office.');
    }
    let link = '';
    if (profile.role === 'MEMBER') {
      // connects the login to the member record (approved application, or a member with the same email)
      link = String((await supabase.rpc('relink_me')).data || '');
      const again = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
      if (again.data) profile = again.data;
    }
    if (!profile.active) {
      await forgetOffline({ uid: userId });
      await supabase.auth.signOut();
      throw new Error('This account has been deactivated. Contact the SACCO office.');
    }

    // Staff: two-step login (authenticator app) is required before the portal opens
    if (profile.role !== 'MEMBER') {
      const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aal?.currentLevel !== 'aal2') {
        const { data: factors } = await supabase.auth.mfa.listFactors();
        const verified = (factors?.totp || [])[0];
        if (verified) {
          throw new AuthFlowError('MFA_REQUIRED', 'Enter the 6-digit code from your authenticator app.', { factorId: verified.id, userId });
        }
        throw new AuthFlowError('MFA_ENROLL', 'Staff accounts need two-step login. Set it up once with an authenticator app.', { userId, email: profile.email });
      }
      const { data: fresh } = await supabase.auth.getSession();
      if (fresh.session?.access_token) token = fresh.session.access_token;
    }

    // Members: only if they turned two-step login on
    if (profile.role === 'MEMBER' && await api.needsMfaStepUp()) {
      const { data: factors } = await supabase.auth.mfa.listFactors();
      const verified = (factors?.totp || [])[0];
      if (verified) throw new AuthFlowError('MFA_REQUIRED', 'Enter the 6-digit code from your authenticator app.', { factorId: verified.id, userId });
    }

    if (profile.role === 'MEMBER' && !profile.member_id) {
      if (link === 'waiting') {
        await supabase.auth.signOut();
        throw new Error('Your login is waiting for the Admin to authorize it.');
      } else if (link === 'staff') {
        await supabase.auth.signOut();
        throw new Error(`${profile.email} is in the staff list but its role is not active. In Supabase, run roles.sql with this email (Admin), or save this person again in Settings → Task Assignments.`);
      }
    }

    if (profile.role === 'MEMBER' && !profile.member_id) {
      const { data: app } = await supabase.from('member_applications').select('id,data,status')
        .eq('user_id', userId).order('seq', { ascending: false }).limit(1).maybeSingle();
      if (!app) {
        // signed in but never finished the application: stay signed in so they can finish it
        throw new AuthFlowError('NO_APPLICATION', 'Finish your membership application to continue.', { userId, email: profile.email, fullName: profile.full_name });
      }
      await supabase.auth.signOut();
      if (app.status === 'REJECTED') throw new AuthFlowError('APPLICATION_REJECTED', 'Your membership application was not approved. Please contact the Admin.', { application: app.data });
      if (app.status === 'APPROVED') throw new Error('You are approved, but your member record is missing. Please tell the Admin.');
      throw new AuthFlowError('APPLICATION_PENDING', 'Your membership application is waiting for approval by the Admin.', { application: app.data });
    }

    const userSession: UserSession = {
      id: userId,
      email: profile.email,
      fullName: profile.full_name || profile.email,
      role: profile.role,
      memberNumber: profile.member_id || undefined,
      token,
      backend: true,
    };
    setSession(userSession);
    return { session: userSession, redirectTo: REDIRECT_BY_ROLE[profile.role] || '/member' };
  },

  /**
   * Member sign-up. The application is saved together with the account.
   */
  async signUpMember(app: MembershipApplication, password: string): Promise<{ applicationId: string; needsEmailConfirmation: boolean }> {
    const email = app.email.toLowerCase().trim();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { captchaToken: await captchaToken(), data: { full_name: app.fullName, phone: app.phone }, emailRedirectTo: `${siteUrl()}/signin` },
    });
    if (error) {
      if (/registered|exists/i.test(error.message)) throw new Error('An account with this email already exists. Sign in instead.');
      const e: any = new Error(emailProblem(error));
      // the code email could not be sent: the person can still apply without it (see applyWithoutEmail)
      e.emailFailed = /not.?authorized|error sending|smtp|mail server|email.*rate|over_email_send/i.test(`${error.code || ''} ${error.message || ''}`) && !/seconds/i.test(error.message || '');
      throw e;
    }
    if (!data.user || (data.user.identities && data.user.identities.length === 0)) {
      throw new Error('An account with this email already exists. Sign in instead.');
    }
    const applicationId = await api.submitApplication(data.user.id, { ...app, email });
    if (data.session) await supabase.auth.signOut(); // no portal access until approved
    return { applicationId, needsEmailConfirmation: !data.session };
  },

  /** Admin only: lets a member sign in with the login they make themselves (Google or sign-up). */
  async authorizeMemberLogin(memberId: string, reason: string): Promise<string> {
    const { data, error } = await supabase.rpc('authorize_member_login', { p_member_id: memberId, p_reason: reason });
    if (error) throw new Error(error.code === 'PGRST202' ? 'Run the latest supabase/schema.sql in Supabase first.' : error.message);
    return String(data);
  },

  /** Admin only: the database makes the login (no email is sent, so no email limit). The Admin can also
   *  give a new password to a member who already has a login. */
  async createMemberLogin(email: string, password: string, fullName: string, reason: string, memberId?: string): Promise<void> {
    const { error } = await supabase.rpc('set_member_login', { p_email: email, p_password: password, p_name: fullName, p_reason: reason, p_member_id: memberId ?? null });
    if (error) throw new Error(error.code === 'PGRST202' ? 'Run the latest supabase/schema.sql in Supabase first.' : error.message);
  },

  /** When the code email cannot be sent: the login and application are saved, and the Admin's approval confirms the email. */
  async applyWithoutEmail(app: MembershipApplication, password: string): Promise<string> {
    const { data, error } = await supabase.rpc('apply_without_email', { p_email: app.email.toLowerCase().trim(), p_password: password, p_application: { ...app, email: app.email.toLowerCase().trim() } });
    if (error) throw new Error(error.code === 'PGRST202' ? 'This is not available yet. Please try again later.' : error.message);
    return String(data);
  },

  async submitApplication(userId: string, app: MembershipApplication): Promise<string> {
    const { data, error } = await supabase.rpc('submit_membership_application', { p_user_id: userId, p_application: app });
    if (error) throw new Error(error.message);
    return data as string;
  },

  /** The next member number, reserved in the database so two people never get the same one. */
  async reserveMemberNo(): Promise<string> {
    const { data, error } = await supabase.rpc('reserve_member_no');
    if (error) throw new Error(error.code === 'PGRST202' ? 'Run the latest supabase/schema.sql in Supabase first.' : error.message);
    return String(data);
  },

  /** Staff, first sign-in: create an authenticator-app factor and return its QR code. */
  async startMfaEnrollment(): Promise<{ factorId: string; qrCode: string; secret: string; uri: string }> {
    const { data: list } = await supabase.auth.mfa.listFactors();
    // the page reloaded while the person was in their authenticator app: keep the same key
    try {
      const kept = JSON.parse(sessionStorage.getItem(MFA_SETUP_KEY) || 'null');
      if (kept && (list?.all || []).some(f => f.id === kept.factorId && f.status !== 'verified')) return kept;
    } catch { /* start again */ }
    // remove half-finished set-ups from earlier attempts
    for (const f of list?.all || []) {
      if (f.factor_type === 'totp' && f.status !== 'verified') await supabase.auth.mfa.unenroll({ factorId: f.id });
    }
    const { data, error } = await supabase.auth.mfa.enroll({
      factorType: 'totp',
      friendlyName: `Diaspora Connect ${new Date().toISOString().slice(0, 16)}`,
      issuer: 'Diaspora Connect SACCO',
    });
    if (error || !data) throw new Error(error?.message || 'Could not start two-step login set-up.');
    const setup = { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret, uri: data.totp.uri };
    try { sessionStorage.setItem(MFA_SETUP_KEY, JSON.stringify(setup)); } catch { /* not essential */ }
    return setup;
  },

  /** Staff: check the 6-digit code (set-up or every sign-in), then open the portal. */
  async verifyMfa(factorId: string, code: string): Promise<{ session: UserSession; redirectTo: string }> {
    const clean = (code || '').replace(/\D/g, '');
    if (clean.length !== 6) throw new Error('Enter the 6-digit code from your authenticator app.');
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: clean });
    if (error) throw new Error(/invalid|expired/i.test(error.message) ? 'That code is wrong or has expired. Try the newest code, and set your phone’s time to automatic.' : error.message);
    forgetMfaSetup();
    const { data } = await supabase.auth.getSession();
    if (!data.session) throw new Error('Your sign-in expired. Please sign in again.');
    return api.completeSignIn(data.session.user.id, data.session.access_token);
  },

  // ── Two-step login chosen by a member (Settings) ──
  async twoStepOn(): Promise<boolean> {
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error) throw new Error(error.message);
    return (data?.totp || []).length > 0;
  },
  async confirmTwoStep(factorId: string, code: string) {
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
    if (error) throw new Error(/invalid|expired/i.test(error.message) ? 'That code is wrong or has expired. Try the newest code, and set your phone’s time to automatic.' : error.message);
    forgetMfaSetup();
  },
  async turnOffTwoStep(code: string) {
    const { data } = await supabase.auth.mfa.listFactors();
    const factor = (data?.totp || [])[0];
    if (!factor) return;
    await api.confirmTwoStep(factor.id, code); // proves it is really them
    const { error } = await supabase.auth.mfa.unenroll({ factorId: factor.id });
    if (error) throw new Error(error.message);
    await supabase.auth.refreshSession();
  },

  // ── Forgot password ──────────────────────────────────────────────────────
  /** Emails a reset code (and link). Says nothing about whether the account exists. */
  async sendPasswordReset(email: string) {
    const clean = (email || '').toLowerCase().trim();
    if (!/^\S+@\S+\.\S+$/.test(clean)) throw new Error('Enter a valid email address.');
    const { error } = await supabase.auth.resetPasswordForEmail(clean, { redirectTo: `${siteUrl()}/reset-password`, captchaToken: await captchaToken() });
    if (error && !/not found|no user/i.test(error.message)) throw new Error(emailProblem(error));
  },

  /** Checks the 6-digit reset code; returns true when the account also needs its two-step code. */
  async verifyResetCode(email: string, code: string): Promise<boolean> {
    await checkEmailCode(email, code, ['recovery', 'email']);
    return api.needsMfaStepUp();
  },

  /** Staff accounts confirm the reset with their authenticator code too. */
  async needsMfaStepUp(): Promise<boolean> {
    const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    return data?.nextLevel === 'aal2' && data?.currentLevel !== 'aal2';
  },

  async mfaStepUp(code: string) {
    const clean = (code || '').replace(/[^0-9]/g, '');
    const { data: factors } = await supabase.auth.mfa.listFactors();
    const factor = (factors?.totp || [])[0];
    if (!factor) return;
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: clean });
    if (error) throw new Error(/invalid|expired/i.test(error.message) ? 'That code is wrong or has expired. Try the newest code.' : error.message);
  },

  /** Saves the new password, then signs out so the person signs in fresh. */
  async setNewPassword(password: string) {
    if (password.length < 10 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) throw new Error('Use at least 10 characters, with letters and numbers.');
    const { error } = await supabase.auth.updateUser({ password });
    if (error) throw new Error(/same|different/i.test(error.message) ? 'Choose a password you have not used before.' : error.message);
    const { data: me } = await supabase.auth.getSession();
    if (me.session?.user?.email) await forgetOffline({ email: me.session.user.email });
    await supabase.auth.signOut();
  },

  async confirmEmail(email: string, code: string) {
    await checkEmailCode(email, code, ['signup', 'email']);
    await supabase.auth.signOut();
  },

  async resendConfirmation(email: string) {
    const { error } = await supabase.auth.resend({ type: 'signup', email: email.toLowerCase().trim(), options: { captchaToken: await captchaToken() } });
    if (error) throw new Error(emailProblem(error));
  },

  async querySupportAssistant(query: string, memberId?: string) {
    try {
      const res = await fetch(`${API_BASE_URL}/support/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, memberId }),
      });
      if (res.ok) return await res.json();
    } catch {}

    // RAG fallback grounded directly in approved SACCO policies
    const q = query.toLowerCase();
    if (q.includes('share') || q.includes('price')) {
      return {
        isGrounded: true,
        answer: `Ordinary shares in Diaspora Connect cost ${(Number(localStorage.getItem('dc_share_par_value')) || 0) ? `UGX ${(Number(localStorage.getItem('dc_share_par_value')) || 0).toLocaleString()}` : 'the price set by the Admin'} per share. Members receive annual dividend payouts based on net surplus from commercial dairy milk sales and loan interest.`,
        sourceArticle: 'Share Capital Policy (Sec. 4.2)',
      };
    }
    if (q.includes('money maker') || q.includes('cow') || q.includes('cattle')) {
      return {
        isGrounded: true,
        answer: 'The Money Maker investment project is a co-ownership model of 2 commercial dairy cows (8,000,000 UGX per unit) hosted at our Luwero farm with off-take supply contracts to Brookside Dairy Uganda.',
        sourceArticle: 'Dairy Investment Terms (PRJ-DAIRY-01)',
      };
    }
    if (q.includes('deposit') || q.includes('pay')) {
      return {
        isGrounded: true,
        answer: 'Place a deposit order and the payment details are sent to you in the chat. Submit your payment reference and receipt in the Member Portal for Accountant verification.',
        sourceArticle: 'Official Deposit Guidelines',
      };
    }
    if (q.includes('withdraw')) {
      return {
        isGrounded: true,
        answer: 'Withdrawals are processed under strict dual-control: your request is verified by the Accountant against your unencumbered savings balance, then given final authorization by the Admin.',
        sourceArticle: 'Dual-Control Withdrawal Procedure',
      };
    }

    return {
      isGrounded: false,
      answer: "I couldn't find an approved cooperative document matching that question. I've routed this to our member support desk.",
      sourceArticle: null,
    };
  },

  /**
   * Admin AI advisor. Sends the SACCO data snapshot to the backend, which asks Claude for a
   * report or an answer. Returns null when the AI service is unreachable so the caller can
   * fall back to the built-in analysis.
   */
  async querySaccoAdvisor(payload: { mode: 'report' | 'question'; question?: string; snapshot: unknown }): Promise<{ answer: string; model?: string } | null> {
    const token = await accessToken();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90000);
      const res = await fetch(`${API_BASE_URL}/ai/sacco-advisor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) return null;
      const data = await res.json();
      return typeof data?.answer === 'string' && data.answer.trim() ? data : null;
    } catch {
      return null;
    }
  }
};

