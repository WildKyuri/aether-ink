# Entrada de lápiz

Diagnóstico de la tableta XP-Pen Star 06 en Aether Ink, correcciones aplicadas y lo que queda
por comprobar a mano. Fase 1.1.

## Entorno medido

| Dato | Valor |
| --- | --- |
| Sistema | Arch Linux, kernel 7.3.6-arch1-2 |
| Sesión | Hyprland, `XDG_SESSION_TYPE=wayland`, `WAYLAND_DISPLAY=wayland-1`, `DISPLAY=:1` |
| Tableta | `XP-PEN STAR 06 Pen` (`28bd:0078`, nodos `XP-Pen Pen`, `XP-Pen Mouse`, `XP-Pen Eraser`) |
| Electron | 33.4.11 |
| Chromium | 130.0.6723.191 |

La tableta funciona en Caelestia-Ink dentro de Obsidian y en Lorien. Obsidian en Linux arranca
por XWayland; Lorien usa GTK4. Es decir: los dos casos que funcionan no usan el backend Wayland
nativo de Chromium.

## Causa identificada

Con `WAYLAND_DEBUG=1` y `--ozone-platform=wayland`, el cliente Wayland de Chromium que crea
nuestra ventana recibe el anuncio del protocolo de tabletas pero **no se suscribe a él**:

```
wl_registry#2.global(34, "zwp_tablet_manager_v2", 1)     ← Hyprland anuncia el protocolo
-> xdg_toplevel#48.set_app_id("Aether Ink")              ← esta conexión es la ventana
```

En todo el registro no hay ningún `bind(34, "zwp_tablet_manager_v2", …)` en esa conexión. El
único `bind` de ese global pertenece a otra conexión del mismo proceso (la que además usa
`zxdg_exporter_v2`/`zxdg_importer_v2`, es decir GTK4, que Electron carga para sus diálogos); esa
conexión recibe los `tablet_added` de la tableta pero no dibuja ninguna de nuestras ventanas.

Consecuencia: en Wayland nativo los eventos del lápiz (protocolo `zwp_tablet_v2`) no llegan al
renderer. Hyprland no convierte las herramientas de tableta en un puntero emulado, así que
tampoco hay `pointermove`/`pointerdown` de respaldo. El ratón sí dibuja porque viaja por
`wl_pointer`, que Chromium sí implementa. Encaja con lo observado: ratón bien, lápiz nada.

Bajo XWayland el lápiz aparece como dispositivo XInput2 (`xwayland-tablet stylus`) y Chromium
lee esa vía, que es la que usan Obsidian y Caelestia-Ink. Comprobado que
`--ozone-platform=x11` deja la ventana en X11: en el registro Wayland no aparece ni un
`set_app_id` (ninguna conexión Wayland posee la ventana).

## Diferencias de la migración corregidas

Estas son del código de Aether Ink, no de Electron. Cualquiera de ellas rompía el trazo aunque
el evento llegase:

1. **Filtro por `target`.** `isInsideDrawing` exigía `host.contains(event.target)`. Chromium
   enruta algunos eventos de tableta a la raíz de la ventana (`body`/`html`) en vez del canvas
   bajo el lápiz; esos eventos se descartaban y el ratón seguía dibujando. Ahora la superficie
   acepta también un evento llegado a la raíz si sus coordenadas caen dentro de su caja, y sigue
   rechazando lo que está sobre interfaz flotante (diálogos, menús).
2. **`getCoalescedEvents()` sin protección.** Podía devolver `[]` (caso normal en `pointerdown`)
   o lanzar; el `catch` no existía. Ahora una función única decide las muestras
   (`src/core/pointer-samples.ts`) con respaldo al propio evento.
3. **Sin captura de puntero.** El trazo dependía de que el lápiz no saliera de la ventana. Ahora
   la superficie captura el puntero al empezar, lo libera al terminar y cierra el trazo si la
   captura se pierde.
4. **Trazo sin dueño.** Cualquier `pointerup` podía cerrar el trazo de otro puntero. Ahora el
   trazo recuerda su `pointerId` y solo él lo extiende o lo cierra.
5. **Tipo de puntero como filtro durante el trazo.** Un cambio de `pointerType` a mitad de
   gesto cortaba el trazo. Ya no se filtra por tipo a mitad: manda la captura y el `pointerId`.
6. **Botones.** Solo el botón primario inicia trazo. El botón de barril del lápiz (o el derecho
   del ratón) ya no empieza una línea.
7. **Hover.** Las muestras de lápiz sin contacto (`buttons === 0` y `pressure === 0`) se
   descartan, así que mover el lápiz sobre la tableta no dibuja ni alarga el trazo.
