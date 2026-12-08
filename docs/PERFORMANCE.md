# Rendimiento — Fase 1.4

## Diagnóstico inicial

Banco aislado, Electron 43.8.9, Chromium 150, Wayland, Ryzen 5 5600G y
GeForce RTX 2060. Chromium reportó Canvas 2D, composición y rasterización
acelerados, con la GPU NVIDIA activa. No se cambiaron flags gráficos.

Se midieron una copia independiente de una pizarra real (2.949 trazos,
136.900 puntos) y dos pizarras sintéticas deterministas (200 × 40 y
6.000 × 40 puntos). La línea base es `5efd7f5`.

- Borrador: por cada muestra coalescida se recorrían todos los puntos y
  segmentos, aun fuera del área del borrador. Un acierto reconstruía el
  arreglo de trazos; se conservaba un solo paso de historial al levantar.
- Canvas estable: cada cambio reconstruía todos los contornos de
  `perfect-freehand`. La tinta en curso y el marco de selección ya
  usaban otro canvas. El `requestAnimationFrame` existente agrupaba
  renders sin descartar muestras; en reposo no había un bucle de dibujo.
- Historial y persistencia: reemplazar, deshacer y rehacer clonaban
  geometría completa. El renderer generaba un documento que su callback
  descartaba, y lo volvía a generar al guardar. En main, el resultado
  serializado se reutilizaba entre el checkpoint y la escritura.

En la pizarra real, el borrado lento ya mostró 38,5 ms por evento y
33,2 ms entre fotogramas (p95). El perfil de CPU atribuyó tiempo a
distancias de segmentos, construcción de contornos y `buildFile`.

## Cambios

- **Borrado:** cuadrícula de 128 unidades del documento sobre los límites
  de los trazos. Se actualiza al insertar y fragmentar; tras una
  transformación, cancelación o cambio de historial se reconcilia al
  consultar de nuevo. Una consulta grande tiene una ruta exhaustiva
  acotada a los límites de los trazos. Solo se calcula la distancia exacta
  para puntos o segmentos que podrían cruzar el barrido, incluidas las
  muestras coalescidas y el final del gesto. Un acierto recompone el
  orden de las referencias, sin reconstruir los trazos intactos.
- **Canvas:** los contornos de `perfect-freehand` mantienen la misma
  geometría y se guardan como `Path2D` (máximo 10.000 paths o 750.000
  puntos de contorno). El renderer descarta paths fuera de la vista y
  repinta una región del canvas estable al escribir o borrar. Navegar o
  reemplazar el documento requiere un repintado completo. Los dos
  recorridos conservan el orden de tinta y marcatextos y la composición
  `destination-over` original. El canvas activo sigue mostrando la
  tinta en curso y la selección. Dentro de un gesto de transformación
  se mueven o escalan visualmente los paths existentes; al soltar se
  aplican las operaciones vectoriales de siempre a los puntos originales.
- **Historial y guardado:** una entrada por gesto, con referencias a
  los trazos originales y reemplazados. Los puntos publicados no se
  mutan. El renderer construye el documento al guardar y envía JSON
  compacto para evitar copiar un grafo de puntos por el puente IPC.
  Main valida la sesión, el límite de tamaño y el formato; los
  checkpoints, la cola, los reintentos, la comprobación de conflictos
  y la verificación de escritura conservan su flujo. Un guardado
  durante el borrado guarda la última versión confirmada, aunque
  en pantalla ya se muestre el borrado provisional.

## Reproducción

Desde el repositorio, con una sesión gráfica Wayland y en la misma
máquina para ambos builds:

```bash
root=/mnt/LinuxData/Dev/aether-ink
npm --prefix "$root" run build
BENCH_BOARD=large TMPDIR=/tmp/opencode \
  "$root/node_modules/electron/dist/electron" "$root/scripts/benchmark.cjs" --ozone-platform=wayland
```

