# Pruebas

## Comprobado en esta sesión

| Prueba | Comando | Resultado |
| --- | --- | --- |
| TypeScript estricto | `npm run typecheck` | Sin errores |
| Unidades | `npm test` | 15 pruebas en 2 archivos, todas pasan |
| Build | `npm run build` | `dist/main`, `dist/preload`, `dist/renderer` generados |
| Humo real | `npm run smoke` | `ok:true`, código 0 |

La prueba de humo abre Electron con `AETHER_USER_DATA` temporal y verifica:

- el preload expone `window.aether`;
- los cuatro botones de herramienta y los dos canvas existen;
- un clic en la lista abre el documento, un trazo sintético se guarda y se
  recupera al reabrir (1 trazo);
- un segundo documento permanece vacío (sin sobrescritura cruzada);
- `ocr.status` detecta `glm-ocr:q8_0` y `ocr.run` devuelve Markdown no vacío
  para una imagen con `x = 2 + 3`;
- `export.markdown` crea la nota en la carpeta indicada.

Unidades cubiertas:

- serialización/deserialización, JSON truncado, archivo vacío, versión futura,
  trazos inválidos;
- borrador de goma con corte y conservación de extremos;
- mover/escalar selección y límites de trazo;
- tamaños A4/Carta y modo libre;
- cola de escritura, solo lectura, conflicto externo y recuperación con
  confirmación (con dobles en memoria).

## Pendiente de prueba manual

Sin verificar; no se afirma que funcionen:

1. Escritura real con lápiz/tableta: presión, inclinación y puntos coalescidos.
2. Borrado fino con el borrador de goma sobre trazos superpuestos.
3. Selección con lazo, mover, escalar, agrupar/desagrupar y portapapeles.
4. Paneo con `Space`, zoom con `Ctrl`+rueda y pinza en pantalla táctil.
5. Guardar, cerrar la ventana y reabrir dos documentos alternando entre ellos.
6. Cierre forzado (`SIGKILL`) durante una escritura y recuperación al reabrir.
7. Edición externa del `.blackboard` con la aplicación abierta: aviso de
   conflicto y conservación de la versión externa.
8. Importación de un `.blackboard` real del vault y comprobación de que el
   original no cambia.
9. OCR de una página manuscrita real, revisión de LaTeX y exportación de los
   SVG.
10. Cornell: clasificación de encabezado, pistas, notas y resumen; qué pasa con
    trazos que cruzan divisorias.
11. Wayland frente a X11, y escalado HiDPI (125 %, 150 %).
12. Rendimiento con muchas páginas/trazos y uso de memoria del renderer.

## Cómo repetir

```bash
npm install
npm run check
npm run smoke
AETHER_USER_DATA=/tmp/aether-ink-dev npm run dev
```

`npm run smoke` necesita Ollama con `glm-ocr:q8_0`; si no está, el resultado es
`ocrAvailable:false` y el proceso sale con 1. En este equipo el binario de
Electron requiere `--no-sandbox` (ya incluido en el script).

## Limitaciones detectadas

- El smoke usa eventos de puntero sintéticos; no sustituye una tableta real.
- El smoke no cubre recuperación tras `SIGKILL` ni conflictos con la ventana
  abierta; esos caminos solo están cubiertos por unidades.
- La exportación no se probó contra un vault de Obsidian real, solo contra una
  carpeta temporal.
- No hay pruebas de interfaz automatizadas (solo consultas al DOM en el smoke).
