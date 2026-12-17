---
name: adapters
description: Use when changing the official LinkedIn API adapter, the fake adapter, or the disabled browser adapter.
---

# Adapters

## Cuándo usar

Cambios en `packages/adapters/src`.

## Reglas

- `OfficialApiAdapter` usa solo la API oficial y el scope `w_member_social`.
- El token se carga desde el entorno o un archivo local fuera del repo. Nunca se loguea.
- La publicación real solo ocurre al ejecutar una acción `approved`.
- `FakeAdapter` es solo para tests.
- No hay adaptador de navegador: nada publica imitando a una persona en la web.
- Sin llamadas reales a LinkedIn en tests.

## Flujo

1. Definir o ajustar la interfaz.
2. Test con `FakeAdapter`.
3. Implementar el adapter oficial.
4. Ejecutar `corepack pnpm verify`.

## Prohibido

- Playwright o automatización de navegador.
- Enviar mensajes o invitaciones por API no oficial.
- Simular éxito cuando falta el token.
- Imprimir tokens o payloads sensibles.
