const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) throw new Error("TELEGRAM_BOT_TOKEN belum diatur.");

const API = `https://api.telegram.org/bot${token}`;

// Normalisasi baris baru pada semua teks/caption yang dikirim ke Telegram.
// Menangani newline asli serta teks literal seperti \n, \r\n, dan \\n.
function normalizeTelegramText(value) {
  return String(value ?? "")
    .replace(/\\+r\\+n/g, "\n")
    .replace(/\\+n/g, "\n")
    .replace(/\\+r/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
}

function normalizeTelegramPayload(value, parentKey = "") {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeTelegramPayload(item, parentKey));
  }

  if (value && typeof value === "object") {
    const result = {};
    for (const [key, child] of Object.entries(value)) {
      if ((key === "text" || key === "caption") && typeof child === "string") {
        result[key] = normalizeTelegramText(child);
      } else {
        result[key] = normalizeTelegramPayload(child, key);
      }
    }
    return result;
  }

  return value;
}

export async function tg(method, payload = {}) {
  const safePayload = normalizeTelegramPayload(payload);
  const response = await fetch(`${API}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(safePayload)
  });
  const data = await response.json();
  if (!data.ok) throw new Error(`Telegram ${method}: ${data.description || "API error"}`);
  return data.result;
}

export async function sendMessage(chatId, text, extra = {}) {
  return tg("sendMessage", {
    chat_id: chatId,
    text: String(text ?? ""),
    parse_mode: "HTML",
    ...extra
  });
}


export async function sendDocumentBuffer(chatId, filename, content, caption = '') {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  if (caption) form.append('caption', String(caption));
  form.append('document', new Blob([content], { type: 'text/csv;charset=utf-8' }), filename);
  const response = await fetch(`${API}/sendDocument`, { method: 'POST', body: form });
  const data = await response.json();
  if (!data.ok) throw new Error(`Telegram sendDocument: ${data.description || 'API error'}`);
  return data.result;
}
