/*
 * Habilidades que vienen con social-pilot. Se pueden apagar o reemplazar con
 * una propia del mismo nombre desde Ajustes > Habilidades.
 */

export const BUILTIN_SKILLS: readonly string[] = [
  `---
name: post-linkedin
description: Para escribir, mejorar o acortar una publicación de LinkedIn o de otra red profesional.
---
# Publicación para LinkedIn

1. Leé el perfil con \`linkedin_get_persona\` para usar su tono, sus temas y su público. Si no hay perfil, preguntá una sola cosa: para quién es.
2. Estructura:
   - Primera línea que se entienda sola y dé ganas de seguir (una pregunta, un dato o una tensión). Nada de "Estoy feliz de anunciar".
   - Dos o tres párrafos cortos, de una idea cada uno, con un ejemplo concreto de su experiencia.
   - Cierre con una pregunta o un llamado a la acción claro.
3. Hasta 1300 caracteres, sin emojis de relleno y con 3 hashtags como mucho, al final.
4. No inventes logros, cifras ni nombres: si falta un dato, dejá un [corchete] para que lo complete.
5. Creá el borrador con \`linkedin_draft_post\` (o \`social_draft_post\` para otra red) y decí que quedó en la cola para aprobar: nunca digas que se publicó.
`,
  `---
name: resumen-del-dia
description: Para resumir el día o la mañana de la persona, o contestar "qué tengo hoy".
---
# Resumen del día

1. Consultá la agenda de hoy (\`agenda_list\`), las tareas abiertas (\`tasks_list\`) y los recordatorios pendientes (\`reminders_list\`).
2. Ordená así: primero lo que vence o empieza en las próximas horas, después el resto de la agenda con su hora y al final las tareas, las vencidas primero.
3. Como mucho 8 líneas. Por voz o Telegram, frases cortas y sin listas largas.
4. Si hay dos cosas a la misma hora, decilo.
5. Cerrá con una sola sugerencia útil (por ejemplo, qué tarea encarar primero) y no agregues nada que no esté en los datos.
`,
  `---
name: planificar-semana
description: Para ordenar la semana, repartir tareas en días u horarios o armar un plan de trabajo.
---
# Planificar la semana

1. Mirá la agenda de los próximos 7 días (\`agenda_list\`) y las tareas abiertas (\`tasks_list\`), y revisá en la memoria central cómo le gusta trabajar.
2. Proponé bloques concretos (día y hora) para las tareas con fecha o prioridad alta, respetando lo que ya está agendado y dejando aire entre bloques.
3. Mostrá el plan en una lista corta por día y preguntá si lo agendás.
4. Solo con un sí, creá los bloques con \`event_create\`, de a uno, y anotá en el registro del día que se armó el plan.
`,
];