Usar `BENCH_BOARD=small`, `large` o la ruta absoluta a una copia
independiente de la pizarra. El script copia el archivo de entrada a
un perfil nuevo, aplica los gestos a ese perfil y comprueba los
guardados en disco. Para comparar con el build de `5efd7f5`, indicar
`BENCH_ROOT` con la ruta del directorio que contiene su `dist/` y
usar el mismo script. `BENCH_PROFILE` permite guardar un perfil
de CPU de DevTools cuando se indica una ruta de salida.

Los percentiles se calculan por operación. El intervalo de
`requestAnimationFrame` mide la cadencia que observa el renderer a
60 Hz; no certifica cuándo presenta cada fotograma el compositor.
CPU son milisegundos acumulados por proceso durante la fase, incluido
el guardado cuando aplica. RSS se expresa en MiB e incluye memoria
nativa de Chromium. Los gestos parten de una ventana virtual de
1440 × 900 a DPR 1 y se ejecutan en serie. El benchmark no usa la
tableta física.

## Antes y después

Una ejecución por combinación, con el mismo script y el mismo equipo
para cada par. Ajuste inicial: 100 % (pequeña), 26 % («Guía de Estudio»)
y 34 % (grande). Las filas al 25 % muestran la pizarra completa. El
barrido lento usa 60 movimientos de cuatro muestras y el rápido cruza
la pizarra en 12 movimientos de una muestra. La escritura usa 120
movimientos de cuatro muestras, aproximadamente dos segundos.

### Borrador

| Pizarra | Gesto | Evento p95 (ms) | Intervalo de fotograma p95 (ms) | CPU renderer (ms) | Guardado (ms) |
| --- | --- | ---: | ---: | ---: | ---: |
| Pequeña (200) | Lento | 3,6 → 0,2 | 16,8 → 16,9 | 440 → 90 | 26 → 17 |
| Pequeña (200) | Rápido | 3,6 → 0,6 | 16,8 → 17,0 | 100 → 60 | 22 → 15 |
| Pequeña (200) | Lento al 25 % | 1,9 → 0,2 | 16,8 → 16,9 | 280 → 90 | 20 → 20 |
| Guía de Estudio (2.949) | Lento | 33,9 → 0,7 | 50,0 → 16,8 | 3.320 → 190 | 401 → 292 |
| Guía de Estudio (2.949) | Rápido | 55,1 → 0,9 | 33,4 → 16,8 | 650 → 60 | 445 → 289 |
| Guía de Estudio (2.949) | Lento al 25 % | 25,8 → 0,5 | 50,0 → 16,8 | 2.700 → 160 | 424 → 317 |
| Grande (6.000) | Lento | 58,8 → 0,7 | 116,7 → 16,9 | 8.230 → 290 | 766 → 498 |
| Grande (6.000) | Rápido | 115,1 → 1,3 | 66,8 → 16,8 | 1.550 → 240 | 736 → 478 |
| Grande (6.000) | Lento al 25 % | 47,6 → 0,6 | 100,1 → 16,9 | 7.320 → 220 | 742 → 490 |

### Escritura, selección y navegación

Cada celda muestra **p95 de intervalo de fotograma / CPU del renderer**,
en ms. Las filas de historial se toman inmediatamente después de mover
la selección. El tiempo de cada comando de deshacer y rehacer en la
pizarra grande bajó de 64,4/71,7 ms a 2,2/1,4 ms, pero el fotograma
posterior a esos comandos tardó 116,7 ms en esta ejecución.

