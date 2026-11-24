// Makes every Supabase email come from "Diaspora Connect", with the 6-digit code in it,
// and turns on the authenticator app. Run it on your own computer, in the project folder:
//
//   node supabase/setup-email.mjs                      set everything up
//   node supabase/setup-email.mjs --check              only show the current settings
//   node supabase/setup-email.mjs --test you@mail.com  send yourself a password-reset code
//
// It asks for two keys. They are used once and never saved:
//   1. Supabase access token  https://supabase.com/dashboard/account/tokens  (starts with sbp_)
//   2. Resend API key         https://resend.com/api-keys                    (starts with re_)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';

const REF = 'cbohtkesgaxuixbdsucw';
const SITE = 'https://diasporaconnectt.com';
const SENDER_NAME = 'Diaspora Connect';
const SENDER_EMAIL = 'no-reply@diasporaconnectt.com';
const here = path.dirname(fileURLToPath(import.meta.url));
const API = `https://api.supabase.com/v1/projects/${REF}/config/auth`;

class Stop extends Error {}
const stop = (msg) => { throw new Stop(msg); };

// Typed keys are not shown on the screen
function ask(question) {
  if (!process.stdin.isTTY) stop('Run this in a normal terminal so you can type the keys.');
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let hide = false;
    const write = rl._writeToOutput?.bind(rl);
    rl._writeToOutput = (s) => { if (!hide) write ? write(s) : process.stdout.write(s); };
    rl.question(question, (a) => { rl.close(); process.stdout.write('\n'); resolve(a.trim()); });
    hide = true;
  });
}

function askPlain(question) {
  if (!process.stdin.isTTY) stop('Run this in a normal terminal.');
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (a) => { rl.close(); resolve(a.trim()); });
  });
}

async function call(token, method, body) {
  const r = await fetch(API, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
    .catch(() => stop('Could not reach Supabase. Check your internet.'));
  if (r.status === 401) stop('Supabase did not accept the access token.');
  if (r.status === 403) stop('This access token has no permission for this project.');
  const data = await r.json().catch(() => ({}));
  if (!r.ok) stop(`Supabase refused: ${JSON.stringify(data.message || data)}`);
  return data;
}

/** The message without the instructions comment at the top. */
export const template = (name) => {
  const html = fs.readFileSync(path.join(here, 'email-templates', name), 'utf8').replace(/^\s*<!--[\s\S]*?-->\s*/, '');
  if (!html.includes('{{ .Token }}')) stop(`${name} has no {{ .Token }}.`);
  return html;
};

/** Keeps the addresses already allowed and adds the app's own. */
export const mergeUrls = (current) => [...new Set([...(current || '').split(',').map((s) => s.trim()).filter(Boolean),
  `${SITE}/signin`, `${SITE}/reset-password`, 'http://localhost:3000/**'])].join(',');

export function settings(current, resendKey) {
  return {
    smtp_host: 'smtp.resend.com', smtp_port: '465', smtp_user: 'resend', smtp_pass: resendKey,
    smtp_admin_email: SENDER_EMAIL, smtp_sender_name: SENDER_NAME, smtp_max_frequency: 60,
    mailer_autoconfirm: false, mailer_otp_length: 6, mailer_otp_exp: 3600,
    mailer_subjects_confirmation: 'Your Diaspora Connect code: {{ .Token }}',
    mailer_templates_confirmation_content: template('confirm-signup.html'),
    mailer_subjects_recovery: 'Your Diaspora Connect reset code: {{ .Token }}',
    mailer_templates_recovery_content: template('reset-password.html'),
    password_min_length: 10,
    mfa_totp_enroll_enabled: true, mfa_totp_verify_enabled: true,
    uri_allow_list: mergeUrls(current.uri_allow_list),
    ...(/localhost|127\.0\.0\.1/.test(current.site_url || 'localhost') ? { site_url: SITE } : {}),
    ...((current.rate_limit_email_sent || 0) < 100 ? { rate_limit_email_sent: 100 } : {}),
  };
}

function report(c) {
  const row = (label, ok, value) => console.log(`${ok ? '✓' : '✗'} ${label.padEnd(26)} ${value}`);
  console.log('');
  row('Sender', c.smtp_sender_name === SENDER_NAME && !!c.smtp_host, c.smtp_host ? `${c.smtp_sender_name} <${c.smtp_admin_email}>` : 'Supabase Auth (built-in mailer)');
  row('Mail server', !!c.smtp_host, c.smtp_host || 'none');
  row('Sign-up code in email', (c.mailer_templates_confirmation_content || '').includes('.Token'), c.mailer_subjects_confirmation || '');
  row('Reset code in email', (c.mailer_templates_recovery_content || '').includes('.Token'), c.mailer_subjects_recovery || '');
  row('Code length', c.mailer_otp_length === 6, String(c.mailer_otp_length));
  row('Email must be confirmed', c.mailer_autoconfirm === false, c.mailer_autoconfirm === false ? 'on' : 'off');
  row('Authenticator app', !!(c.mfa_totp_enroll_enabled && c.mfa_totp_verify_enabled), c.mfa_totp_enroll_enabled ? 'on' : 'off');
  row('Emails per hour', (c.rate_limit_email_sent || 0) >= 100, String(c.rate_limit_email_sent));
  row('Website address', !/localhost/.test(c.site_url || 'localhost'), c.site_url);
  console.log('');
}

/** Sends one real email through Resend first, so a wrong key or unverified domain is found before anything changes. */
async function checkResend(key) {
  const to = await askPlain('Your own email, for a trial message: ');
  if (!/^\S+@\S+\.\S+$/.test(to)) stop('That is not an email address.');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: `${SENDER_NAME} <${SENDER_EMAIL}>`, to, subject: 'Diaspora Connect email works', text: 'The sign-up and password codes will now come from Diaspora Connect.' }),
  }).catch(() => stop('Could not reach Resend. Check your internet.'));
  const d = await r.json().catch(() => ({}));
  if (r.ok) return console.log(`✓ Trial message sent to ${to}.`);
  if (r.status === 401 || /api key/i.test(d.message || '')) stop('Resend did not accept the API key. Make a new one at resend.com/api-keys.');
  if (/not verified|domain/i.test(d.message || '')) stop(`Resend: ${d.message}\n  Open resend.com/domains, choose diasporaconnectt.com and press Verify. It must say "Verified".`);
  stop(`Resend refused: ${d.message || r.status}`);
}

