/* global chrome, fetch */
// Único lugar que habla con el servidor local: la página de WhatsApp nunca ve la contraseña.
const ROUTES = new Set(["poll", "begin", "finish"]);

async function callServer(route, body) {
  const { address, token } = await chrome.storage.local.get(["address", "token"]);
  if (!token) return { error: "sin configurar" };
  const response = await fetch(`${address || "http://127.0.0.1:8792"}/extension/${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  return response.ok ? response.json() : { error: `respuesta ${response.status}` };
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !sender.tab || !ROUTES.has(message?.route)) return false;
  const body = message.route === "poll" ? { ...message.body, tab: sender.tab.id } : message.body;
  callServer(message.route, body).then(reply, () => reply({ error: "sin conexión" }));
  return true; // La respuesta llega después.
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") void chrome.runtime.openOptionsPage();
});
