#!/usr/bin/env node

import fs from 'fs'
import path from 'path'

const ROOT = '/home/ivan/sandbox/ivan-lab/linkedin-assistant'
const OUTPUT = '/home/ivan/sandbox/ivan-lab/linkedin-assistant/docs/ENTITIES.md'

const ENTITIES = [
  // Core entities
  { path: 'packages/core/src/schemas/tools.ts', type: 'Database Schema', desc: 'Esquemas Zod estrictos para tools MCP: QuotaAction, ActionType, PendingAction, AuditEvent, LinkedInProfile' },
  { path: 'packages/core/src/config/index.ts', type: 'Config', desc: 'Configuración tipada: zona horaria, storageDir, TTL acciones, cupos por acción' },
  { path: 'packages/core/src/types.ts', type: 'Types', desc: 'Tipos centrales: QuotaAction, ActionType, PendingAction, AuditEvent, LinkedInProfile' },
  { path: 'packages/core/src/quota/index.ts', type: 'QuotaStore', desc: 'Gestión de cupos por acción con reset por fecha local y zona horaria configurable' },
  { path: 'packages/core/src/audit/index.ts', type: 'AuditLog', desc: 'Registro append-only de transiciones de acciones (pending→approved→executed)' },
  { path: 'packages/core/src/approvals/index.ts', type: 'ApprovalsStore', desc: 'Store de acciones pendientes con hash SHA-256, TTL, transiciones atómicas' },
  { path: 'packages/core/src/errors.ts', type: 'Errors', desc: 'Errores tipados: QuotaExceeded, ActionExpired, InvalidAction, NotFound, NotImplemented' },
  
  // Adapters
  { path: 'packages/adapters/src/interfaces.ts', type: 'Adapter Interface', desc: 'Interfaces oficiales: OfficialApiAdapter, FakeAdapter, BrowserAdapter (deshabilitado)' },
  { path: 'packages/adapters/src/official-api/index.ts', type: 'OfficialApiAdapter', desc: 'Adapter LinkedIn OAuth 2.0 real con token refresh, backoff 429, payload v2/posts' },
  { path: 'packages/adapters/src/fake/index.ts', type: 'FakeAdapter', desc: 'Adapter en memoria para tests sin red externa' },
  { path: 'packages/adapters/src/browser/index.ts', type: 'BrowserAdapter', desc: 'Adapter Playwright deshabilitado (Fase B fuera de alcance)' },
  
  // MCP Server
  { path: 'packages/mcp-server/src/tools/contracts.ts', type: 'MCP Contracts', desc: 'Contratos Zod estrictos para 6 tools MCP (quota, draft_post, draft_message, draft_profile, list_pending, execute_approved)' },
  { path: 'packages/mcp-server/src/index.ts', type: 'MCP Server', desc: 'Servidor MCP con 6 tools registradas, STDIO transport' },
  
  // Scripts
  { path: 'scripts/approve.ts', type: 'CLI Approval', desc: 'CLI humana única vía de aprobación: list, show, approve, reject con auditoría' },
  
  // MCP Server (funcionalidad principal)
  { path: 'packages/mcp-server/src/index.ts', type: 'MCP Server', desc: 'Servidor MCP stdio con 6 tools: quota, draft_post, draft_message, draft_profile, list_pending, execute_approved' },
  
  // Frontend (referencia)
  { path: '../linkedin-content-draft/', type: 'Content Draft (legacy)', desc: 'Flujo de contenido previo preservado (no parte del MCP)' },
]

function generateDoc() {
  let md = `# Entidades del Proyecto - social-pilot\n\n`
  md += `Generado automáticamente: ${new Date().toISOString()}\n\n`
  md += `---\n\n`
  
  let currentCategory = ''
  
  for (const entity of ENTITIES) {
    const category = entity.type.split(' ')[0] ?? ''
    if (category !== currentCategory) {
      currentCategory = category
      md += `## ${category}\n\n`
    }
    
    const fullPath = path.join(ROOT, entity.path)
    const exists = fs.existsSync(fullPath)
    const status = exists ? '✅' : '❌'
    
    md += `### ${entity.type} ${status}\n`
    md += `- **Ruta:** \`${entity.path}\`\n`
    md += `- **Descripción:** ${entity.desc}\n\n`
  }
  
  md += `---\n\n`
  md += `Total entidades documentadas: ${ENTITIES.length}\n`
  md += `Fecha generación: ${new Date().toLocaleString()}\n`
  
  fs.writeFileSync(OUTPUT, md)
  console.log(`✅ Documentación generada en ${OUTPUT}`)
}

generateDoc()