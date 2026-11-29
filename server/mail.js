// Optional SMTP (nodemailer). Without SMTP_HOST the app works without e-mails:
// new accounts are verified immediately and the verification link is only logged.
import nodemailer from "nodemailer";

export const smtpConfigured = () => Boolean((process.env.SMTP_HOST || "").trim());

let transporter = null;
function getTransporter() {
  if (!transporter) {
    const port = Number(process.env.SMTP_PORT || 587);
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST.trim(),
      port,
      secure: port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || "" } : undefined
    });
  }
  return transporter;
}

export async function sendVerificationEmail({ to, username, link }) {
  const from = process.env.SMTP_FROM || "SkryFitness <noreply@example.com>";
  await getTransporter().sendMail({
    from, to,
    subject: "Potwierdź konto w SkrySkry Fitness",
    text: `Cześć ${username}!\n\nKliknij link, aby potwierdzić adres e-mail i aktywować konto:\n${link}\n\nJeśli to nie Ty zakładałeś konto, zignoruj tę wiadomość.`,
    html: `<p>Cześć <b>${username}</b>!</p><p>Kliknij, aby potwierdzić adres e-mail i aktywować konto:</p><p><a href="${link}">${link}</a></p><p style="color:#888">Jeśli to nie Ty zakładałeś konto, zignoruj tę wiadomość.</p>`
  });
}
