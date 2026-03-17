require("dotenv").config();
const fs = require("fs");
const path = require("path");

const PIT_TOKEN = process.env.PIT_TOKEN;
const DEFAULT_LOCATION_ID = process.env.LOCATION_ID || "Xb9gDxwxYhdqtprGcb5E";
const TIMEZONE = process.env.WEBHOOK_TIMEZONE || "America/Sao_Paulo";
const BUFFER_FIELDS_COUNT = Number(process.env.BUFFER_FIELDS_COUNT || 12);
const MAX_MESSAGES = Number(process.env.WEBHOOK_MAX_MESSAGES || 120);

if (!PIT_TOKEN) {
  throw new Error("PIT_TOKEN nao encontrado no .env");
}

function parseArgs() {
  const args = process.argv.slice(2);
  const output = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const value = args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : "true";
    output[key] = value;
    if (value !== "true") i += 1;
  }
  return output;
}

function headers(version) {
  return {
    Authorization: `Bearer ${PIT_TOKEN}`,
    Version: version,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

async function ghlRequest(url, { method = "GET", version = "2021-07-28", body } = {}) {
  const response = await fetch(url, {
    method,
    headers: headers(version),
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch (_err) {
      json = null;
    }
  }

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} em ${url}: ${text || "sem detalhes"}`);
  }

  return json;
}

function safeString(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function parseMessageTimestamp(msg) {
  const candidates = [msg?.dateAdded, msg?.messageDate, msg?.createdAt, msg?.updatedAt];
  for (const value of candidates) {
    if (value == null) continue;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
    const parsed = Date.parse(String(value));
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

function formatNowLittleEndian() {
  const now = new Date();
  const dtf = new Intl.DateTimeFormat("pt-BR", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = dtf.formatToParts(now);
  const map = {};
  for (const part of parts) map[part.type] = part.value;
  return `${map.day}/${map.month}/${map.year} ${map.hour}:${map.minute}`;
}

function formatFieldValue(messageText) {
  return `"author": "Cliente", "message": "${safeString(messageText)}", "Time": "${formatNowLittleEndian()}"`;
}

async function searchConversationsByContact(locationId, contactId) {
  const base = "https://services.leadconnectorhq.com/conversations/search";

  const direct = new URL(base);
  direct.searchParams.set("locationId", locationId);
  direct.searchParams.set("contactId", contactId);
  direct.searchParams.set("limit", "100");
  direct.searchParams.set("sort", "desc");
  direct.searchParams.set("sortBy", "last_message_date");

  try {
    const data = await ghlRequest(direct.toString(), { method: "GET", version: "2021-04-15" });
    const convs = (data?.conversations || []).filter((c) => c?.id && c?.contactId === contactId);
    if (convs.length) return convs;
  } catch (_err) {
    // fallback full scan abaixo
  }

  const results = [];
  let startAfterDate = null;

  while (true) {
    const url = new URL(base);
    url.searchParams.set("locationId", locationId);
    url.searchParams.set("limit", "100");
    url.searchParams.set("sort", "desc");
    url.searchParams.set("sortBy", "last_message_date");
    if (startAfterDate) url.searchParams.set("startAfterDate", String(startAfterDate));

    const data = await ghlRequest(url.toString(), { method: "GET", version: "2021-04-15" });
    const convs = data?.conversations || [];

    for (const c of convs) {
      if (c?.contactId === contactId && c?.id) results.push(c);
    }

    if (convs.length < 100) break;
    startAfterDate = convs[convs.length - 1]?.lastMessageDate;
    if (!startAfterDate) break;
  }

  return results;
}

async function getConversationMessages(conversationId) {
  const out = [];
  let nextPage = true;
  let lastMessageId = null;

  while (nextPage && out.length < MAX_MESSAGES) {
    const url = new URL(`https://services.leadconnectorhq.com/conversations/${conversationId}/messages`);
    url.searchParams.set("limit", "100");
    if (lastMessageId) url.searchParams.set("lastMessageId", lastMessageId);

    const data = await ghlRequest(url.toString(), { method: "GET", version: "2021-04-15" });
    const page = data?.messages?.messages || [];
    nextPage = Boolean(data?.messages?.nextPage);
    lastMessageId = data?.messages?.lastMessageId || null;

    out.push(...page);
    if (!page.length) break;
  }

  return out;
}

function pickLatestInboundStreak(messages) {
  const ordered = [...messages].sort(
    (a, b) => parseMessageTimestamp(b) - parseMessageTimestamp(a)
  );

  const streak = [];
  for (const msg of ordered) {
    const direction = String(msg?.direction || "").toLowerCase();
    if (direction === "outbound") break;
    if (direction === "inbound") streak.push(msg);
  }

  // Retorna em ordem cronologica (mais antiga -> mais recente) dentro do bloco.
  return streak.reverse();
}

async function main() {
  const args = parseArgs();
  const contactId = args.contactId || process.env.CONTACT_ID;
  const locationId = args.locationId || process.env.LOCATION_ID || DEFAULT_LOCATION_ID;

  if (!contactId || !locationId) {
    throw new Error("Uso: node pull-mensagens-recente-txt.js --contactId <id> --locationId <id>");
  }

  const conversations = await searchConversationsByContact(locationId, contactId);
  if (!conversations.length) {
    throw new Error(`Nenhuma conversa encontrada para contactId=${contactId}`);
  }

  const conversationIds = conversations.map((c) => c.id);
  const allMessages = [];
  for (const id of conversationIds) {
    const msgs = await getConversationMessages(id);
    allMessages.push(...msgs);
  }

  const inbound = pickLatestInboundStreak(allMessages);

  const onlyText = inbound.map((m) => safeString(m.body)).filter(Boolean);
  const concatenated = onlyText.join(" | ");
  const mainFieldValue = formatFieldValue(concatenated);

  const buffers = [];
  for (let i = 1; i <= BUFFER_FIELDS_COUNT; i += 1) {
    buffers.push({
      key: `contact.mensagem_recente_${i}`,
      value: formatFieldValue(onlyText[i - 1] || ""),
      rawMessage: onlyText[i - 1] || "",
    });
  }

  const outDir = path.resolve(__dirname, "outputs");
  fs.mkdirSync(outDir, { recursive: true });

  const txtPath = path.resolve(outDir, `mensagem-recente-${contactId}.txt`);
  const jsonPath = path.resolve(outDir, `mensagem-recente-${contactId}.json`);

  fs.writeFileSync(txtPath, `${mainFieldValue}\n`, "utf-8");
  fs.writeFileSync(
    jsonPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        contactId,
        locationId,
        conversationIds,
        inboundCount: inbound.length,
        mainFieldValue,
        concatenatedRaw: concatenated,
        rawMessagesOrdered: onlyText,
        buffers,
      },
      null,
      2
    ),
    "utf-8"
  );

  console.log(`TXT gerado: ${txtPath}`);
  console.log(`JSON gerado: ${jsonPath}`);
  console.log(`conversationIds: ${conversationIds.join(", ")}`);
  console.log(`mensagens inbound encontradas: ${inbound.length}`);
}

main().catch((err) => {
  console.error(`Erro: ${err.message}`);
  process.exit(1);
});
