#!/usr/bin/env node
/**
 * Carga datos de ejemplo en el almacenamiento local para ver el dashboard con
 * contenido: dos borradores de publicación pendientes, respuestas redactadas,
 * cambios de perfil sugeridos y un perfil base con metas. No llama a LinkedIn ni aprueba nada.
 *
 *   corepack pnpm run seed:demo
 *   docker compose exec backend node packages/api/dist/seed-demo.js
 */
import {
  ActionService,
  createApprovalsStore,
  createAuditLog,
  createDraftLog,
  createProfileStore,
  createQuotaStore,
  loadConfig,
} from "@social-pilot/core";

const service = new ActionService({
  approvalsStore: createApprovalsStore(),
  auditLog: createAuditLog(),
  quotaStore: createQuotaStore(),
  draftLog: createDraftLog(),
});

await service.draftPost({
  visibility: "PUBLIC",
  text:
    "[Ejemplo] Esta semana terminé de montar un asistente que redacta publicaciones, pero no publica nada sin mi aprobación.\n\n" +
    "Lo más útil no fue la IA, sino el registro de auditoría: cada borrador, decisión y publicación queda anotado.",
});
await service.draftPost({
  visibility: "CONNECTIONS",
  text: "[Ejemplo] ¿Qué herramienta usan para medir cuánto tiempo les toma revisar código? Busco ideas para mi equipo.",
});
await service.draftMessageReply({
  threadId: "demo-1",
  message: "[Ejemplo] Gracias por escribir. Me encantaría conversar sobre el proyecto la próxima semana.",
  tone: "warm",
  contactName: "Camila (ejemplo)",
  receivedMessage: "[Ejemplo] Hola, vi tu publicación sobre agentes. ¿Te interesaría conversar sobre un proyecto?",
});
await service.draftProfileUpdate({
  section: "headline",
  proposedText: "[Ejemplo] Ingeniero de software · IoT y automatización con agentes",
  currentText: "[Ejemplo] Ingeniero de software",
  rationale: "Ejemplo: resume en una línea los dos temas que más publicas.",
});

const profileStore = createProfileStore();
await profileStore.update(
  {
    name: "Iván Castillo",
    headline: "Software Engineer · Node.js & TypeScript",
    about: "Desarrollador enfocado en automatización y herramientas para equipos.",
    location: "Santiago, Chile",
    skills: "TypeScript, Node.js, Docker",
  },
  "manual",
);
await profileStore.setDesired({
  headline: "Senior Software Architect · Distributed Systems & AI Agents",
  about: "Arquitecto de software enfocado en sistemas distribuidos, agentes e infraestructura confiable.",
  location: "Santiago, Chile",
  skills: "TypeScript, Node.js, Docker, MinIO, AI Agents",
  roles: "Software Architecture, AI Platform",
});

console.log(`Datos de ejemplo cargados en ${loadConfig().storageDir}`);
