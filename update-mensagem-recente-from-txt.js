require("dotenv").config();
const fs = require("fs");
const path = require("path");

const PIT_TOKEN = process.env.PIT_TOKEN;
const DEFAULT_LOCATION_ID = process.env.LOCATION_ID || "Xb9gDxwxYhdqtprGcb5E";
const BUFFER_FIELDS_COUNT = Number(process.env.BUFFER_FIELDS_COUNT || 12);
const FIELD_MAP_PATH = path.resolve(__dirname, "custom-fields-mensagem-recente.json");

if (!PIT_TOKEN) {
  throw new Error("PIT_TOKEN nao encontrado no .env");
}

function parseArgs() {
  const args = process.argv.slice(2);
  const out = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const value = args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : "true";
    out[key] = value;
    if (value !== "true") i += 1;
  }
  return out;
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

function loadFieldMap() {
  if (!fs.existsSync(FIELD_MAP_PATH)) {
    throw new Error(`Arquivo de mapeamento nao encontrado: ${FIELD_MAP_PATH}`);
  }
  const raw = fs.readFileSync(FIELD_MAP_PATH, "utf-8");
  const parsed = JSON.parse(raw);
  const map = {};
  for (const field of parsed?.fields || []) {
    if (field?.key && field?.id) map[field.key] = field.id;
  }
  return map;
}

function safeString(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function extractMessageText(formatted) {
  const m = String(formatted || "").match(/"message":\s*"([\s\S]*?)"\s*,\s*"Time"/);
  return m ? m[1] : "";
}

async function updateCustomFields(contactId, updatesByKey, keyToId) {
  const url = `https://services.leadconnectorhq.com/contacts/${contactId}`;
  const entries = Object.entries(updatesByKey).filter(([k, v]) => k && v != null);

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
  ].filter((p) => p.customFields.length > 0);

  let lastError = null;
  for (const payload of payloads) {
    try {
      await ghlRequest(url, {
        method: "PUT",
        version: "2021-07-28",
        body: payload,
      });
      return payload;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error("Falha ao atualizar custom fields");
}

async function getContact(contactId) {
  const url = `https://services.leadconnectorhq.com/contacts/${contactId}`;
  return ghlRequest(url, { method: "GET", version: "2021-07-28" });
}

function buildUpdatesFromFiles(contactId, txtPath, jsonPath) {
  if (!fs.existsSync(txtPath)) {
    throw new Error(`TXT nao encontrado: ${txtPath}`);
  }

  const txtValue = safeString(fs.readFileSync(txtPath, "utf-8"));
  if (!txtValue) {
    throw new Error("TXT vazio");
  }

  let rawMessages = [];
  if (fs.existsSync(jsonPath)) {
    const parsed = JSON.parse(fs.readFileSync(jsonPath, "utf-8"));
    rawMessages = Array.isArray(parsed.rawMessagesOrdered) ? parsed.rawMessagesOrdered : [];
  }

  if (!rawMessages.length) {
    const extracted = extractMessageText(txtValue);
    rawMessages = extracted
      ? extracted.split(" | ").map((x) => safeString(x)).filter(Boolean)
      : [];
  }

  const updates = {
    "contact.mensagem_recente": txtValue,
  };

  for (let i = 1; i <= BUFFER_FIELDS_COUNT; i += 1) {
    const item = rawMessages[i - 1] || "";
    const timeMatch = txtValue.match(/"Time":\s*"([^"]+)"/);
    const timeValue = timeMatch ? timeMatch[1] : "";
    updates[`contact.mensagem_recente_${i}`] = `"author": "Cliente", "message": "${safeString(
      item
    )}", "Time": "${timeValue}"`;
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

async function main() {
  const args = parseArgs();
  const contactId = args.contactId || process.env.CONTACT_ID;
  const locationId = args.locationId || process.env.LOCATION_ID || DEFAULT_LOCATION_ID;

  if (!contactId || !locationId) {
    throw new Error(
      "Uso: node update-mensagem-recente-from-txt.js --contactId <id> --locationId <id> [--txtPath <arquivo>]"
    );
  }

  const defaultTxt = path.resolve(__dirname, "outputs", `mensagem-recente-${contactId}.txt`);
  const defaultJson = path.resolve(__dirname, "outputs", `mensagem-recente-${contactId}.json`);

  const txtPath = args.txtPath ? path.resolve(args.txtPath) : defaultTxt;
  const jsonPath = args.jsonPath ? path.resolve(args.jsonPath) : defaultJson;

  const keyToId = loadFieldMap();
  const updates = buildUpdatesFromFiles(contactId, txtPath, jsonPath);

  const payloadUsed = await updateCustomFields(contactId, updates, keyToId);
  const contact = await getContact(contactId);
  const verification = verifyUpdated(contact, updates, keyToId);

  const okCount = verification.filter((item) => item.ok).length;
  const totalCount = verification.length;

  console.log(`Contato atualizado: ${contactId}`);
  console.log(`Payload utilizado: ${JSON.stringify(payloadUsed.customFields[0])}`);
  console.log(`Validacao: ${okCount}/${totalCount} campos bateram com o esperado.`);

  const reportPath = path.resolve(__dirname, "outputs", `mensagem-recente-update-report-${contactId}.json`);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(
    reportPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        contactId,
        locationId,
        txtPath,
        jsonPath,
        verification,
      },
      null,
      2
    ),
    "utf-8"
  );

  console.log(`Relatorio salvo: ${reportPath}`);
}

main().catch((err) => {
  console.error(`Erro: ${err.message}`);
  process.exit(1);
});
