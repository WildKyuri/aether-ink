---
title: Caelestia-Ink — OCR Cornell estructurado
status: candidato local
date: 2026-11-29
cssclasses: [daily, oceano, medium-font]
---

# OCR Cornell estructurado

## Estado

La conversión OCR puede producir Markdown normal o Cornell estructurado a partir de la guía de
página capturada. El candidato está verificado automáticamente y no está instalado ni publicado.
La validación visual dentro de Obsidian está pendiente.

## Contrato de salida

| Región geométrica | Markdown |
| --- | --- |
| Encabezado | `> [!title] ...` |
| Clave | `> [!cue] ...` |
| Desarrollo | Markdown normal inmediatamente después de su clave |
| Resumen | `> [!summary] Resumen` y contenido citado |

Los niveles visuales de título reutilizan los snippets existentes:

- H1: texto plano;
- H2: `*texto*`;
- H3: `**texto**`;
- H4: `` `texto` ``.

No se generan callouts vacíos. Los bloques gráficos o pendientes conservan un SVG regional; el
texto, las tablas y las matemáticas permanecen como Markdown.

## Selección de formato

- **Automático**: usa Cornell solo si el `PageGuide` capturado es `a4-cornell` o
  `letter-cornell`.
- **Markdown normal**: ignora la estructura Cornell, aunque la nota destino ya tenga
  `cornell-note`.
- **Cornell estructurado**: requiere geometría Cornell real. En una página libre vuelve a
  Markdown normal.

`pageGuide.visible = false` oculta la guía, pero no elimina su geometría ni cambia Automático.
El alcance —pizarra completa o selección— no cambia estas reglas.

## Flujo geométrico

1. `createRecognitionSnapshot` clona y congela trazos, guía y geometría Cornell.
2. Cada trazo se clasifica con sus coordenadas originales antes de cualquier recorte.
3. Los encabezados y resúmenes forman un bloque por región.
4. Las componentes de la columna de claves crean bandas verticales.
5. Cada trazo de desarrollo se asocia con la última clave situada encima.
6. Ollama recibe recortes ajustados que contienen únicamente los trazos del bloque.
7. El ensamblador, no el modelo, decide callouts, orden y asociaciones.

Una selección conserva exclusivamente sus trazos. No se añaden trazos cercanos aunque entren en el
rectángulo del recorte.

## Vista previa

La vista previa permite:

- cambiar entre Cornell estructurado y Markdown normal;
- corregir región, clasificación y texto;
- mover bloques en el orden de lectura;
- asociar desarrollo con una clave o dejarlo sin clave;
- elegir H1–H4 para títulos;
- editar el Markdown final.

Las zonas que cruzan una divisoria se marcan como ambiguas para revisión manual.

## Front matter

Cornell Notes Pro 1.3.1 solo procesa notas que declaran `cornell-note` en `cssclasses` o
`cssclass`.

- Las notas nuevas Cornell reciben `cssclasses: [cornell-note]`.
- En una nota existente, la clase solo se añade si el usuario marca la autorización explícita.
- Las demás propiedades se conservan.
- El front matter completo se valida con `parseYaml` de Obsidian antes y después de la edición.
- YAML inválido, propiedades duplicadas o un tipo incompatible de `cssclasses` cancelan el
  guardado sin insertar Markdown, marcadores, recursos ni historial.
- La edición es localizada: conserva comentarios, orden, comillas, listas, escalares multilínea,
  Unicode, wikilinks representados como YAML válido y saltos LF/CRLF.
- Si la nota cambia después de la comprobación inicial, la inserción se cancela para no sobrescribir
  cambios externos. La vista previa permanece abierta para corregir la nota y reintentar.
- Deshacer una conversión no elimina la clase autorizada, porque la propiedad no forma parte del
  bloque OCR.

## Marcadores e historial

Se conservan:

- `<!-- caelestia-ocr:... -->`;
- `<!-- caelestia-conversion:start:... -->`;
- `<!-- caelestia-conversion:end:... -->`.

Cornell Notes Pro clasifica un comentario HTML independiente como `body`. Para evitar filas vacías,
el marcador inicial continúa el primer callout `cue`, y los marcadores OCR/final continúan el último
bloque. La comprobación contra el clasificador instalado 1.3.1 produjo una clave válida, un cuerpo
asociado, cero cuerpos de marcador independientes y ningún `lazy-body` o `adjacent-cue`.

## Compatibilidad y regresiones

Se mantienen el pipeline Markdown anterior, selección vectorial, grupos, portapapeles, zoom,
toolbar, embeds, Canvas, historial, protección contra duplicados y cancelación. No se modificaron
Cornell Notes Pro, sus snippets, sus ajustes ni notas Cornell de usuario.

## Verificación del candidato

Ejecutado con Node 24.22.3:

```bash
cd /mnt/Files/Dev/obsidian-develops/Caelestia-Ink-Ollama-OCR
npm run check
npm run scan
```

Resultados:

- TypeScript: aprobado;
- ESLint: 0 errores y 12 avisos heredados;
- Vitest: 962 pruebas aprobadas en 43 archivos;
- build de producción: aprobado, `main.js` 237.7 kB;
- scan: `CSS_IMPORTANT_COUNT=0`, `BARE_DOCUMENT_COUNT=0`;
- clasificador Cornell Notes Pro 1.3.1: asociación y marcadores aprobados;
- respaldo candidato verificado:
  `/mnt/Files/Dev/obsidian-develops/Caelestia-Ink-backups/20261128-233602-cornell-ocr-candidate`;
- instalación y prueba visual en Obsidian: pendiente.

## Limitaciones y pendientes

- La agrupación matemática `aligned` no está implementada.
- La clasificación visual y el arrastre real de controles requieren validación manual en Obsidian.
- La calidad de transcripción regional depende de `glm-ocr:q8_0`.
- La API de Obsidian no proporciona una transacción física entre nota y archivos SVG; se valida
  nuevamente el contenido antes de confirmar y no se afirma durabilidad física.
- No se probó exportación PDF interactiva con contenido generado; la compatibilidad se deduce del
  contrato nativo y del clasificador real.
- No se instaló el candidato, no se cerró Obsidian y no se hizo push.
