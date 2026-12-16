import type { Env } from './env';

export interface OutgoingEmail {
  subject: string;
  text: string;
  html: string;
}

/** Sends through the send_email binding. Returns the message id, or throws. */
export async function sendEmail(env: Env, mail: OutgoingEmail): Promise<string> {
  if (!env.EMAIL_TO || !env.EMAIL_FROM) throw new Error('EMAIL_TO / EMAIL_FROM not configured');
  const result = await env.EMAIL.send({
    from: { name: 'Rot Report', email: env.EMAIL_FROM },
    to: env.EMAIL_TO,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
  });
  return result.messageId;
}
