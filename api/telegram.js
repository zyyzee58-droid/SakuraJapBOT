import { handleTelegramUpdate } from "../lib/bot.js";

export const config = {
  api: { bodyParser: { sizeLimit: "1mb" } }
};

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).send("Method Not Allowed");
  }

  const expected = process.env.TELEGRAM_WEBHOOK_SECRET;
  const received = req.headers["x-telegram-bot-api-secret-token"];

  if (!expected || !received || received !== expected) {
    return res.status(401).send("Unauthorized");
  }

  try {
    await handleTelegramUpdate(req.body);
    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error("Telegram webhook error:", error);
    // Return 200 to avoid Telegram repeatedly retrying a permanently invalid update.
    return res.status(200).json({ ok: true, handled: false });
  }
}
