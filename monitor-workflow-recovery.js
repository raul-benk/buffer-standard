require("dotenv").config();
const fs = require("fs");
const path = require("path");

const PIT_TOKEN = process.env.PIT_TOKEN;
const LOCATION_ID = process.env.LOCATION_ID || "Xb9gDxwxYhdqtprGcb5E";
const TARGET_TAG = process.env.TARGET_TAG || "ia - ativa";
const TARGET_WORKFLOW_NAME =
  process.env.TARGET_WORKFLOW_NAME || "1B - Normalização dos campos essenciais";
const CHECK_INTERVAL_MS = Number(process.env.CHECK_INTERVAL_MS || 180000);
const WAIT_MINUTES = Number(process.env.WAIT_MINUTES || 6);
const RUN_ONCE = process.env.RUN_ONCE === "true";
const DRY_RUN = process.env.DRY_RUN === "true";
const STATE_FILE = path.resolve(__dirname, "monitor-state.json");

const CONTACTS_SEARCH_URL = "https://services.leadconnectorhq.com/contacts/search";
const CONVERSATIONS_SEARCH_URL =
  "https://services.leadconnectorhq.com/conversations/search";
const WORKFLOWS_URL = `https://services.leadconnectorhq.com/workflows/?locationId=${LOCATION_ID}`;
const BASE_CONTACT_URL = "https://services.leadconnectorhq.com/contacts";

if (!PIT_TOKEN) {
  throw new Error("PIT_TOKEN não encontrado no .env");
}

function headers(version) {
  return {
    Authorization: `Bearer ${PIT_TOKEN}`,
    Version: version,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

async function requestJson(url, { method = "GET", version = "2021-07-28", body } = {}) {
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
    const details = text || "sem detalhes";
    throw new Error(`HTTP ${response.status} em ${url}: ${details}`);
  }

  return json;
}

function parseTimestampMs(value) {
  if (value == null) return null;
  if (typeof value === "number") return value;
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? null : parsed;
}

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) {
      return { processedByContact: {} };
    }
    const raw = fs.readFileSync(STATE_FILE, "utf-8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return { processedByContact: {} };
    }
    return {
      processedByContact: parsed.processedByContact || {},
    };
  } catch (_err) {
    return { processedByContact: {} };
  }
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf-8");
}

async function getTaggedContactIds() {
  const ids = new Set();
  let page = 1;
  const pageLimit = 100;

  while (true) {
    const data = await requestJson(CONTACTS_SEARCH_URL, {
      method: "POST",
      version: "2021-07-28",
      body: {
        locationId: LOCATION_ID,
        page,
        pageLimit,
        filters: [
          {
            field: "tags",
            operator: "contains",
            value: TARGET_TAG,
          },
        ],
      },
    });

    const contacts = data?.contacts || data?.data?.contacts || data?.data || [];
    for (const contact of contacts) {
      if (contact?.id) ids.add(contact.id);
    }

    if (contacts.length < pageLimit) break;
    page += 1;
  }

  return ids;
}

async function getInboundConversations(taggedIds) {
  const matches = [];
  let startAfterDate = null;

  while (true) {
    const url = new URL(CONVERSATIONS_SEARCH_URL);
    url.searchParams.set("locationId", LOCATION_ID);
    url.searchParams.set("limit", "100");
    url.searchParams.set("lastMessageDirection", "inbound");
    url.searchParams.set("sort", "desc");
    url.searchParams.set("sortBy", "last_message_date");
    if (startAfterDate) {
      url.searchParams.set("startAfterDate", String(startAfterDate));
    }

    const data = await requestJson(url.toString(), {
      method: "GET",
      version: "2021-04-15",
    });

    const conversations = data?.conversations || [];
    for (const conversation of conversations) {
      if (!conversation?.contactId) continue;
      if (!taggedIds.has(conversation.contactId)) continue;
      matches.push({
        contactId: conversation.contactId,
        conversationId: conversation.id || null,
        lastMessageDateRaw: conversation.lastMessageDate,
        lastMessageDateMs: parseTimestampMs(conversation.lastMessageDate),
      });
    }

    if (conversations.length < 100) break;
    startAfterDate = conversations[conversations.length - 1]?.lastMessageDate;
    if (!startAfterDate) break;
  }

  return matches;
}

async function getWorkflowsByName() {
  const data = await requestJson(WORKFLOWS_URL, {
    method: "GET",
    version: "2021-07-28",
  });
  const workflows = data?.workflows || [];
  const byName = new Map();
  for (const workflow of workflows) {
    if (workflow?.name && workflow?.id) {
      byName.set(workflow.name, workflow.id);
    }
  }
  return {
    allWorkflowIds: workflows.map((w) => w.id).filter(Boolean),
    byName,
  };
}

async function removeContactFromWorkflow(contactId, workflowId) {
  const url = `${BASE_CONTACT_URL}/${contactId}/workflow/${workflowId}`;
  try {
    await requestJson(url, {
      method: "DELETE",
      version: "2021-07-28",
    });
    return true;
  } catch (error) {
    const message = String(error?.message || "");
    if (
      message.includes("HTTP 400") ||
      message.includes("HTTP 404") ||
      message.includes("HTTP 422")
    ) {
      return false;
    }
    throw error;
  }
}

