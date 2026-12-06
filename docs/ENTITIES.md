# Entidades del Proyecto - social-pilot

Generado automáticamente: 2026-12-06T04:51:05.330Z

---

## Database

### Database Schema ✅
- **Ruta:** `packages/core/src/schemas/tools.ts`
- **Descripción:** Esquemas Zod estrictos para tools MCP: QuotaAction, ActionType, PendingAction, AuditEvent, LinkedInProfile

## Config

### Config ✅
- **Ruta:** `packages/core/src/config/index.ts`
- **Descripción:** Configuración tipada: zona horaria, storageDir, TTL acciones, cupos por acción

## Types

### Types ✅
- **Ruta:** `packages/core/src/types.ts`
- **Descripción:** Tipos centrales: QuotaAction, ActionType, PendingAction, AuditEvent, LinkedInProfile

## QuotaStore

### QuotaStore ✅
- **Ruta:** `packages/core/src/quota/index.ts`
- **Descripción:** Gestión de cupos por acción con reset por fecha local y zona horaria configurable

## AuditLog

### AuditLog ✅
- **Ruta:** `packages/core/src/audit/index.ts`
- **Descripción:** Registro append-only de transiciones de acciones (pending→approved→executed)

## ApprovalsStore

### ApprovalsStore ✅
- **Ruta:** `packages/core/src/approvals/index.ts`
- **Descripción:** Store de acciones pendientes con hash SHA-256, TTL, transiciones atómicas

## Errors

### Errors ✅
- **Ruta:** `packages/core/src/errors.ts`
- **Descripción:** Errores tipados: QuotaExceeded, ActionExpired, InvalidAction, NotFound, NotImplemented

## Adapter

### Adapter Interface ✅
- **Ruta:** `packages/adapters/src/interfaces.ts`
- **Descripción:** Interfaces oficiales: OfficialApiAdapter, FakeAdapter, BrowserAdapter (deshabilitado)

## OfficialApiAdapter

### OfficialApiAdapter ✅
- **Ruta:** `packages/adapters/src/official-api/index.ts`
- **Descripción:** Adapter LinkedIn OAuth 2.0 real con token refresh, backoff 429, payload v2/posts

## FakeAdapter

### FakeAdapter ✅
- **Ruta:** `packages/adapters/src/fake/index.ts`
- **Descripción:** Adapter en memoria para tests sin red externa

## BrowserAdapter

### BrowserAdapter ✅
- **Ruta:** `packages/adapters/src/browser/index.ts`
- **Descripción:** Adapter Playwright deshabilitado (Fase B fuera de alcance)

## MCP

### MCP Contracts ✅
- **Ruta:** `packages/mcp-server/src/tools/contracts.ts`
- **Descripción:** Contratos Zod estrictos para 6 tools MCP (quota, draft_post, draft_message, draft_profile, list_pending, execute_approved)

### MCP Server ✅
- **Ruta:** `packages/mcp-server/src/index.ts`
- **Descripción:** Servidor MCP con 6 tools registradas, STDIO transport

## CLI

### CLI Approval ✅
- **Ruta:** `scripts/approve.ts`
- **Descripción:** CLI humana única vía de aprobación: list, show, approve, reject con auditoría

## MCP

### MCP Server ✅
- **Ruta:** `packages/mcp-server/src/index.ts`
- **Descripción:** Servidor MCP stdio con 6 tools: quota, draft_post, draft_message, draft_profile, list_pending, execute_approved

## Content

### Content Draft (legacy) ✅
- **Ruta:** `../linkedin-content-draft/`
- **Descripción:** Flujo de contenido previo preservado (no parte del MCP)

---

Total entidades documentadas: 16
Fecha generación: 12/6/2026, 1:51:05 AM
