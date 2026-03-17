const fs = require("fs");
const path = require("path");

const LOCATION_ID = "Xb9gDxwxYhdqtprGcb5E";

function loadEnvFile() {
  const envPath = path.resolve(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;

  const envContent = fs.readFileSync(envPath, "utf-8");
  for (const line of envContent.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) continue;

    const key = trimmed.slice(0, separatorIndex).trim();
    const value = trimmed.slice(separatorIndex + 1).trim();

    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile();
const PIT_TOKEN = process.env.PIT_TOKEN;

const URL = `https://services.leadconnectorhq.com/workflows/?locationId=${LOCATION_ID}`;
const ALLOWED_WORKFLOW_NAMES = new Set([
  "Follow-Ups",
  "TESTES",
  "1A - Atualização do contexto",
  "1B - Normalização dos campos essenciais",
  "1C - Início manual",
  "1D - Remoção dos fluxos",
  "2A - Analista Emocional",
  "2B - Analista de Dados",
  "3A - Gateway de Agentes",
  "4A - Maestro",
  "4B - Agendador",
  "4C - Professor",
  "5A - Comunicador",
  "TEST HL",
  "delete_contact.cmd",
  "slots-horarios.config",
  "test.cmd",
]);

async function fetchWorkflows() {
  try {
    if (!PIT_TOKEN) {
      throw new Error("PIT_TOKEN não encontrado. Defina no arquivo .env.");
    }

    const response = await fetch(URL, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${PIT_TOKEN}`,
        "Version": "2021-07-28",
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(`Erro: ${response.status} - ${await response.text()}`);
    }

    const data = await response.json();
    const workflows = data.workflows || [];
    const filteredWorkflows = workflows.filter((workflow) =>
      ALLOWED_WORKFLOW_NAMES.has(workflow.name)
    );
    const filteredData = {
      ...data,
      workflows: filteredWorkflows,
    };

    fs.writeFileSync("workflows.json", JSON.stringify(filteredData, null, 2), "utf-8");

    console.log("✅ Workflows salvos em workflows.json");
    console.log(`Total filtrado: ${filteredWorkflows.length}`);

  } catch (error) {
    console.error("❌ Erro ao buscar workflows:", error.message);
  }
}

fetchWorkflows();
