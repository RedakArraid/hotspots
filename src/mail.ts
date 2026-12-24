import nodemailer from 'nodemailer'
import { config } from './config.ts'

const transport = config.smtpUrl
  ? nodemailer.createTransport(config.smtpUrl, { from: config.mailFrom })
  : null

export const mailReady = !!transport

export async function sendMail(to: string, subject: string, text: string): Promise<void> {
  if (!transport) throw new Error('SMTP_URL n’est pas réglé')
  await transport.sendMail({ to, subject, text: `${text}\n\n${config.appName}\n${config.publicUrl}` })
}