8. **Presión.** Se conserva la real (`0 < p ≤ 1`); solo se usa `0.5` cuando el dispositivo no
   informa presión. La presión 0 se trata como "sin dato", para que los controladores que solo
   rellenan ceros no generen trazos de anchura cero.

Tabletas identificadas como ratón por su controlador: `isDrawingPointer` acepta `pen`, `mouse`
y cualquier tipo vacío o desconocido; solo `touch` navega.

## Decisión de plataforma

`scripts/launch.mjs` elige el backend antes de que Chromium arranque (`--ozone-platform` se lee
durante la inicialización, así que `app.commandLine.appendSwitch` en `main` llega tarde: se
comprobó que con `appendSwitch('ozone-platform','x11')` la ventana seguía en Wayland).

- Sesión Wayland sin elección explícita → `--ozone-platform=x11` (XWayland). Es la única vía
  disponible hoy para que el lápiz llegue a la página.
- `AETHER_NATIVE_WAYLAND=1` o `AETHER_OZONE_PLATFORM=wayland` → Wayland nativo, para comparar.
- `--ozone-platform=…` en la línea de órdenes siempre gana.
- `app.info`/el registro de arranque imprimen el backend efectivo y `process.argv`, para
  comprobar que el argumento llega.

No se presenta XWayland como solución definitiva: es un rodeo a una limitación de Chromium. Si
Chromium empieza a suscribirse a `zwp_tablet_manager_v2` en su backend Wayland, el mismo código
funciona en Wayland nativo sin cambios; el día que eso ocurra, el valor por defecto del
lanzador deja de tener sentido y hay que quitarlo.

## Modo de diagnóstico de entrada

`npm run debug:input` (o `AETHER_INPUT_DEBUG=1`) abre un panel con los últimos 16 eventos y las
decisiones del motor. También se activa con `Ctrl+Shift+D` en caliente. Muestra:

- `down/move/up/cancel`, `gotpointercapture`, `lostpointercapture`;
- `pointerType` (`(sin tipo)` si viene vacío), `pointerId`, `button/buttons`, `pressure`;
- coordenadas de cliente, número de muestras coalescidas (`co=`) y estado de captura (`cap=`);
- `tgt=`: elemento que recibió el evento;
- líneas `>>`: motivo de descarte ("fuera de la superficie", "botón 2", "lápiz sin contacto",
  "punto descartado por el motor: no hay trazo activo", "trazo vacío…") o de aceptación.

Cómo interpretarlo con la XP-Pen:

| Lo que se ve | Significado |
| --- | --- |
| No aparece ninguna línea al tocar | Electron no recibe el lápiz: problema de plataforma (Wayland nativo). |
| Aparece `down pen … tgt=body` y no se dibuja | Filtro de superficie: era el fallo corregido en el punto 1. |
| Aparece `down … / >> down aceptado` y `>> trazo vacío` | El evento llega y el motor no recibe puntos: revisar `co=` y presión. |
| Aparecen `move … p0.00 cap=N` sin `down` | Llega solo hover: la punta no se está reportando como contacto. |

## Verificado

| Comprobación | Resultado |
| --- | --- |
| Chromium 130 no se suscribe a `zwp_tablet_manager_v2` | Sí, con `WAYLAND_DEBUG=1` |
| Hyprland anuncia la tableta y el protocolo | Sí |
| `--ozone-platform=x11` deja la ventana en X11 | Sí (0 conexiones Wayland con `set_app_id`) |
| La tableta llega por XWayland (XInput2) | Sin verificar a mano con la app; sí en Obsidian |
| `AETHER_OZONE_PLATFORM`/argumento llega al proceso | Sí, visible en el registro de arranque |
| Trazo de lápiz enrutado a la raíz dibuja | Sí, humo (`strokesDrawn:2`) |
| Botón de barril no inicia trazo | Sí, humo |
| Panel de diagnóstico | Sí, captura del humo con `AETHER_INPUT_DEBUG=1` |

## Pendiente (prueba manual con la XP-Pen)

Sin verificar; no se afirma que funcionen:

1. Trazos lentos y rápidos, y puntos individuales (un toque sin desplazamiento).
2. Presión variable: el grosor cambia al apretar y `p=` se mueve entre 0 y 1.
3. Levantar y volver a apoyar el lápiz: un trazo nuevo por contacto, ninguno partido.
4. Movimiento del lápiz sin contacto: no debe dibujar ni alargar el trazo.
5. Borrador de goma y selección con el lápiz.
6. Zoom (`Ctrl`+rueda) y paneo (`Espacio`+arrastre) con el lápiz y con el ratón.
7. Persistencia: cerrar, reabrir y comprobar que los trazos siguen ahí.
8. Comparación Wayland nativo / XWayland con el panel de diagnóstico abierto.
