require("dotenv").config();
const fs = require("fs");

const LOCATION_ID = "Xb9gDxwxYhdqtprGcb5E";
const TARGET_TAG = "ia - ativa";
const PIT_TOKEN = process.env.PIT_TOKEN;

if (!PIT_TOKEN) {
  throw new Error("PIT_TOKEN não encontrado no .env");
}

// endpoints
const CONTACTS_URL = "https://services.leadconnectorhq.com/contacts/search";
const CONVERSATIONS_URL =
  "https://services.leadconnectorhq.com/conversations/search";

// headers helper
const headers = (version) => ({
  Authorization: `Bearer ${PIT_TOKEN}`,
  Version: version,
  "Content-Type": "application/json",
  Accept: "application/json",
});

// ------------------ 1. CONTATOS COM TAG ------------------

async function getTaggedContactIds() {
  let page = 1;
  const pageLimit = 100;
  const ids = new Set();

  while (true) {
    const response = await fetch(CONTACTS_URL, {
      method: "POST",
      headers: headers("2021-07-28"),
      body: JSON.stringify({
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
      }),
    });

    const data = await response.json();

    const contacts =
      data.contacts || data.data?.contacts || data.data || [];

    contacts.forEach((c) => ids.add(c.id));

    console.log(`Contatos página ${page}: ${contacts.length}`);

    if (contacts.length < pageLimit) break;
    page++;
  }

  console.log(`✅ Total contatos com tag: ${ids.size}`);
  return ids;
}

// ------------------ 2. CONVERSAS INBOUND ------------------

async function getInboundConversationContactIds(taggedIds) {
  let results = new Set();
  let startAfterDate = null;

  while (true) {
    const url = new URL(CONVERSATIONS_URL);

    url.searchParams.set("locationId", LOCATION_ID);
    url.searchParams.set("limit", "100");
    url.searchParams.set("lastMessageDirection", "inbound");
    url.searchParams.set("sort", "desc");
    url.searchParams.set("sortBy", "last_message_date");

    if (startAfterDate) {
      url.searchParams.set("startAfterDate", startAfterDate);
    }

    const response = await fetch(url.toString(), {
      method: "GET",
      headers: headers("2021-04-15"),
    });

    const data = await response.json();
    const conversations = data.conversations || [];

    for (const conv of conversations) {
      if (taggedIds.has(conv.contactId)) {
        results.add(conv.contactId);
      }
    }

    console.log(
      `Conversas: ${conversations.length} | matches: ${results.size}`
    );

    if (conversations.length < 100) break;

    startAfterDate =
      conversations[conversations.length - 1]?.lastMessageDate;

    if (!startAfterDate) break;
  }

  return Array.from(results);
}

// ------------------ MAIN ------------------

async function main() {
  console.log("🔍 Buscando contatos com tag...");
  const taggedIds = await getTaggedContactIds();

  console.log("\n💬 Buscando conversas inbound...");
  const contactIds = await getInboundConversationContactIds(taggedIds);

  const output = {
    total: contactIds.length,
    contactIds,
  };

  fs.writeFileSync(
    "clientes-precisam-resposta.json",
    JSON.stringify(output, null, 2)
  );

  console.log("\n✅ FINALIZADO");
  console.log(`📊 Total: ${contactIds.length}`);
}

main().catch((err) => {
  console.error("❌ Erro:", err.message);
});