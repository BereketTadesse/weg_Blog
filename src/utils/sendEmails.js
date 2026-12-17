// utils/sendEmail.js
import { BrevoClient } from "@getbrevo/brevo";
import { AppError } from "../middleware/errorHandler.js";

// Configuration is loaded once by src/config/env.js. The client is created on
// first use, so importing this module never depends on load order.
let client;
const getClient = () => {
  const apiKey = process.env.BREVO_API_KEY?.trim();
  if (!apiKey) throw new Error("Missing BREVO_API_KEY");
  client ??= new BrevoClient({ apiKey });
  return client;
};

// EMAIL_DRY_RUN=true (used by the integration tests): nothing is sent; each
// email is kept in `sentEmails` instead, so tests can read the links in it.
export const sentEmails = [];

const sendEmail = async ({ email, subject, html, text }) => {
  if (process.env.EMAIL_DRY_RUN === "true") {
    sentEmails.push({ email, subject, html, text });
    return { dryRun: true };
  }
  try {
    if (!email) throw new Error("Missing recipient email");
    if (!subject) throw new Error("Missing subject");
    if (!html && !text) throw new Error("Missing email content (html or text)");
    const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim();
    if (!senderEmail) throw new Error("Missing BREVO_SENDER_EMAIL");

    const payload = {
      subject,
      sender: { name: "Weg Blog", email: senderEmail },
      to: [{ email }],
      ...(html ? { htmlContent: html } : {}),
      ...(text ? { textContent: text } : {}),
    };

    const res = await getClient().transactionalEmails.sendTransacEmail(payload);
    console.log("✅ Email sent via Brevo. Response:", res);
    return res;
  } catch (error) {
    const errorMessage =
      error?.response?.data?.message ||
      error?.response?.body?.message ||
      error?.body?.message ||
      error?.message;

    console.error("--- BREVO API ERROR ---");
    console.error("Message:", errorMessage);
    throw new AppError(503, "Email service temporarily unavailable. Please try again.");
  }
};

export default sendEmail;
