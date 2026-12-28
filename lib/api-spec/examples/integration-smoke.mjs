const token = process.env.INTEGRATION_API_TOKEN;
if (!token) {
  console.error("Set INTEGRATION_API_TOKEN in the environment's secret manager.");
  process.exit(1);
}

const baseUrl = (process.env.INTEGRATION_API_BASE_URL ?? "http://localhost:80/api/v1")
  .replace(/\/+$/, "");
const endpoints = [
  { path: "/records?limit=1", count: (body) => body.total },
  { path: "/cases", count: (body) => body.length },
  { path: "/object-types", count: (body) => body.length },
];

for (const endpoint of endpoints) {
  let response;
  try {
    response = await fetch(`${baseUrl}${endpoint.path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      redirect: "error",
    });
  } catch {
    console.error(`${endpoint.path}: request failed`);
    process.exitCode = 1;
    continue;
  }
  if (!response.ok) {
    console.error(`${endpoint.path}: HTTP ${response.status}`);
    process.exitCode = 1;
    continue;
  }
  try {
    const body = await response.json();
    const count = endpoint.count(body);
    if (!Number.isInteger(count)) throw new Error("unexpected response");
    console.info(`${endpoint.path}: HTTP ${response.status}, ${count} result(s)`);
  } catch {
    console.error(`${endpoint.path}: invalid response`);
    process.exitCode = 1;
  }
}
