import nodemailer from 'nodemailer';
import { config } from './config.js';

export function smtpConfigured() {
  return !!(config.mail.host && config.mail.user && config.mail.pass);
}

export async function sendMail({ to, subject, html, text }) {
  const recipients = Array.isArray(to) ? to.join(', ') : to;
  const transporter = nodemailer.createTransport({
    host: config.mail.host,
    port: config.mail.port,
    secure: config.mail.port === 465,
    auth: { user: config.mail.user, pass: config.mail.pass },
  });
  return transporter.sendMail({
    from: config.mail.from || config.mail.user,
    to: recipients,
    subject,
    html,
    text,
  });
}
