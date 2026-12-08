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

## Evidencia de plataforma

Con `WAYLAND_DEBUG=1` y `--ozone-platform=wayland`, el cliente Wayland de Chromium que crea
nuestra ventana recibe el anuncio del protocolo de tabletas pero **no se suscribe a él**:

```
wl_registry#2.global(34, "zwp_tablet_manager_v2", 1)     ← Hyprland anuncia el protocolo
-> xdg_toplevel#48.set_app_id("Aether Ink")              ← esta conexión es la ventana
```

En el registro de la ventana no aparece `bind(34, "zwp_tablet_manager_v2", …)`. El
único `bind` de ese global aparece en otra conexión, que recibe los `tablet_added`
y también usa `zxdg_exporter_v2`/`zxdg_importer_v2`.

La ausencia de `bind` en la conexión de la ventana indica que no recibe los
eventos de ese protocolo. Es compatible con el síntoma (el ratón sí usa
`wl_pointer`); falta mover y apoyar el lápiz real para confirmar qué eventos
expone Electron, incluida una eventual emulación de ratón.

Bajo XWayland la ruta a probar es XInput2. `hyprctl -j clients` confirmó
`xwayland: true` para `--ozone-platform=x11` y `false` para
`--ozone-platform=wayland`. Ambos argumentos aparecieron en el `argv` de
Electron y ambos backends pasaron el mismo humo con eventos sintéticos.

## Diferencias de la migración corregidas

Se reforzaron estos casos en el renderer:

1. **Filtro por `target`.** Se comprueba la posición de eventos dirigidos a
   `body`/`html` con `elementFromPoint`. Así se excluyen la interfaz flotante y
   la superficie de solo lectura. El caso se probó con eventos sintéticos;
   pendiente saber si el lápiz real usa esos destinos.
2. **`getCoalescedEvents()` sin protección.** Podía devolver `[]` (caso normal en `pointerdown`)
   o lanzar; el `catch` no existía. Ahora una función única decide las muestras
   (`src/core/pointer-samples.ts`) con respaldo al propio evento.
3. **Sin captura de puntero.** El trazo dependía de que el lápiz no saliera de la ventana. Ahora
   la superficie captura el puntero al empezar, lo libera al terminar y cierra el trazo si la
   captura se pierde, la ventana pierde foco o el documento se oculta.
4. **Trazo sin dueño.** Cualquier `pointerup` podía cerrar el trazo de otro puntero. Ahora el
   trazo recuerda su `pointerId` y solo él lo extiende o lo cierra.
5. **Tipo de puntero como filtro durante el trazo.** Un cambio de `pointerType` a mitad de
   gesto cortaba el trazo. Ya no se filtra por tipo a mitad: manda la captura y el `pointerId`.
6. **Botones.** El botón primario inicia trazo. Para lápiz se admite también
   `button=-1` si hay contacto. El botón de barril no inicia una línea.
7. **Hover.** Tanto el lápiz como el dispositivo identificado como ratón
   necesitan el bit de botón principal o presión positiva para aportar puntos.
8. **Presión.** Se conserva la real (`0 < p ≤ 1`); solo se usa `0.5` cuando el dispositivo no
   informa presión. La presión 0 se trata como "sin dato", para que los controladores que solo
   rellenan ceros no generen trazos de anchura cero. Una presión constante de
   `0.5` no se distingue del valor neutro de Pointer Events.

Tabletas identificadas como ratón por su controlador: `isDrawingPointer` acepta `pen`, `mouse`
y cualquier tipo vacío o desconocido; solo `touch` navega.

## Decisión de plataforma

`scripts/launch.mjs` elige el backend antes de que Chromium arranque (`--ozone-platform` se lee
durante la inicialización, así que `app.commandLine.appendSwitch` en `main` llega tarde: se
comprobó que con `appendSwitch('ozone-platform','x11')` la ventana seguía en Wayland).

- Sin elección explícita se conserva la selección automática de Electron.
- `AETHER_OZONE_PLATFORM=x11` fuerza XWayland como alternativa de diagnóstico.
- `AETHER_NATIVE_WAYLAND=1` o `AETHER_OZONE_PLATFORM=wayland` → Wayland nativo, para comparar.
- `--ozone-platform=…` en la línea de órdenes siempre gana.
- El registro de arranque imprime versiones, opción Ozone y `process.argv`.
  El compositor confirma el backend efectivo.

Se descartó forzar XWayland por defecto hasta probar físicamente el estado del
lápiz y su presión en ambos modos.

## Modo de diagnóstico de entrada

`npm run debug:input` (o `AETHER_INPUT_DEBUG=1`) abre un panel con las últimas
16 líneas de eventos y decisiones. Observa el puntero antes de que el editor
consuma el evento. También se activa con `Ctrl+Shift+D`. Muestra:

- `down/move/up/cancel`, `gotpointercapture`, `lostpointercapture`;
- `pointerType` (`(sin tipo)` si viene vacío), `pointerId`, `button/buttons`, `pressure`;
- coordenadas de cliente, número de muestras coalescidas (`co=`) y estado de captura (`cap=`);
- `tgt=`: elemento que recibió el evento;
- líneas `>>`: motivo de descarte ("fuera de la superficie", "botón 2", "sin contacto",
  "punto descartado por el motor: no hay trazo activo", "trazo vacío…") o de aceptación.

Cómo interpretarlo con la XP-Pen:

| Lo que se ve | Significado |
| --- | --- |
| No aparece ninguna línea al tocar, pero sí con el ratón | El lápiz no llega al renderer como evento de puntero en ese modo; comparar con el otro backend. |
| Aparece `pointerdown pen … tgt=body` y no se dibuja | Revisar la decisión de superficie y la posición. |
| Aparece `down … / >> down aceptado` y `>> trazo vacío` | El evento llega y el motor no recibe puntos: revisar `co=` y presión. |
| Aparecen `move … p0.00 cap=N` sin `down` | Llega solo hover: la punta no se está reportando como contacto. |

## Verificado

| Comprobación | Resultado |
| --- | --- |
| La conexión Wayland nativa de la ventana no muestra `bind` de `zwp_tablet_manager_v2` | Sí, con `WAYLAND_DEBUG=1` |
| Hyprland anuncia la tableta y el protocolo | Sí |
| Backend de cada ventana | Sí, `hyprctl -j clients` confirma Wayland nativo y XWayland |
| La tableta llega por XWayland (XInput2) | Sin verificar físicamente en Aether Ink |
| `AETHER_OZONE_PLATFORM`/argumento llega al proceso | Sí, visible en el registro de arranque |
| Trazo de lápiz enrutado a la raíz dibuja | Sí, humo (`strokesDrawn:2`) |
| Botón de barril no inicia trazo | Sí, humo |
| Panel de diagnóstico, hover, presión y cierre por ID | Sí, `debugOk:true`, `penOk:true` en ambos backends |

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

Para el punto 8, ejecutar en orden; cerrar la primera ventana antes de iniciar
la segunda. Hacer primero un trazo de ratón de control y después repetir los
puntos 1–7 con el lápiz en cada modo.

```bash
AETHER_INPUT_DEBUG=1 npm run dev:wayland
AETHER_INPUT_DEBUG=1 npm run dev:x11
```
