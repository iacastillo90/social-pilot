/* global chrome, document, fetch */
const field = (id) => document.getElementById(id);
const ALLOWED = /^http:\/\/(127\.0\.0\.1|localhost|172\.17\.0\.1)(:\d+)?$/;

chrome.storage.local.get(["address", "token"]).then(({ address, token }) => {
  field("address").value = address ?? "http://127.0.0.1:8792";
  field("token").value = token ?? "";
});

field("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const address = field("address").value.trim().replace(/\/+$/, "");
  const token = field("token").value.trim();
  if (!ALLOWED.test(address)) {
    field("result").textContent = "La dirección tiene que ser de este computador, por ejemplo http://127.0.0.1:8792.";
    return;
  }
  await chrome.storage.local.set({ address, token });
  try {
    // Un id que no existe: prueba la contraseña sin tocar ningún mensaje.
    const response = await fetch(`${address}/extension/begin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ id: "prueba" }),
    });
    field("result").textContent = response.ok ? "Conectado. Recarga la pestaña de WhatsApp Web." : "El servidor respondió, pero la contraseña no es correcta.";
  } catch {
    field("result").textContent = "Guardado, pero el servidor no responde. ¿Está corriendo corepack pnpm start:whatsapp?";
  }
});
