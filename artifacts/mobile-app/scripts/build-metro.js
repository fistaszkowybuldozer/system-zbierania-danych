const net = require("node:net");

// Let the OS choose an unused port rather than borrowing a preview server.
async function findAvailablePort() {
  const server = net.createServer();
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function checkMetroHealth(metroUrl) {
  try {
    const response = await fetch(new URL("/status", metroUrl), {
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    return response.ok &&
      (await response.text()).trim() === "packager-status:running";
  } catch {
    return false;
  }
}

function createMetroEnvironment(env, port) {
  const buildEnv = { ...env, CI: "1", PORT: String(port) };
  // The managed Expo preview's advertised host must not leak into build
  // manifests or asset URLs. This process is local and owned by the build.
  delete buildEnv.EXPO_PACKAGER_PROXY_URL;
  delete buildEnv.REACT_NATIVE_PACKAGER_HOSTNAME;
  delete buildEnv.RCT_METRO_PORT;
  return buildEnv;
}

module.exports = { findAvailablePort, checkMetroHealth, createMetroEnvironment };