| Operación | Pequeña | Guía de Estudio | Grande |
| --- | --- | --- | --- |
| Escritura | 16,9 → 16,9 / 130 → 110 | 17,0 → 17,0 / 420 → 160 | 17,1 → 16,9 / 670 → 170 |
| Selección por área | 16,9 → 16,9 / 60 → 40 | 16,8 → 16,9 / 80 → 60 | 16,8 → 16,9 / 120 → 60 |
| Mover selección | 17,0 → 16,9 / 130 → 60 | 33,4 → 16,8 / 1.690 → 440 | 66,8 → 33,4 / 3.210 → 770 |
| Deshacer | 16,7 → 16,7 / 10 → 0 | 66,7 → 16,8 / 220 → 40 | 66,6 → 116,7 / 490 → 180 |
| Rehacer | 16,7 → 16,7 / 20 → 10 | 83,3 → 16,8 / 250 → 40 | 50,0 → 116,7 / 420 → 160 |
| Zoom | 16,8 → 17,1 / 110 → 60 | 16,8 → 16,7 / 960 → 150 | 50,1 → 16,8 / 2.050 → 240 |
| Desplazar | 17,0 → 16,9 / 80 → 20 | 16,8 → 16,8 / 920 → 110 | 50,1 → 33,3 / 2.010 → 200 |
| Desplazar al 25 % | 16,9 → 17,0 / 90 → 20 | 16,8 → 16,8 / 890 → 120 | 50,1 → 16,8 / 2.020 → 210 |

### CPU y memoria

RSS del renderer en MiB, redondeado. Los picos se muestrearon cada
75 ms. En los dos períodos de reposo de 650 ms, la CPU acumulada
del renderer quedó entre 0 y 20 ms antes y después.

| Pizarra | Reposo inicial | Pico borrado lento | Pico al mover | Reposo final |
| --- | ---: | ---: | ---: | ---: |
| Pequeña | 139 → 139 | 165 → 158 | 179 → 166 | 182 → 169 |
| Guía de Estudio | 235 → 248 | 293 → 279 | 495 → 310 | 532 → 327 |
| Grande | 264 → 308 | 377 → 335 | 679 → 409 | 822 → 454 |

La caché aumenta el RSS inicial en pizarras densas. Para «Guía de
Estudio», la CPU de main/GPU durante el borrado lento fue
350/630 → 320/130 ms; en la grande, 690/2.600 → 540/160 ms.
El RSS final de main/GPU aumentó de 354/504 a 394/510 MiB en
la real y de 462/529 a 599/552 MiB en la grande en esta ejecución.
El script registra las cifras por fase y proceso.

## Verificación y límites

- Los tres pares terminaron con la misma huella vectorial: coordenadas,
  presión, estilo, grupo y orden exactos. Se excluyen de la huella los
  identificadores y fechas generados al escribir. La copia inicial
  de «Guía de Estudio» sigue coincidiendo byte a byte con ambos
  originales; cada ejecución editó otra copia.
- `npm run check`: 39 pruebas, tipos y compilación. Humo, reapertura
  y regresión de interacción con entrada inyectada en Wayland y
  XWayland. El humo verifica presión, barrido entre contacto y
  liberación, coincidencia píxel a píxel de la región de tinta con
  el repintado completo y guardado durante un borrado cancelado.
- Se descartó repintar geometría nueva durante cada movimiento de una
  selección: una ejecución intermedia subió el RSS final de la
  pizarra real a 712 MiB. La previsualización afín lo evitó. Escalar
  reutiliza el contorno durante el gesto y vuelve a calcular el
  contorno exacto al terminar.
- En el primer banco, el índice y los snapshots superficiales,
  antes del cambio de canvas, bajaron el p95 de eventos del borrado
  lento de 38,5 a 8,8 ms en la pizarra real; el p95 de intervalos de
  fotograma siguió en unos 33 ms. Esta prueba usaba un barrido
  distinto al de la tabla y separó el coste de entrada del de pintado.
- El primer humo de reapertura XWayland comprobaba la barra antes
  de asentarse el tamaño; el almacenamiento sí contenía su posición.
  Esperar al layout en el comprobador dio reapertura correcta. En
  la comparación de imagen completa, Chromium varió el antialias de
  líneas de guía distantes; la comparación de tinta se estabilizó
  leyendo solo el área del gesto. Wayland también emitió una
  advertencia de Vulkan; Canvas 2D y composición siguieron reportándose
  acelerados. No se cambiaron flags.
- **Pendiente:** prueba física de la XP-Pen Star 06 y medición en
  otras máquinas. La comparación no es una garantía de 60 Hz para una
  selección masiva ni para el repintado completo posterior al historial.
