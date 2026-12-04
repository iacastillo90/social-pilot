# Browser Automation Skill

**Trigger:** "abrir navegador", "ver página", "chequear UI", "verificar renderizado", "console errors", "failed network", "hacer clic", "rellenar formulario"

## Uso

Este skill está deshabilitado para uso en el repositorio `linkedin-assistant`.

**Razón:** La automatización por navegador está prohibida por los Términos de Servicio de LinkedIn, Meta, TikTok y otras redes sociales. El adapter de navegador (`packages/adapters/src/browser/`) está desactivado por diseño.

## Alternativas

- **para verificar UI de apps propios:** usa [browser-automation] de opencode si tu flujo de trabajo lo permite
- **para verificar OpenCode/Paperclip:** la CLI responde correctamente y los endpoints están operativos
- **para verificar redes sociales:** usa las APIs oficiales implementadas en los adapters correspondientes

## Nota de seguridad

Nunca uses este skill para interactuar con cuentas de redes sociales que no sean tuyas. El uso de bots automatizados puede violar los Términos de Servicio y resultar en prohibición de la cuenta.