async function removeContactFromAllWorkflows(contactId, workflowIds) {
  for (const workflowId of workflowIds) {
    await removeContactFromWorkflow(contactId, workflowId);
  }
}

async function addContactToWorkflow(contactId, workflowId) {
  const url = `${BASE_CONTACT_URL}/${contactId}/workflow/${workflowId}`;
  await requestJson(url, {
    method: "POST",
    version: "2021-07-28",
  });
}

let running = false;
const state = loadState();

async function runCycle() {
  if (running) {
    console.log("Ciclo anterior ainda em execução, pulando este intervalo.");
    return;
  }

  running = true;
  const cycleStartedAt = new Date();
  const cutoffMs = Date.now() - WAIT_MINUTES * 60 * 1000;

  try {
    console.log(`\nInicio do ciclo: ${cycleStartedAt.toISOString()}`);

    const taggedIds = await getTaggedContactIds();
    console.log(`Contatos com tag "${TARGET_TAG}": ${taggedIds.size}`);

    if (!taggedIds.size) {
      console.log("Nenhum contato com a tag alvo.");
      return;
    }

    const { allWorkflowIds, byName } = await getWorkflowsByName();
    const targetWorkflowId = byName.get(TARGET_WORKFLOW_NAME);

    if (!targetWorkflowId) {
      throw new Error(
        `Workflow alvo não encontrado: "${TARGET_WORKFLOW_NAME}".`
      );
    }

    const inboundConversations = await getInboundConversations(taggedIds);
    console.log(`Conversas inbound (contatos tagged): ${inboundConversations.length}`);

    const eligible = inboundConversations.filter((item) => {
      if (!item.lastMessageDateMs) return false;
      return item.lastMessageDateMs <= cutoffMs;
    });

    console.log(`Elegiveis (ultima mensagem >= ${WAIT_MINUTES} min): ${eligible.length}`);

    let handled = 0;
    let skippedAlreadyHandled = 0;
    let failed = 0;
    const dryRunCandidates = [];

    for (const item of eligible) {
      const key = item.contactId;
      const currentMarker = String(item.lastMessageDateRaw ?? item.lastMessageDateMs);
      const previousMarker = state.processedByContact[key];
      if (previousMarker === currentMarker) {
        skippedAlreadyHandled += 1;
        continue;
      }

      try {
        if (DRY_RUN) {
          dryRunCandidates.push({
            contactId: item.contactId,
            conversationId: item.conversationId,
            lastMessageDate: item.lastMessageDateRaw,
          });
          handled += 1;
          continue;
        }

        await removeContactFromAllWorkflows(item.contactId, allWorkflowIds);
        await addContactToWorkflow(item.contactId, targetWorkflowId);
        state.processedByContact[key] = currentMarker;
        saveState(state);
        handled += 1;
        console.log(`Reencaminhado contato ${item.contactId}`);
      } catch (error) {
        failed += 1;
        console.error(`Falha contato ${item.contactId}: ${error.message}`);
      }
    }

    console.log(
      `Fim do ciclo | tratados=${handled} | ignorados(repetidos)=${skippedAlreadyHandled} | falhas=${failed}`
    );

    if (DRY_RUN) {
      const previewPath = path.resolve(__dirname, "dry-run-candidates.json");
      fs.writeFileSync(
        previewPath,
        JSON.stringify(
          {
            generatedAt: new Date().toISOString(),
            locationId: LOCATION_ID,
            targetTag: TARGET_TAG,
            waitMinutes: WAIT_MINUTES,
            totalCandidates: dryRunCandidates.length,
            candidates: dryRunCandidates,
          },
          null,
          2
        ),
        "utf-8"
      );
      console.log(
        `DRY_RUN ativo: nenhum contato foi alterado. Resultado salvo em ${previewPath}`
      );
    }
  } catch (error) {
    console.error(`Erro no ciclo: ${error.message}`);
  } finally {
    running = false;
  }
}

async function start() {
  console.log("Monitor de recuperacao iniciado.");
  console.log(`Subconta: ${LOCATION_ID}`);
  console.log(`Tag alvo: ${TARGET_TAG}`);
  console.log(`Workflow destino: ${TARGET_WORKFLOW_NAME}`);
  console.log(`Intervalo: ${CHECK_INTERVAL_MS / 1000}s`);
  console.log(`Janela sem resposta: ${WAIT_MINUTES} min`);
  console.log(`DRY_RUN: ${DRY_RUN ? "ativo" : "desativado"}`);

  await runCycle();
  if (RUN_ONCE) {
    console.log("Modo RUN_ONCE finalizado.");
    return;
  }
  setInterval(runCycle, CHECK_INTERVAL_MS);
}

process.on("SIGINT", () => {
  console.log("\nEncerrando monitor (SIGINT).");
  process.exit(0);
});

process.on("SIGTERM", () => {
  console.log("\nEncerrando monitor (SIGTERM).");
  process.exit(0);
});

start().catch((err) => {
  console.error(`Falha fatal: ${err.message}`);
  process.exit(1);
});
