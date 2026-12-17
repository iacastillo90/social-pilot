import { z } from "zod";

import { compareProfile, INSIGHT_KINDS, PROFILE_FIELDS, type DesiredProfile } from "@social-pilot/core";

import { extractCvText } from "../cv.js";
import { HttpError, readJson, send, type Route } from "../http.js";
import { presentAction, presentPersona } from "../present.js";
import type { ApiContext } from "./context.js";

const profileUpdateSchema = z
  .object({
    name: z.string().max(120).optional(),
    headline: z.string().max(220).optional(),
    about: z.string().max(5000).optional(),
    location: z.string().max(120).optional(),
    skills: z.string().max(2000).optional(),
    links: z.string().max(1000).optional(),
  })
  .strict();

const desiredProfileSchema = z
  .object({
    headline: z.string().max(220).optional(),
    about: z.string().max(5000).optional(),
    location: z.string().max(120).optional(),
    skills: z.string().max(2000).optional(),
    roles: z.string().max(1000).optional(),
    experience: z.string().max(3000).optional(),
    topics: z.string().max(1000).optional(),
    tone: z.string().max(200).optional(),
  })
  .strict();

const personaSourcesSchema = z
  .object({
    consent: z.boolean().optional(),
    github: z.string().max(100).optional(),
    devto: z.string().max(100).optional(),
    wikipedia: z.string().max(200).optional(),
    urls: z.array(z.string().max(500)).max(10).optional(),
  })
  .strict();

const manualFindingSchema = z
  .object({
    title: z.string().min(1).max(300),
    text: z.string().min(1).max(4000),
    url: z.union([z.string().url().max(1000), z.literal("")]).optional(),
  })
  .strict();

const insightCreateSchema = z.object({ kind: z.enum(INSIGHT_KINDS), text: z.string().min(1).max(2000) }).strict();
const insightUpdateSchema = z.object({ text: z.string().min(1).max(2000) }).strict();

const planSchema = z
  .object({
    topics: z.array(z.string().max(120)).max(20).optional(),
    postsPerWeek: z.number().int().min(0).max(14).optional(),
    tone: z.string().max(500).optional(),
    audience: z.string().max(500).optional(),
    language: z.string().max(20).optional(),
  })
  .strict();

const generateDraftsSchema = z
  .object({ count: z.number().int().min(1).max(5).optional(), topic: z.string().min(1).max(120).optional() })
  .strict();

const NO_LLM = "Configura el asistente (LLM) en Ajustes > Asistente.";

function narrowProfileUpdate(body: unknown): Partial<Record<typeof PROFILE_FIELDS[number], string>> {
  const raw = body as Record<string, unknown>;
  const out: Partial<Record<typeof PROFILE_FIELDS[number], string>> = {};
  for (const field of PROFILE_FIELDS) {
    const value = raw[field];
    if (typeof value === "string") out[field] = value;
  }
  return out;
}

