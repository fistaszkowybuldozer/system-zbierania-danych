#!/usr/bin/env node
const { spawn } = require("child_process");
const http = require("http");
const net = require("net");

console.log("[dev-wrapper] ENV PORT =", process.env.PORT);
console.log("[dev-wrapper] ENV REPLIT_WORKFLOW_PORT =", process.env.REPLIT_WORKFLOW_PORT);
const PORT = parseInt(process.env.PORT || "9000", 10);
const METRO_PORT = PORT + 1;
console.log("[dev-wrapper] Will listen on PORT =", PORT);

const env = {
  ...process.env,
  PORT: String(METRO_PORT),
};

let metroReady = false;

const proxy = http.createServer((req, res) => {
  const options = {
    hostname: "localhost",
    port: METRO_PORT,
    path: req.url,
    method: req.method,
    headers: req.headers,
  };

  const proxyReq = http.request(options, (proxyRes) => {
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on("error", () => {
    if (!metroReady) {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("Starting...");
    } else {
      res.writeHead(502, { "Content-Type": "text/plain" });
      res.end("Metro not ready");
    }
  });

  req.pipe(proxyReq);
});

proxy.on("upgrade", (req, socket, head) => {
  const proxySocket = net.connect(METRO_PORT, "localhost", () => {
    proxySocket.write(
      `${req.method} ${req.url} HTTP/1.1\r\n` +
        Object.entries(req.headers)
          .map(([k, v]) => `${k}: ${v}`)
          .join("\r\n") +
        "\r\n\r\n"
    );
    proxySocket.write(head);
    proxySocket.pipe(socket);
    socket.pipe(proxySocket);
  });
  proxySocket.on("error", () => socket.destroy());
});

proxy.listen(PORT, () => {
  console.log(`[dev-wrapper] Health-check proxy listening on port ${PORT}`);
  console.log(`[dev-wrapper] Starting Metro on port ${METRO_PORT}...`);

  const expoEnv = {
    ...env,
    EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: process.env.CLERK_PUBLISHABLE_KEY || "",
    EXPO_PACKAGER_PROXY_URL: `https://${process.env.REPLIT_EXPO_DEV_DOMAIN || ""}`,
    EXPO_PUBLIC_DOMAIN: process.env.REPLIT_DEV_DOMAIN || "",
    EXPO_PUBLIC_REPL_ID: process.env.REPL_ID || "",
    REACT_NATIVE_PACKAGER_HOSTNAME: process.env.REPLIT_DEV_DOMAIN || "",
  };

  const metro = spawn(
    "pnpm",
    ["exec", "expo", "start", "--port", String(METRO_PORT)],
    {
      env: expoEnv,
      stdio: "inherit",
      cwd: process.cwd(),
    }
  );

  metro.on("error", (err) => {
    console.error("[dev-wrapper] Failed to start Metro:", err);
    process.exit(1);
  });

  metro.on("exit", (code) => {
    console.log(`[dev-wrapper] Metro exited with code ${code}`);
    process.exit(code || 0);
  });

  setTimeout(() => {
    metroReady = true;
  }, 10000);
});

process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
