# Fase 1.5 — Escritura manuscrita

La referencia de comparación es Aether Ink `7bc6447` y Lorien
[`v0.6.0`, `da288cb`](https://github.com/mbrlabs/Lorien/tree/da288cb3f6b55e167d6145d4d4efa81c4ec7a575),
versión usada en la prueba anterior con la XP-Pen. También se consultó
[`main`, `17e3222`](https://github.com/mbrlabs/Lorien/tree/17e32227dfce5477292d9f0a55d6cb07d37a2bb1)
para comprobar la licencia. Ambas referencias son MIT; la implementación
de Aether es propia.

## Auditoría comparativa

| Aspecto | Aether 1.4 | Lorien 0.6 |
| --- | --- | --- |
| Captura | `PointerEvent` con dueño y captura; muestras coalescidas ordenadas. | `BrushTool.gd` guarda el último `InputEventMouseMotion` y lo consume en `_process`; no conserva la cola intermedia. |
| Presión | Toma presión real positiva. `0` se sustituye por `0.5`; una secuencia toda a `0.5` activa simulación por velocidad. | Curva no lineal, sensibilidad inicial 1,5, corte ≤0,1, primera muestra ×1,4 y límite de salto de 20/255 antes de acotar a 30–255. |
| Interpolación y distancia | `perfect-freehand` interpola con `streamline=0.5`, descarta puntos iniciales según el grosor y descarta candidatos del contorno a menos de tres unidades del final. | El pincel acepta movimiento mayor a un píxel en pantalla. El optimizador se llama tras cada adición del pincel; desde ocho muestras, exige distancia >2 unidades y cambio de ángulo ≥1° en el caso ordinario. `Line2D` interpola el ancho, sin recuperar la trayectoria descartada. |
| Geometría y extremos | Contorno calculado en JS; el `pointerup` original no aporta su posición; una muestra sola se representa mediante una extensión interna de `perfect-freehand`. | `Line2D` con uniones redondas y remates configurables; gestos cortos pueden convertirse en un punto artificial. La versión consultada divide trazos al llegar a 1.000 puntos. |
| Escritura en vivo | Canvas activo separado, `requestAnimationFrame` y caché de contornos estables. Antes se rehacía el contorno activo completo en cada cuadro. | Actualiza el `Line2D` activo y reconstruye su curva de ancho al aceptar puntos; usa visibilidad por trazo. |

La amortiguación de picos y los remates de Lorien pueden explicar parte
de su sensación. El framework, protocolo de ventana, ritmo de entrega
y dispositivo también influyen; leer el código no demuestra una ventaja
de latencia física. No se trasladaron a Aether los umbrales de descarte,
la cuantización, el refuerzo inicial ni el punto artificial de Lorien.

## Implementación y valores de fábrica

- **Precisión** conserva las posiciones y la presión de contacto, incluso
  `0` o `0,5` para lápiz. Un cambio de presión en la misma posición se
  conserva; una repetición exacta no añade geometría. La liberación
  aporta su posición con el último ancho de contacto, sin interpretar
  su presión cero como un afinado. Hover y punteros ajenos no dibujan.
- El contorno se compone de discos y conexiones de anchura variable,
  rellenados juntos para no acumular opacidad. Un contacto produce un
  disco centrado; los remates son redondos. Un promedio local de
  presión (pesos 1–2–1) reduce a la mitad un impulso interior aislado,
  conserva rampas lineales y deja los extremos sin filtrar.
- El preset usa **suavizado 0 y curva 1**: cero desplazamiento de los
  centros y respuesta lineal. El suavizado opcional trabaja solo en
  giros suaves y limita el desplazamiento a 1/8 del grosor; respeta
  extremos, cambios de dirección de 45° o más y reversas. La curva
  exponencial va de 0,5 a 2. El diámetro va de un tercio al grosor
  elegido; el ratón usa dos tercios de ese grosor. No se añade un
  estabilizador temporal: necesita esperar a más muestras o desplazar
  el extremo visible. Los límites de diámetro forman parte del perfil,
  sin dos ajustes adicionales hasta evaluar la tableta.
- El trazo activo extiende su geometría con cada lote y conserva
  el prefijo del contorno. La última muestra se presenta
  provisionalmente en el mismo cuadro y se consolida al recibir
  la siguiente. Al terminar, el contorno
  pasa a la caché normal. No se agrega otro canvas ni un bucle de
  redibujado en reposo.
- **Clásico** crea tinta con el motor 1.4. Los ajustes nuevos se
  fijan por trazo y se guardan en `ink` como metadato opcional de
  `.blackboard` v3. Los archivos sin metadato usan los contornos
  anteriores; al abrir los nuevos en una versión anterior, son
  legibles pero se muestran con el contorno anterior. Borrado,
  selección, historial y guardado conservan los puntos y el estilo;
  raster y SVG de conversión reutilizan el contorno nuevo cuando
  corresponde. El SVG amplía su margen para los trazos de Precisión
  anchos que se saldrían del recuadro anterior.
- Los ajustes se escriben en orden, de forma atómica. Un fallo de
  escritura deja activa la última configuración confirmada.

## Fidelidad geométrica

Con grosor 2 y las mismas muestras, se midieron los centros internos
de `perfect-freehand` en Clásico y los centros de los discos en Precisión.
La distancia es la máxima entre una muestra y su centro generado más
cercano, en unidades de pizarra.

| Caso | Centros Clásico → Precisión | Distancia máxima Clásico → Precisión |
| --- | ---: | ---: |
| Lazo cuadrado de lado 1, cinco muestras | 1 → 5 | 1,414 → 0 |
| Acento diagonal de (0,0) a (0,5; 0,5) | 2 → 2 | 0,301 → 0 |
| Esquina de (0,0) a (5,0) a (5,5) | 3 → 3 | 2,309 → 0 |

El suavizado 1 mueve 0,15 unidades el centro de un arco de tres
muestras de altura 0,3; no mueve sus extremos ni el lazo cuadrado.
Con curva 1 y grosor 2, la rampa de presión 0–0,5–1 produce diámetros
0,667–1,333–2. Un pico interior 0–1–0 produce 1,333 en su centro
en lugar de 2. La presión guardada permanece intacta.

## Rendimiento sobre pizarras pobladas

Electron 43.8.9, RTX 2060 y viewport emulado de 1.440 × 900.
Las pizarras sintéticas arrancan con 3.000 o 6.000 trazos clásicos;
«Guía de Estudio» es una copia de 2.949 trazos. Se reutilizó el banco
en ambos builds y se verificó el modo de Canvas 2D, composición y
rasterización informado por Chromium. Las fases de tinta preceden al
borrado: los gestos posteriores eligen su recorrido según los píxeles
visibles y pueden variar entre los modos.

La tabla muestra el p95 en ms del fin de despacho al siguiente
callback de animación. Cada celda compara Clásico → Precisión; una
pasada por modo. El ajuste automático fue del 26 % al 36 %, y el
zoom nominal del 100 % se mostró como 100 % o 101 %.

| Trazos | Backend | Raster | Línea larga al ajustar | Detalles ≈ 100 % | Detalles al 25 % |
| ---: | --- | --- | ---: | ---: | ---: |
| 3.000 | Wayland | GPU | 16,0 → 16,1 | 16,1 → 15,5 | 15,1 → 15,4 |
| 3.000 | XWayland | GPU | 15,8 → 15,9 | 16,3 → 15,2 | 16,6 → 15,3 |
| 3.000 | Wayland | Software | 15,9 → 15,7 | 15,9 → 15,5 | 16,2 → 15,3 |
| 3.000 | XWayland | Software | 16,0 → 16,0 | 16,1 → 15,1 | 15,6 → 16,2 |
| 6.000 | Wayland | GPU | 16,1 → 15,7 | 15,1 → 16,2 | 15,8 → 16,2 |
| 6.000 | XWayland | GPU | 15,8 → 16,0 | 14,3 → 16,0 | 15,6 → 15,8 |
| 6.000 | Wayland | Software | 15,8 → 15,8 | 14,3 → 15,5 | 16,7 → 15,3 |
| 6.000 | XWayland | Software | 15,8 → 15,9 | 15,6 → 15,5 | 15,5 → 15,8 |
| 2.949 | Wayland | GPU | 16,0 → 16,0 | 16,2 → 15,5 | 15,9 → 16,5 |

El p95 de despacho de tinta fue de 0,1–0,2 ms y entre fotogramas,
de 16,7–17,1 ms en las pasadas de la tabla. El p95 de borrado al 25 %
quedó entre 0,4 y 0,8 ms. Los rangos de escritura se solapan:
no se demostró una reducción de latencia. La línea larga con
6.000 trazos y Wayland por software consumió 290 → 350 ms de CPU
del renderer en aproximadamente 2 s de interacción.

En Wayland acelerado, con 3.000 trazos y zoom al 100 %, también
se repitió la misma secuencia de signos a cadencia fija:

| Intervalo de muestras | Duración del gesto | p95 despacho → callback | p95 entre fotogramas |
| --- | ---: | ---: | ---: |
| Rápida, 8 ms | 451 → 449 ms | 15,7 → 16,1 ms | 16,8 → 16,8 ms |
| Lenta, 24 ms | 1.010 → 1.011 ms | 15,7 → 15,9 ms | 16,7 → 16,8 ms |

La línea entregó 481 muestras en las pasadas completas. Los diez
signos de cada nivel de zoom guardaron 45 → 46 muestras: la adicional
es la coordenada final del acento enviada solo en `pointerup`. Hubo
dos pasadas con entrega parcial de la línea; se descartaron y el
banco pasó a comprobar explícitamente el recuento de muestras. Una
repetición instrumentada confirmó una pérdida de foco en mitad del
trazo: el editor cierra el gesto, como en la versión anterior.

## Regresiones y límites

- `npm run check`: 47 pruebas, tipos y compilación. Se verifican
  recuperación de un trazo con perfil, deshacer/rehacer, guardado
  concurrente de ajustes, SVG y la misma geometría final tanto por
  lotes como en una sola pasada.
- Humo y reapertura con `opencode-gui` y perfiles temporales: código 0
  en Wayland y XWayland, tanto con GPU como por software. Pasaron
  guardado y restauración de ajustes, repintado, borrado, historial,
  recuperación tras reabrir y el control de OCR local.
- En el humo inicial por software, la escena anterior de composición
  dio tres píxeles diferentes junto al borde del recorte (máximo
  11/255 en un canal), el mismo tipo de diferencia de antialiasing
  documentado en la [Fase 1.4](PERFORMANCE.md). Una prueba con un
  canvas auxiliar y otra ampliando el marcatextos tampoco eliminaron
  las diferencias cuando el trazo largo de la barra atravesaba
  el recorte. La escena de composición quedó separada de ese trazo;
  sigue comparando píxel a píxel. En producción pueden variar
  píxeles de antialiasing si un contorno cruza el recorte por software.

## Repetir la comparación

`BENCH_HANDWRITING=1` añade escrituras pequeñas lentas y rápidas,
incluidos exponentes, subíndices, fracción, radical, un cero, puntos y
acentos; repite las mismas coordenadas en pantalla al 100 % y al 25 %.
El banco también ejecuta una escritura
larga con cuatro muestras por movimiento y aplica borrado, selección,
zoom, desplazamiento, guardado e historial.
`BENCH_DETAIL_MS=8` o `24` hace todas las muestras de detalle con
el intervalo sintético rápido o lento, respectivamente.

```bash
root=/mnt/LinuxData/Dev/aether-ink
npm --prefix "$root" run check
opencode-gui status
log=$(mktemp /tmp/opencode/aether-bench.XXXXXX)
opencode-gui run -- /usr/bin/env BENCH_HANDWRITING=1 BENCH_BOARD=large TMPDIR=/tmp/opencode BENCH_LOG="$log" \
  /usr/bin/bash -c 'exec "$@" >"$BENCH_LOG" 2>&1' _ \
  "$root/node_modules/electron/dist/electron" "$root/scripts/benchmark.cjs" \
  --ozone-platform=wayland --disable-backgrounding-occluded-windows \
  --disable-renderer-backgrounding --disable-background-timer-throttling
```

Para construir la referencia sin cambiar de revisión en el repositorio:

```bash
root=/mnt/LinuxData/Dev/aether-ink
base=$(mktemp -d /tmp/opencode/aether-classic.XXXXXX)
git -C "$root" archive 7bc6447 | tar -x -C "$base"
ln -s "$root/node_modules" "$base/node_modules"
npm --prefix "$base" run build
```

Añadir `BENCH_ROOT="$base"` junto a `BENCH_BOARD` en el comando de
lanzamiento. `BENCH_BOARD` admite `medium` (3.000), `large` (6.000)
y la ruta a una copia independiente de «Guía de Estudio».
Para XWayland usar `--ozone-platform=x11`. Para forzar software en
cualquiera de los dos backends, añadir `--disable-gpu`,
`--disable-gpu-compositing` y `--disable-accelerated-2d-canvas`.
Los argumentos son de prueba y no
cambian la detección automática en producción. `inputFrameMs` mide
desde el fin de despacho hasta el siguiente callback de animación;
no mide presentación real ni latencia lápiz a pantalla.

## Prueba física pendiente

Pendientes: sensación, respuesta y latencia de punta a pantalla con
la XP-Pen Star 06 en Wayland nativo, y rendimiento en la laptop con
gráficos integrados. El AppImage instalado 0.1.1 conserva su SHA-256.

Para comparar sin afectar la instalación, compilar y abrir el build con
un perfil separado. Si se prueba una pizarra existente, importar una copia:

```bash
root=/mnt/LinuxData/Dev/aether-ink
profile=$(mktemp -d /tmp/opencode/aether-xppen.XXXXXX)
npm --prefix "$root" run build
opencode-gui status
opencode-gui run -- /usr/bin/env AETHER_USER_DATA="$profile" \
  /usr/bin/node "$root/scripts/launch.mjs" --ozone-platform=wayland
```

1. En **Ajustes → Escritura**, alternar **Clásico** y **Precisión**.
   Pulsar **Guardar ajustes** antes de escribir en cada motor.
2. Con lápiz de 2 unidades, repetir la misma ecuación a 100 % y 25 %.
   Probar exponentes, subíndices, fracciones, acentos, puntos y curvas cerradas.
3. Hacer una línea con presión creciente y decreciente, un contacto
   suave, un radical rápido y varias letras de tamaño pequeño.
4. Acercar el lápiz sin tocar y levantar al acabar. Comparar respuesta
   del extremo, forma del punto y control de grosor al aplicar presión.
5. Cambiar suavizado, cambiar la curva y pulsar **Restaurar escritura**
   y **Guardar ajustes**. Los trazos previos deben verse igual al reabrir.