async function testEmail(email) {
  if (!/^\S+@\S+\.\S+$/.test(email || '')) stop('Write the email too:  node supabase/setup-email.mjs --test you@mail.com');
  const src = fs.readFileSync(path.join(here, '..', 'src', 'services', 'supabase.ts'), 'utf8');
  const anon = src.match(/eyJ[\w.-]+/)[0]; // the public key already in the website
  const r = await fetch(`https://${REF}.supabase.co/auth/v1/recover?redirect_to=${encodeURIComponent(`${SITE}/reset-password`)}`, {
    method: 'POST', headers: { apikey: anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ email }),
  }).catch(() => stop('Could not reach Supabase. Check your internet.'));
  const data = await r.json().catch(() => ({}));
  if (!r.ok) stop(`Not sent: ${data.msg || data.message || r.status}`);
  console.log(`\n✓ Supabase accepted it. If ${email} has a login, a code from "${SENDER_NAME}" arrives within a minute (check spam too).\n`);
}

async function main() {
  const [flag, value] = process.argv.slice(2);
  if (flag === '--test') return testEmail(value);
  if (flag && flag !== '--check') stop('Use --check, --test you@mail.com, or nothing.');
  const token = process.env.SUPABASE_ACCESS_TOKEN || await ask('Supabase access token (hidden): ');
  if (!token) stop('No access token.');
  const current = await call(token, 'GET');
  if (flag === '--check') return report(current);
  const key = process.env.RESEND_API_KEY || await ask('Resend API key (hidden): ');
  if (!key.startsWith('re_')) stop('That is not a Resend API key (it starts with re_).');
  await checkResend(key);
  await call(token, 'PATCH', settings(current, key));
  report(await call(token, 'GET'));
  console.log('Now test it:  node supabase/setup-email.mjs --test your@email.com\n');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`
✗ ${e instanceof Stop ? e.message : e.stack}
`); process.exitCode = 1; });
}
