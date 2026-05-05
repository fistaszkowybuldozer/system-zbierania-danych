#!/usr/bin/env node
const http = require("http");

const PORT = parseInt(process.env.PORT || "9000", 10);

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("ok");
});

server.listen(PORT, () => {
  console.log(`[mobile-app] Health check server running on port ${PORT}`);
  console.log(
    `[mobile-app] Expo Metro bundler runs in a separate workflow (see 'Expo Metro' workflow for QR code)`
  );
});

process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
