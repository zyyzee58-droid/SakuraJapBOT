const token = process.env.TELEGRAM_BOT_TOKEN;
const baseUrl = process.env.VERCEL_URL
  ? `https://${process.env.VERCEL_URL}`
  : process.env.APP_BASE_URL;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;

if (!token || !baseUrl || !secret) {
  throw new Error("Atur TELEGRAM_BOT_TOKEN, APP_BASE_URL (atau VERCEL_URL), dan TELEGRAM_WEBHOOK_SECRET.");
}

const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    url: `${baseUrl.replace(/\/$/, "")}/api/telegram`,
    secret_token: secret,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: false
  })
});
const result = await response.json();
console.log(result);
if (!result.ok) process.exit(1);
