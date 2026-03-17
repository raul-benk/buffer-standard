require("dotenv").config();
const fs = require("fs");
const path = require("path");
const http = require("http");

const PIT_TOKEN = process.env.PIT_TOKEN;
const DEFAULT_LOCATION_ID = process.env.LOCATION_ID || "Xb9gDxwxYhdqtprGcb5E";
const PORT = Number(process.env.WEBHOOK_PORT || 8080);
const PROCESS_DELAY_MS = Number(process.env.WEBHOOK_PROCESS_DELAY_MS || 7000);
const MAX_MESSAGES = Number(process.env.WEBHOOK_MAX_MESSAGES || 120);
const BUFFER_FIELDS_COUNT = Number(process.env.BUFFER_FIELDS_COUNT || 12);
const DRY_RUN = process.env.WEBHOOK_DRY_RUN === "true";
const TIMEZONE = process.env.WEBHOOK_TIMEZONE || "America/Sao_Paulo";
const WORKFLOW_AFTER_UPDATE_ID =
  process.env.WORKFLOW_AFTER_UPDATE_ID || "b1ba1d3f-adc5-4916-a819-252f83c25bc1";
const FIELD_MAP_PATH = path.resolve(__dirname, "custom-fields-mensagem-recente.json");

if (!PIT_TOKEN) {
  throw new Error("PIT_TOKEN nao encontrado no .env");
}

