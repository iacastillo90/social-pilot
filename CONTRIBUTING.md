# Cómo contribuir a social-pilot

Gracias por tu interés en contribuir a social-pilot. Esta guía te ayuda a mantener la calidad del código y las contribuciones.

## Requisitos previos

- Node.js 24+ (gestión con `corepack`)
- pnpm 12 (usado a través de `corepack`)
- Conocimientos básicos de TypeScript

## Flujo de trabajo

1. **Fork** el repositorio.
2. **Crear una rama** con un nombre descriptivo: `feature/nombre-funcionalidad` o `fix/nombre-bug`.
3. **Realizar cambios** sin tocar `package-lock.yaml`, `pnpm-workspace.yaml` o `CHANGELOG.md`.
4. **Agregar tests** para nuevas funcionalidades.
5. **Pasar verificación**:

```bash
corepack pnpm install
corepack pnpm verify
```

6. **Commit** con mensaje claro y significativo (ver convenciones a continuación).
7. **Push** a tu fork y abrir una Pull Request.

## Convenciones de commits

Usa mensajes de commit claros y descriptivos:

- `feat:` para nuevas funcionalidades
- `fix:` para correcciones de bugs
- `docs:` para cambios en documentación
- `refactor:` para refactorizaciones
- `test:` para cambios en tests
- `chore:` para mantenimiento (sin cambios de código)

Ejemplo:

```
feat: implementar verificación de cupos por día

- Agregar función checkQuota en packages/core/src/quota.ts
- Test que verifica límite alcanzado bloquea sin consumir
- Actualizar documentación en docs/TAREAS.md
```

## Revisiones de código

- Todos los cambios pasan por revisión por al menos un maintainer.
- Se requiere `corepack pnpm verify` pasando antes de merge.
- Tests obligatorios para funcionalidades nuevas.
- Cobertura de código mínima del 80% para código nuevo.

## Reglas de estilo

- Usa TypeScript con strict mode.
- Usa Zod para validación de esquemas (`packages/core/src/schemas/`).
- Sin `any`, salvo en casos específicos documentados.
- Nombra variables de forma descriptiva (`actionId` vs `id`).

## Pruebas

```bash
# Ejecutar todos los tests
corepack pnpm test

# Con cobertura
corepack pnpm test:coverage   # la CI exige el piso de vitest.config.ts

# Componentes del dashboard: archivos .test.tsx con "// @vitest-environment happy-dom"
corepack pnpm test apps/dashboard

# Ver tests específicos
corepack pnpm test --testNamePattern "nombre del test"
```

## Preguntas frecuentes

**P: ¿Cómo agregar una nueva red social?**

R: Implementa el adaptador en `packages/adapters/` siguiendo la interfaz en `packages/adapters/types.ts`, agrega las herramientas MCP correspondientes y actualiza `docs/TAREAS.md` con la nueva fase.

**P: ¿Puedo cambiar el nombre del proyecto?**

R: El repositorio ya está nombrado como `social-pilot`. Si deseas cambiarlo, avísanos primero para actualizar referencias en la documentación.