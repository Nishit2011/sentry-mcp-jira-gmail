import nodemailer from 'nodemailer';
import { config } from './config.js';

const { host, port, user, pass, from } = config.mail;

export const smtpConfigured = () => Boolean(host && user && pass && from);

let transport;
function getTransport() {
  transport ||= nodemailer.createTransport({
    host,
    port,
    secure: port === 465, // 465 = TLS from the start; 587 upgrades with STARTTLS
    auth: { user, pass },
  });
  return transport;
}

export async function sendMail({ to, subject, html, text }) {
  if (!smtpConfigured()) throw new Error('SMTP is not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASS (and MAIL_FROM) in server/.env.');
  if (!to?.length) throw new Error('No recipients.');
  try {
    const info = await getTransport().sendMail({ from, to, subject, html, text });
    return { accepted: info.accepted, rejected: info.rejected };
  } catch (err) {
    const hint = /Invalid login|EAUTH|535/.test(err.message)
      ? ' (login rejected: for Gmail use an App Password, not your normal password; for Office 365, SMTP AUTH may be disabled by your admin)'
      : '';
    throw new Error(`Could not send email: ${err.message}${hint}`);
  }
}