function headers(version) {
  return {
    Authorization: `Bearer ${PIT_TOKEN}`,
    Version: version,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

async function ghlRequest(
  url,
  { method = "GET", version = "2021-07-28", body } = {}
) {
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

function formatLittleEndianNow() {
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
  const byType = {};
  for (const part of parts) {
    byType[part.type] = part.value;
  }
  return `${byType.day}/${byType.month}/${byType.year} ${byType.hour}:${byType.minute}`;
}

function formatMessageValue(concatenatedText) {
  const time = formatLittleEndianNow();
  return `"author": "Cliente", "message": "${safeString(
    concatenatedText
  )}", "Time": "${time}"`;
}

function extractIdsFromPayload(payload) {
  const contactId =
    payload?.contactId ||
    payload?.contact?.id ||
    payload?.contact_id ||
    payload?.data?.contactId ||
    payload?.data?.contact?.id ||
    null;

  const conversationId =
    payload?.conversationId ||
    payload?.conversation?.id ||
    payload?.conversation_id ||
    payload?.data?.conversationId ||
    payload?.data?.conversation?.id ||
    null;

  const locationId =
    payload?.locationId ||
    payload?.location?.id ||
    payload?.location_id ||
    payload?.data?.locationId ||
    payload?.companyId ||
    DEFAULT_LOCATION_ID;

  return { contactId, conversationId, locationId };
}

async function searchConversationsByContact(locationId, contactId) {
  const baseUrl = "https://services.leadconnectorhq.com/conversations/search";

  const directUrl = new URL(baseUrl);
  directUrl.searchParams.set("locationId", locationId);
  directUrl.searchParams.set("contactId", contactId);
  directUrl.searchParams.set("limit", "100");
  directUrl.searchParams.set("sort", "desc");
  directUrl.searchParams.set("sortBy", "last_message_date");

  try {
    const direct = await ghlRequest(directUrl.toString(), {
      method: "GET",
      version: "2021-04-15",
    });
    const directConversations = (direct?.conversations || []).filter(
      (item) => item?.id && item?.contactId === contactId
    );
    if (directConversations.length) {
      return directConversations;
    }
  } catch (_err) {
    // fallback abaixo
  }

  const results = [];
  let startAfterDate = null;

  while (true) {
    const url = new URL(baseUrl);
    url.searchParams.set("locationId", locationId);
    url.searchParams.set("limit", "100");
    url.searchParams.set("sort", "desc");
    url.searchParams.set("sortBy", "last_message_date");
    if (startAfterDate) {
      url.searchParams.set("startAfterDate", String(startAfterDate));
    }

    const data = await ghlRequest(url.toString(), {
      method: "GET",
      version: "2021-04-15",
    });

    const conversations = data?.conversations || [];
    for (const conversation of conversations) {
      if (conversation?.contactId === contactId && conversation?.id) {
        results.push(conversation);
      }
    }

    if (conversations.length < 100) break;
    startAfterDate = conversations[conversations.length - 1]?.lastMessageDate;
    if (!startAfterDate) break;
  }

  return results;
}

async function getConversation(conversationId) {
  const url = `https://services.leadconnectorhq.com/conversations/${conversationId}`;
  return ghlRequest(url, {
    method: "GET",
    version: "2021-04-15",
  });
}

async function getConversationMessages(conversationId) {
  const all = [];
  let nextPage = true;
  let lastMessageId = null;

  while (nextPage && all.length < MAX_MESSAGES) {
    const url = new URL(
      `https://services.leadconnectorhq.com/conversations/${conversationId}/messages`
    );
    url.searchParams.set("limit", "100");
    if (lastMessageId) {
      url.searchParams.set("lastMessageId", lastMessageId);
    }

    const data = await ghlRequest(url.toString(), {
      method: "GET",
      version: "2021-04-15",
    });

    const page = data?.messages?.messages || [];
    nextPage = Boolean(data?.messages?.nextPage);
    lastMessageId = data?.messages?.lastMessageId || null;

    all.push(...page);
    if (!page.length) break;
  }

  return all;
}

async function addContactToWorkflow(contactId, workflowId) {
  const url = `https://services.leadconnectorhq.com/contacts/${contactId}/workflow/${workflowId}`;
  await ghlRequest(url, {
    method: "POST",
    version: "2021-07-28",
  });
}

function buildFieldValuesFromClientMessages(clientMessages) {
  const clean = clientMessages
    .map((msg) => safeString(msg.body))
    .filter(Boolean);

  const concatenated = clean.join(" | ");
  return {
    mainValue: formatMessageValue(concatenated),
    cleanMessages: clean,
  };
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

function loadFieldIdByKey() {
  try {
    if (!fs.existsSync(FIELD_MAP_PATH)) return {};
    const raw = fs.readFileSync(FIELD_MAP_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    const fields = parsed?.fields || [];
    const map = {};
    for (const field of fields) {
      if (field?.key && field?.id) {
        map[field.key] = field.id;
      }
    }
    return map;
  } catch (_err) {
    return {};
  }
}

async function getContact(contactId) {
  const url = `https://services.leadconnectorhq.com/contacts/${contactId}`;
  return ghlRequest(url, {
    method: "GET",
    version: "2021-07-28",
  });
}

function getFieldValueByKey(contact, keyToId, key) {
  const fieldId = keyToId[key];
  if (!fieldId) return "";
  const fields = contact?.contact?.customFields || contact?.customFields || [];
  const item = fields.find((f) => f.id === fieldId);
  return String(item?.value || "");
}

function buildShiftedUpdates(newMainValue, contact, keyToId) {
  const updates = {};
  updates["contact.mensagem_recente"] = newMainValue;

  // fila: _1 recebe mensagem_recente anterior; _2 recebe _1 anterior; etc.
  updates["contact.mensagem_recente_1"] = getFieldValueByKey(
    contact,
    keyToId,
    "contact.mensagem_recente"
  );

  for (let i = 2; i <= BUFFER_FIELDS_COUNT; i += 1) {
    updates[`contact.mensagem_recente_${i}`] = getFieldValueByKey(
      contact,
      keyToId,
      `contact.mensagem_recente_${i - 1}`
    );
  }

  return updates;
}

function verifyUpdated(contact, updatesByKey, keyToId) {
  const fields = contact?.contact?.customFields || contact?.customFields || [];
  const byId = new Map(fields.map((f) => [f.id, f.value]));

  const keysToCheck = ["contact.mensagem_recente"];
  for (let i = 1; i <= BUFFER_FIELDS_COUNT; i += 1) {
    keysToCheck.push(`contact.mensagem_recente_${i}`);
  }

  const report = [];
  for (const key of keysToCheck) {
    const id = keyToId[key];
    if (!id) {
      report.push({ key, ok: false, reason: "sem id no mapeamento" });
      continue;
    }
    const expected = updatesByKey[key] || "";
    const current = byId.get(id) || "";
    report.push({
      key,
      id,
      ok: String(expected) === String(current),
      expectedSample: String(expected).slice(0, 80),
      currentSample: String(current).slice(0, 80),
    });
  }

  return report;
}

async function updateContactCustomFields(contactId, updatesByKey) {
  const entries = Object.entries(updatesByKey);
  const keyToId = loadFieldIdByKey();
  const url = `https://services.leadconnectorhq.com/contacts/${contactId}`;

  const payloads = [
    {
      customFields: entries
        .filter(([key]) => keyToId[key])
        .map(([key, value]) => ({ id: keyToId[key], value })),
    },
    {
      customFields: entries
        .filter(([key]) => keyToId[key])
        .map(([key, value]) => ({ id: keyToId[key], field_value: value })),
    },
    {
      customFields: entries.map(([key, value]) => ({ key, value })),
    },
    {
      customFields: entries.map(([key, value]) => ({ key, field_value: value })),
    },
  ].filter((item) => item.customFields.length > 0);

  let lastError = null;
  for (const payload of payloads) {
    try {
      await ghlRequest(url, {
        method: "PUT",
        version: "2021-07-28",
        body: payload,
      });
      const contact = await getContact(contactId);
      const verification = verifyUpdated(contact, updatesByKey, keyToId);
      const okCount = verification.filter((item) => item.ok).length;
      if (okCount === verification.length) {
        return { ok: true, payloadUsed: payload.customFields[0], verification };
      }
    } catch (error) {
      lastError = error;
    }
  }

  if (lastError) {
    throw lastError;
  }
  throw new Error("Falha ao atualizar custom fields");
}

async function processWebhookPayload(payload) {
  const ids = extractIdsFromPayload(payload);
  if (!ids.contactId || !ids.locationId) {
    throw new Error("Payload precisa conter contactId e locationId");
  }

  await new Promise((resolve) => setTimeout(resolve, PROCESS_DELAY_MS));

  const conversations = ids.conversationId
    ? [{ id: ids.conversationId, contactId: ids.contactId }]
    : await searchConversationsByContact(ids.locationId, ids.contactId);

  if (!conversations.length) {
    throw new Error(`Nenhuma conversa encontrada para contato ${ids.contactId}`);
  }

  const conversationIds = conversations.map((item) => item.id).filter(Boolean);
  const allMessages = [];
  let lastConversationDirection = null;

  for (const conversationId of conversationIds) {
    const conversationInfo = await getConversation(conversationId);
    lastConversationDirection =
      conversationInfo?.lastMessageDirection || lastConversationDirection;
    const messages = await getConversationMessages(conversationId);
    allMessages.push(...messages);
  }

  const inboundClientMessages = pickLatestInboundStreak(allMessages);

  if (!inboundClientMessages.length) {
    return {
      contactId: ids.contactId,
      locationId: ids.locationId,
      conversationIds,
      updated: false,
      reason: "Sem mensagens inbound do cliente",
    };
  }

  const built = buildFieldValuesFromClientMessages(inboundClientMessages);
  const keyToId = loadFieldIdByKey();
  const contactBeforeUpdate = await getContact(ids.contactId);
  const updates = buildShiftedUpdates(
    built.mainValue,
    contactBeforeUpdate,
    keyToId
  );

  if (DRY_RUN) {
    return {
      contactId: ids.contactId,
      locationId: ids.locationId,
      conversationIds,
      updated: false,
      dryRun: true,
      latestInboundCount: inboundClientMessages.length,
      sample: {
        mensagem_recente: updates["contact.mensagem_recente"],
        mensagem_recente_1: updates["contact.mensagem_recente_1"],
        mensagem_recente_2: updates["contact.mensagem_recente_2"],
      },
      mode: "shift-history",
      conversationLastDirection: lastConversationDirection,
      workflowEnrollment: {
        workflowId: WORKFLOW_AFTER_UPDATE_ID,
        attempted: false,
      },
    };
  }

  const updateResult = await updateContactCustomFields(ids.contactId, updates);
  await addContactToWorkflow(ids.contactId, WORKFLOW_AFTER_UPDATE_ID);

  return {
    contactId: ids.contactId,
    locationId: ids.locationId,
    conversationIds,
    updated: true,
    latestInboundCount: inboundClientMessages.length,
    payloadUsed: updateResult.payloadUsed,
    verificationOkCount: updateResult.verification.filter((i) => i.ok).length,
    verificationTotal: updateResult.verification.length,
    mode: "shift-history",
    conversationLastDirection: lastConversationDirection,
    workflowEnrollment: {
      workflowId: WORKFLOW_AFTER_UPDATE_ID,
      attempted: true,
      success: true,
    },
  };
}

function sendJson(res, statusCode, body) {
  const json = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(json),
  });
  res.end(json);
}

async function parseRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf-8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (_err) {
    return { raw };
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/health") {
      return sendJson(res, 200, {
        status: "ok",
        dryRun: DRY_RUN,
        timezone: TIMEZONE,
      });
    }

    if (req.method === "POST" && req.url === "/webhook/ghl/mensagem-recente") {
      const payload = await parseRequestBody(req);

      sendJson(res, 202, {
        accepted: true,
        dryRun: DRY_RUN,
      });

      processWebhookPayload(payload)
        .then((result) => {
          console.log(`[webhook] processado com sucesso: ${JSON.stringify(result)}`);
        })
        .catch((error) => {
          console.error(`[webhook] erro no processamento: ${error.message}`);
        });
      return;
    }

    sendJson(res, 404, { error: "not_found" });
  } catch (error) {
    sendJson(res, 500, { error: error.message });
  }
});

server.listen(PORT, () => {
  console.log("Servidor webhook iniciado.");
  console.log(`Porta: ${PORT}`);
  console.log(`Endpoint: POST /webhook/ghl/mensagem-recente`);
  console.log(`Health: GET /health`);
  console.log(`DRY_RUN: ${DRY_RUN ? "ativo" : "desativado"}`);
  console.log(`Workflow pos-atualizacao: ${WORKFLOW_AFTER_UPDATE_ID}`);
});
