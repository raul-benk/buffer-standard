require("dotenv").config();
const fs = require("fs");

const CONTACT_ID = "Ok3hHLqFgfs12E22nS2H";
const PIT_TOKEN = process.env.PIT_TOKEN;

if (!PIT_TOKEN) {
  throw new Error("PIT_TOKEN não encontrado no .env");
}

const URL = `https://services.leadconnectorhq.com/contacts/${CONTACT_ID}`;

async function getContact() {
  try {
    const response = await fetch(URL, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${PIT_TOKEN}`,
        "Version": "2021-07-28",
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(`Erro ${response.status}: ${await response.text()}`);
    }

    const data = await response.json();

    fs.writeFileSync("contact.json", JSON.stringify(data, null, 2), "utf-8");

    console.log("✅ Contato salvo em contact.json");
    console.log(`Nome: ${data.contact?.name}`);

  } catch (error) {
    console.error("❌ Erro:", error.message);
  }
}

getContact();