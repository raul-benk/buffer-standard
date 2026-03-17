require("dotenv").config();
const fs = require("fs");
const path = require("path");

const PIT_TOKEN = process.env.PIT_TOKEN;
const LOCATION_ID = process.env.LOCATION_ID || "Xb9gDxwxYhdqtprGcb5E";
const OUTPUT_FILE = path.resolve(__dirname, "custom-fields-map.json");
const OUTPUT_FILTERED_FILE = path.resolve(
  __dirname,
  "custom-fields-mensagem-recente.json"
);
const OBJECT_KEYS = (process.env.CUSTOM_FIELD_OBJECT_KEYS || "contact,business,opportunity")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);
const FILTER_KEY_CONTAINS = (process.env.FILTER_KEY_CONTAINS || "").trim();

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

async function requestJson(url, { method = "GET", version = "2021-07-28" } = {}) {
  const response = await fetch(url, {
    method,
    headers: headers(version),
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
    throw new Error(`HTTP ${response.status}: ${text || "sem detalhes"}`);
  }

  return json;
}

function normalizeField(field, source, objectKey = null) {
  return {
    source,
    objectKey,
    id: field.id || field._id || null,
    name: field.name || field.label || null,
    key: field.key || field.fieldKey || field.slug || null,
    fieldType: field.fieldType || field.dataType || field.type || null,
    placeholder: field.placeholder || null,
    description: field.description || null,
  };
}

async function getLocationCustomFields() {
  const url = `https://services.leadconnectorhq.com/locations/${LOCATION_ID}/customFields`;
  const data = await requestJson(url, {
    method: "GET",
    version: "2021-07-28",
  });
  const fields = data?.customFields || data?.fields || data?.data || [];
  return fields.map((field) => normalizeField(field, "location-v1", "contact"));
}

async function getV2ByObjectKey(objectKey) {
  const base = `https://services.leadconnectorhq.com/custom-fields/object-key/${encodeURIComponent(
    objectKey
  )}`;

  const candidateUrls = [
    `${base}?locationId=${encodeURIComponent(LOCATION_ID)}`,
    base,
  ];

  let lastError = null;
  for (const url of candidateUrls) {
    try {
      const data = await requestJson(url, {
        method: "GET",
        version: "2021-07-28",
      });
      const fields = data?.customFields || data?.fields || data?.data || [];
      return {
        objectKey,
        ok: true,
        fields: fields.map((field) => normalizeField(field, "custom-fields-v2", objectKey)),
      };
    } catch (error) {
      lastError = error;
    }
  }

  return {
    objectKey,
    ok: false,
    error: lastError ? lastError.message : "erro desconhecido",
    fields: [],
  };
}

async function main() {
  console.log(`Mapeando custom fields da location ${LOCATION_ID}...`);

  const locationFields = await getLocationCustomFields();

  const v2Results = [];
  for (const objectKey of OBJECT_KEYS) {
    const result = await getV2ByObjectKey(objectKey);
    v2Results.push(result);
  }

  const allFields = [...locationFields, ...v2Results.flatMap((item) => item.fields)];
  const filteredFields = FILTER_KEY_CONTAINS
    ? allFields.filter((field) => String(field.key || "").includes(FILTER_KEY_CONTAINS))
    : allFields;

  const output = {
    generatedAt: new Date().toISOString(),
    locationId: LOCATION_ID,
    objectKeysRequestedInV2: OBJECT_KEYS,
    summary: {
      total: filteredFields.length,
      totalBeforeFilter: allFields.length,
      filterKeyContains: FILTER_KEY_CONTAINS || null,
      locationV1Count: locationFields.length,
      v2ByObjectKey: v2Results.map((item) => ({
        objectKey: item.objectKey,
        ok: item.ok,
        count: item.fields.length,
        error: item.error || null,
      })),
    },
    fields: filteredFields,
  };

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(output, null, 2), "utf-8");
  if (FILTER_KEY_CONTAINS) {
    fs.writeFileSync(OUTPUT_FILTERED_FILE, JSON.stringify(output, null, 2), "utf-8");
  }

  console.log(`Arquivo gerado: ${OUTPUT_FILE}`);
  if (FILTER_KEY_CONTAINS) {
    console.log(`Arquivo filtrado: ${OUTPUT_FILTERED_FILE}`);
  }
  console.log(`Total de campos mapeados: ${output.summary.total}`);
  console.log(`- v1 (location/contact): ${output.summary.locationV1Count}`);
  for (const item of output.summary.v2ByObjectKey) {
    console.log(
      `- v2 (${item.objectKey}): ${item.count} ${item.ok ? "" : `(erro: ${item.error})`}`
    );
  }
}

main().catch((error) => {
  console.error(`Erro ao mapear custom fields: ${error.message}`);
  process.exit(1);
});
