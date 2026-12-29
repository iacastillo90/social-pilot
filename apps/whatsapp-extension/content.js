/* global chrome, location, setTimeout, SocialPilotWhatsApp */
// Pregunta al servidor local si hay un mensaje aprobado y lo envía por esta pestaña.
(async () => {
  const ask = (route, body) => chrome.runtime.sendMessage({ route, body });
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const page = SocialPilotWhatsApp;

  for (;;) {
    let answer;
    try {
      answer = await ask("poll", { state: page.pageState() });
    } catch {
      if (!chrome.runtime?.id) return; // La extensión se actualizó o se quitó: esta copia ya no sirve.
    }
    if (!answer || answer.error) {
      await pause(10_000);
      continue;
    }
    const job = answer.job;
    if (!job) continue;

    if (!job.opened) {
      if (page.composeText()) {
        await ask("finish", { id: job.id, outcome: "failed", detail: "Tienes un mensaje a medio escribir en WhatsApp Web: envíalo o bórralo primero." });
        continue;
      }
      // Dirección oficial: abre el chat de ese número con el texto puesto. La página se recarga y sigue abajo.
      location.assign(`${location.origin}/send?phone=${job.to}&text=${encodeURIComponent(job.text)}`);
      return;
    }
    const result = await page.deliver(job, async () => (await ask("begin", { id: job.id }))?.ok === true);
    await ask("finish", { id: job.id, ...result }).catch(() => undefined);
  }
})();
