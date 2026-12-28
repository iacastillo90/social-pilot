#pragma once
/*
 * Recordatorios que el equipo guarda para avisar aunque se quede sin conexión.
 * El servidor manda la lista de los próximos (`reminders`); si a la hora de uno
 * el equipo no está conectado, suena una campana y lo anota como sonado para
 * contárselo al servidor al volver (`fired` en `auth`). Lógica pura: sin ESP-IDF.
 */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define SP_REM_MAX 16
#define SP_REM_ID_LEN 64
#define SP_REM_TEXT_LEN 96

typedef struct {
    char id[SP_REM_ID_LEN];     /* "<recordatorio>@<hora ISO>", como lo mandó el servidor */
    int64_t at;                 /* segundos desde 1970 (UTC) */
    char text[SP_REM_TEXT_LEN]; /* UTF-8, para el registro: sin conexión no hay voz */
} sp_reminder_t;

typedef struct {
    uint32_t version;
    int32_t count;
    sp_reminder_t items[SP_REM_MAX];
    int32_t fired_count;
    char fired[SP_REM_MAX][SP_REM_ID_LEN];
} sp_reminders_t;

#define SP_REM_VERSION 1u

void sp_rem_init(sp_reminders_t *r);

/* false si `version`, los contadores o los textos no tienen sentido (datos viejos o rotos de NVS). */
bool sp_rem_valid(const sp_reminders_t *r);

/* Arma un recordatorio; false si el id está vacío o no entra. El texto se recorta sin romper UTF-8. */
bool sp_rem_make(sp_reminder_t *out, const char *id, int64_t at, const char *text);

/* Reemplaza la lista por la del servidor, ordenada por hora. Lo que no entra se descarta.
 * Los ya sonados sin conexión no se vuelven a agregar, y los que vencieron a `now` se conservan: el servidor los
 * saca de la lista al llegar la hora, antes de decirlos. Devuelve cuántos quedaron. */
int sp_rem_replace(sp_reminders_t *r, const sp_reminder_t *items, int n, int64_t now);

/*
 * Saca los que ya vencieron a `now`. Con `offline`, los que vencieron hace menos de
 * `max_late_s` se copian a `out` (hasta `max`) y quedan anotados como sonados; los más
 * viejos (el equipo estuvo apagado) se descartan sin sonar. Conectado no suena nada (lo
 * dice el servidor), pero cada uno se guarda SP_REM_CONFIRM_S más: si en ese tiempo se
 * descubre que la conexión estaba muerta, suena. Devuelve cuántos copió a `out`.
 */
#define SP_REM_CONFIRM_S 120
int sp_rem_take_due(sp_reminders_t *r, int64_t now, bool offline, int64_t max_late_s, sp_reminder_t *out, int max);

/* El servidor terminó de decir el recordatorio `reminder` (la parte del id antes de "@"): sus veces vencidas a
 * `now`, con unos segundos de margen entre los relojes, ya no suenan aquí. */
void sp_rem_told(sp_reminders_t *r, const char *reminder, int64_t now);

/* Ids sonados sin conexión que todavía no se informaron. */
int sp_rem_fired(const sp_reminders_t *r, const char **ids, int max);
void sp_rem_clear_fired(sp_reminders_t *r);

/* Hora del próximo, o 0 si no hay ninguno. */
int64_t sp_rem_next_at(const sp_reminders_t *r);

/* Un reloj con fecha real (después de 2024): sin eso no se puede saber si algo venció. */
bool sp_clock_valid(int64_t now);

#ifdef __cplusplus
}
#endif