function narrowDesiredProfile(body: unknown): Partial<Omit<DesiredProfile, "updatedAt">> {
  const raw = body as Record<string, unknown>;
  const out: Partial<Omit<DesiredProfile, "updatedAt">> = {};
  for (const key of ["headline", "about", "location", "skills", "roles"] as const) {
    const value = raw[key];
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/** Perfil de LinkedIn: `/api/profile`, el perfil deseado y la importación del CV. */
export function profileRoutes(ctx: ApiContext): Route {
  const { deps } = ctx;
  return async ({ req, res, method, parts, path }) => {
    if (parts[1] !== "profile") return false;

    if (method === "GET" && path === "profile") {
      if (!deps.profileStore) throw new HttpError(501, "Profile store not configured");
      const profile = await deps.profileStore.get();
      send(res, 200, { profile, suggestions: compareProfile(profile) });
      return true;
    }

    if (method === "PUT" && path === "profile") {
      if (!deps.profileStore) throw new HttpError(501, "Profile store not configured");
      const body = narrowProfileUpdate(profileUpdateSchema.parse(await readJson(req)));
      const profile = await deps.profileStore.update(body, "manual");
      send(res, 200, { profile, suggestions: compareProfile(profile) });
      return true;
    }

    if (method === "PUT" && path === "profile/desired") {
      if (!deps.profileStore) throw new HttpError(501, "Profile store not configured");
      const body = narrowDesiredProfile(desiredProfileSchema.parse(await readJson(req)));
      const profile = await deps.profileStore.setDesired(body);
      send(res, 200, { profile, suggestions: compareProfile(profile) });
      return true;
    }

    if (method === "POST" && parts[2] === "cv" && parts[3] && parts.length === 4) {
      if (!deps.profileStore || !deps.mediaStore) throw new HttpError(501, "Profile or media store not configured");
      await readJson(req);
      const { asset, body } = await deps.mediaStore.read(parts[3]);
      if (asset.kind !== "cv") throw new HttpError(400, "Media asset is not a CV");
      const text = await extractCvText(body, asset.contentType, deps.cvExtractors);
      const result = await deps.profileStore.importCv(text, { mediaId: asset.id, filename: asset.filename });
      await deps.personaStore?.setCv({ text, filename: asset.filename });
      send(res, 200, { ...result, suggestions: compareProfile(result.profile) });
      return true;
    }

    return false;
  };
}

/** Perfil formal: fuentes, investigación, hallazgos, síntesis, plan editorial y borradores. */
export function personaRoutes(ctx: ApiContext): Route {
  const { deps, researcher, personaService } = ctx;
  return async ({ req, res, method, parts }) => {
    if (parts[1] !== "persona") return false;
    const store = deps.personaStore;
    if (!store) throw new HttpError(501, "Persona store not configured");
    const sub = parts.slice(2);
    const reply = async (status = 200, extra: Record<string, unknown> = {}) => {
      send(res, status, { persona: presentPersona(await store.get()), ...extra });
      return true;
    };

    if (method === "GET" && sub.length === 0) return reply();

    if (method === "PUT" && sub[0] === "sources" && sub.length === 1) {
      const body = personaSourcesSchema.parse(await readJson(req));
      await store.setSources({
        ...(body.consent !== undefined ? { consent: body.consent } : {}),
        ...(body.github !== undefined ? { github: body.github } : {}),
        ...(body.devto !== undefined ? { devto: body.devto } : {}),
        ...(body.wikipedia !== undefined ? { wikipedia: body.wikipedia } : {}),
        ...(body.urls !== undefined ? { urls: body.urls } : {}),
      });
      return reply();
    }

    if (method === "POST" && sub[0] === "research" && sub.length === 1) {
      await readJson(req);
      const persona = await store.get();
      const result = await researcher.run(persona.sources);
      if (result.sources.length > 0) await store.replaceFindings(result.sources, result.findings);
      return reply(200, { found: result.findings.length, errors: result.errors });
    }

    if (method === "POST" && sub[0] === "findings" && sub.length === 1) {
      const body = manualFindingSchema.parse(await readJson(req));
      await store.addFinding({ source: "manual", title: body.title, text: body.text, url: body.url ?? "" });
      return reply(201);
    }

    if (method === "DELETE" && sub[0] === "findings" && sub[1] && sub.length === 2) {
      await store.removeFinding(sub[1]);
      return reply();
    }

    if (method === "DELETE" && sub[0] === "cv" && sub.length === 1) {
      await store.clearCv();
      return reply();
    }

    if (method === "POST" && sub[0] === "synthesize" && sub.length === 1) {
      await readJson(req);
      if (!personaService) throw new HttpError(400, NO_LLM);
      const result = await personaService.synthesize();
      send(res, 200, { persona: presentPersona(result.persona), added: result.added, discarded: result.discarded });
      return true;
    }

    if (method === "POST" && sub[0] === "insights" && sub.length === 1) {
      const body = insightCreateSchema.parse(await readJson(req));
      await store.addInsight(body);
      return reply(201);
    }

    if (method === "PUT" && sub[0] === "insights" && sub[1] && sub.length === 2) {
      const body = insightUpdateSchema.parse(await readJson(req));
      await store.updateInsight(sub[1], body.text);
      return reply();
    }

    if (method === "DELETE" && sub[0] === "insights" && sub[1] && sub.length === 2) {
      await store.removeInsight(sub[1]);
      return reply();
    }

    if (method === "PUT" && sub[0] === "plan" && sub.length === 1) {
      const body = planSchema.parse(await readJson(req));
      await store.setPlan({
        ...(body.topics !== undefined ? { topics: body.topics } : {}),
        ...(body.postsPerWeek !== undefined ? { postsPerWeek: body.postsPerWeek } : {}),
        ...(body.tone !== undefined ? { tone: body.tone } : {}),
        ...(body.audience !== undefined ? { audience: body.audience } : {}),
        ...(body.language !== undefined ? { language: body.language } : {}),
      });
      return reply();
    }

    if (method === "POST" && sub[0] === "drafts" && sub.length === 1) {
      const body = generateDraftsSchema.parse(await readJson(req));
      if (!personaService) throw new HttpError(400, NO_LLM);
      const result = await personaService.generateDrafts({ count: body.count ?? 1, topic: body.topic });
      send(res, 201, { created: result.created.map((a) => presentAction(a)), errors: result.errors });
      return true;
    }

    throw new HttpError(404, "Not found");
  };
}
