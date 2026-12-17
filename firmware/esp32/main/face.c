#include "face.h"

#include <stdlib.h>
#include <string.h>

static void px(uint8_t *fb, int x, int y, bool on)
{
    if (x < 0 || x >= SP_FACE_W || y < 0 || y >= SP_FACE_H) return;
    uint8_t *b = &fb[(y / 8) * SP_FACE_W + x];
    const uint8_t bit = (uint8_t)(1u << (y % 8));
    if (on) *b |= bit;
    else *b &= (uint8_t)~bit;
}

bool sp_face_pixel(const uint8_t *fb, int x, int y)
{
    if (x < 0 || x >= SP_FACE_W || y < 0 || y >= SP_FACE_H) return false;
    return (fb[(y / 8) * SP_FACE_W + x] >> (y % 8)) & 1u;
}

static void rect(uint8_t *fb, int x, int y, int w, int h, bool on)
{
    for (int j = y; j < y + h; j++) {
        for (int i = x; i < x + w; i++) px(fb, i, j, on);
    }
}

/* Elipse rellena con centro (cx, cy) y radios rx, ry. */
static void ellipse(uint8_t *fb, int cx, int cy, int rx, int ry, bool on)
{
    if (rx <= 0 || ry <= 0) return;
    for (int j = -ry; j <= ry; j++) {
        for (int i = -rx; i <= rx; i++) {
            if ((long)i * i * ry * ry + (long)j * j * rx * rx <= (long)rx * rx * ry * ry) px(fb, cx + i, cy + j, on);
        }
    }
}

static void line(uint8_t *fb, int x0, int y0, int x1, int y1, int thick)
{
    const int dx = abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
    const int dy = -abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    int err = dx + dy;
    for (;;) {
        rect(fb, x0 - thick / 2, y0 - thick / 2, thick, thick, true);
        if (x0 == x1 && y0 == y1) break;
        const int e2 = 2 * err;
        if (e2 >= dy) {
            err += dy;
            x0 += sx;
        }
        if (e2 <= dx) {
            err += dx;
            y0 += sy;
        }
    }
}

/* Media elipse hueca hacia abajo (sonrisa) o hacia arriba. */
static void arc(uint8_t *fb, int cx, int cy, int rx, int ry, bool down)
{
    ellipse(fb, cx, cy, rx, ry, true);
    ellipse(fb, cx, cy, rx - 3, ry - 3, false);
    /* Se borra la mitad que no va. */
    if (down) rect(fb, cx - rx - 1, cy - ry - 1, 2 * rx + 3, ry + 1, false);
    else rect(fb, cx - rx - 1, cy + 1, 2 * rx + 3, ry + 1, false);
}

static void bell_icon(uint8_t *fb, int cx, int top, int size, int swing)
{
    const int w = size, h = size;
    /* Cuerpo: un domo y un borde ancho, inclinados con `swing`. */
    ellipse(fb, cx + swing / 2, top + h / 3, w / 3, h / 3, true);
    rect(fb, cx - w / 3 + swing, top + h / 3, 2 * (w / 3) + 1, h / 3, true);
    rect(fb, cx - w / 2 + swing, top + 2 * h / 3, w + 1, h / 8 + 1, true);
    ellipse(fb, cx + swing, top + h - h / 12, h / 10 + 1, h / 10 + 1, true); /* badajo */
    rect(fb, cx - 1 + swing / 3, top - h / 10, 3, h / 10 + 1, true);         /* argolla */
}

static void eyes(uint8_t *fb, int dx, int dy, int rx, int ry)
{
    ellipse(fb, 40 + dx, 24 + dy, rx, ry, true);
    ellipse(fb, 88 + dx, 24 + dy, rx, ry, true);
}

static void closed_eyes(uint8_t *fb)
{
    rect(fb, 28, 25, 24, 3, true);
    rect(fb, 76, 25, 24, 3, true);
}

/* Parpadea 150 ms cada 4 s. */
static bool blinking(uint32_t t)
{
    return (t % 4000) < 150;
}

void sp_face_render(uint8_t *fb, sp_face_t face, uint32_t t, bool bell)
{
    memset(fb, 0, SP_FACE_BYTES);
    switch (face) {
    case SP_FACE_SLEEP:
        closed_eyes(fb);
        rect(fb, 56, 48, 16, 3, true);
        /* Una "z" chica que sube. */
        {
            const int z = (int)((t / 500) % 3);
            line(fb, 104, 12 - z * 3, 112, 12 - z * 3, 2);
            line(fb, 112, 12 - z * 3, 104, 20 - z * 3, 2);
            line(fb, 104, 20 - z * 3, 112, 20 - z * 3, 2);
        }
        break;
    case SP_FACE_IDLE:
        if (blinking(t)) closed_eyes(fb);
        else eyes(fb, 0, 0, 9, 11);
        arc(fb, 64, 42, 14, 10, true);
        break;
    case SP_FACE_LISTENING:
        if (blinking(t)) closed_eyes(fb);
        else eyes(fb, 0, -1, 11, 13);
        ellipse(fb, 64, 50, 6, 5, true);
        ellipse(fb, 64, 50, 3, 2, false);
        break;
    case SP_FACE_THINKING:
        eyes(fb, 6, -6, 8, 9);
        rect(fb, 54, 48, 20, 3, true);
        for (int i = 0; i <= (int)((t / 300) % 4) && i < 3; i++) ellipse(fb, 100 + i * 8, 52, 2, 2, true);
        break;
    case SP_FACE_SPEAKING: {
        if (blinking(t)) closed_eyes(fb);
        else eyes(fb, 0, 0, 9, 11);
        static const int open[6] = {2, 5, 8, 6, 3, 7};
        const int h = open[(t / 120) % 6];
        ellipse(fb, 64, 48, 12, h, true);
        if (h > 3) ellipse(fb, 64, 48, 9, h - 3, false);
        break;
    }
    case SP_FACE_CONFIRM:
        eyes(fb, 0, 2, 9, 10);
        line(fb, 30, 8, 50, 4, 3);
        line(fb, 78, 4, 98, 8, 3);
        rect(fb, 52, 48, 24, 3, true);
        break;
    case SP_FACE_PENDING:
        if (blinking(t)) closed_eyes(fb);
        else eyes(fb, 0, 0, 9, 11);
        rect(fb, 54, 46, 20, 3, true);
        if ((t / 500) % 2 == 0) {
            rect(fb, 112, 4, 4, 14, true); /* "!" */
            rect(fb, 112, 21, 4, 4, true);
        }
        break;
    case SP_FACE_ERROR:
        line(fb, 32, 16, 48, 32, 3);
        line(fb, 48, 16, 32, 32, 3);
        line(fb, 80, 16, 96, 32, 3);
        line(fb, 96, 16, 80, 32, 3);
        arc(fb, 64, 54, 14, 9, false);
        break;
    case SP_FACE_SETUP:
        /* Llave: una cabeza redonda con agujero y un mango con dientes. */
        ellipse(fb, 40, 32, 14, 14, true);
        ellipse(fb, 40, 32, 6, 6, false);
        rect(fb, 52, 29, 52, 7, true);
        rect(fb, 92, 36, 5, 9, true);
        rect(fb, 80, 36, 5, 6, true);
        break;
    case SP_FACE_REMINDER: {
        static const int swing[4] = {-4, 0, 4, 0};
        bell_icon(fb, 64, 8, 48, swing[(t / 150) % 4]);
        break;
    }
    }
    if (bell && face != SP_FACE_REMINDER) bell_icon(fb, 116, 2, 14, 0);
}
