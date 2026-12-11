# Aether Ink

Aplicación de escritorio para escribir y dibujar a mano, y convertir los trazos
en Markdown mediante OCR local con Ollama. Funciona sin Obsidian y sin red
externa.

Electron + TypeScript. El proceso principal (Node) es el único que toca disco,
ajustes y HTTP. El renderer está aislado (`contextIsolation`, `sandbox`, sin
Node) y solo habla por un puente IPC tipado.

## Requisitos

- Node 22.12 o superior, npm.
- Linux con X11 o Wayland. Ambos modos se probaron con eventos sintéticos en
  Hyprland. La XP-Pen Star 06 se validó físicamente con Electron 43.8.9 en
  Wayland nativo.
- Ollama local en `http://127.0.0.1:11434` con el modelo `glm-ocr:q8_0`:

```bash
ollama serve
ollama pull glm-ocr:q8_0
```

## Comandos

```bash
npm install
# Si npm bloquea los scripts de instalación (npm 12):
npm install-scripts approve esbuild
npm run dev        # compila y abre la aplicación
npm run build      # compila a dist/
npm run typecheck  # TypeScript estricto, sin emitir
npm test           # pruebas con Vitest
npm run check      # typecheck + tests + build
```

Electron 43 descarga su binario al ejecutarse por primera vez; no usa un
`postinstall` que haya que aprobar.

### AppImage para Linux x86_64

Descarga el AppImage y `SHA256SUMS.txt` desde
[GitHub Releases](https://github.com/WildKyuri/aether-ink/releases). En el
directorio de descarga:

```bash
sha256sum -c SHA256SUMS.txt
chmod +x Aether-Ink-0.2.0-linux-x86_64.AppImage
./Aether-Ink-0.2.0-linux-x86_64.AppImage
```

Si FUSE no está disponible, ejecuta el mismo archivo con
`APPIMAGE_EXTRACT_AND_RUN=1`. El AppImage incluye Electron 43.8.9,
conserva el backend y la aceleración automáticos y usa el mismo perfil
de Aether Ink. Ollama sigue siendo opcional para el editor.

Para construir desde una copia del repositorio, usa
[appimagetool](https://github.com/AppImage/appimagetool/releases).
Desde la raíz, después de instalar las dependencias:

```bash
node node_modules/electron/cli.js --version
APPIMAGETOOL=/ruta/a/appimagetool-x86_64.AppImage npm run appimage
```

El paquete se genera en `release/<versión>/`. El script no sustituye un
AppImage que ya exista.

### Diagnóstico

Variantes de arranque (`scripts/launch.mjs` decide el backend antes de que Chromium inicie):

```bash
npm run dev          # backend automático de Electron
npm run dev:x11      # fuerza XWayland (AETHER_OZONE_PLATFORM=x11)
npm run dev:wayland  # fuerza Wayland nativo (AETHER_OZONE_PLATFORM=wayland)
npm run debug:input  # panel de diagnóstico de entrada (AETHER_INPUT_DEBUG=1)
npm run dev:wayland -- --input-probe  # sonda HTML sin editor; también con dev:x11
```

`npm run smoke` abre Electron con un directorio de datos temporal, dibuja con
eventos de puntero sintéticos —incluido un trazo de lápiz enrutado a la raíz de
la ventana y un botón de barril que no debe dibujar—, comprueba autoguardado,
reapertura, separación entre documentos, OCR real y exportación.
`npm run smoke:reopen` repite la reapertura en un proceso nuevo sobre los mismos
datos. Ambos terminan con código 0 o 1. En este equipo hace falta `--no-sandbox`;
los scripts ya lo pasan.

> Nota: `/mnt/Files` está en NTFS y no admite enlaces simbólicos, así que el
> repo usa un `.npmrc` con `bin-links=false`. Por eso los scripts invocan
> `node node_modules/...` en lugar de `npx` o `npm exec`.

## Uso

- **Nueva / Importar**: crea una pizarra, un cuaderno o una carpeta. Importar
  copia un `.blackboard` existente sin modificarlo.
- **Biblioteca**: busca por nombre, anida carpetas y organiza los elementos con
  arrastre o desde sus menús. `Ctrl+B` contrae y expande el panel.
- **Cuadernos**: el panel derecho muestra las páginas y sus miniaturas.
  `Ctrl+Enter` añade una página; `Ctrl+RePág` y `Ctrl+AvPág` navegan.
  El menú de cada página permite insertarla, duplicarla, moverla o recuperarla
  desde la papelera del cuaderno. Consulta [la guía](docs/NOTEBOOKS.md).
- **Herramientas**: selección, lápiz, borrador y marcatextos. La barra indica la
  herramienta activa y muestra su color y grosor cuando corresponde. Flota
  sobre el lienzo: arrastra el agarre con el ratón o la punta del lápiz, o
  enfócalo y usa las flechas. El botón de chevrón contrae la barra. La posición
  y el estado se recuerdan al volver a abrir la aplicación.
- **Navegación**: botón de mano o `Espacio` + arrastrar con ratón o lápiz.
  Soltar `Espacio` restaura la herramienta anterior; los trazos seleccionados
  se conservan. Rueda para desplazar; `Ctrl` + rueda, `Z` + arrastrar o pinza táctil para zoom. Los
  controles inferiores muestran el zoom y permiten ajustar la vista o
  cambiar de plantilla y de rayado, incluidas las hojas Cornell.
- **Atajos**: `V` selección rectangular, `L` lazo, `1` lápiz, `2` borrador,
  `3` marcatextos. `Shift` alterna los trazos o grupos alcanzados.
  `Esc` cancela el gesto en curso y deselecciona sin borrar lo guardado.
  `Ctrl+Z` deshacer,
  `Ctrl+Shift+Z` rehacer, `Ctrl+S` forzar guardado,
  `Ctrl+Shift+O` OCR, `Ctrl+N` nueva.
- **OCR y exportación**: sus botones están junto al nombre de la pizarra.
  Elige página completa, selección o cuaderno completo, edita la vista previa
  y exporta Markdown a la carpeta elegida. Las regiones gráficas conservan sus SVG.

## Datos

Todo vive en el directorio de usuario de Electron (`app.getPath('userData')`) o
en el que indique `AETHER_USER_DATA`:

```
library/drawings/    documentos .blackboard
library/notebooks/   manifiestos y archivos .blackboard independientes
library/trash/       pizarras, cuadernos y páginas eliminados
library/index.json   índice de biblioteca v2
library/index.json.v1.bak   copia del índice al migrar desde v1
recovery/            dos copias de seguridad por documento
settings.json        preferencias y configuración de Ollama
exports/             exportaciones Markdown por defecto
```

No se escribe nada en el vault de Obsidian ni en los repos de plugins.

## Estructura

```
src/core/      dominio puro: geometría, motor, selección, formato, OCR
src/main/      ventana, biblioteca, persistencia, OCR HTTP, exportación
src/preload/   contextBridge tipado (única superficie expuesta)
src/renderer/  UI, editor, conversión a Markdown
src/ocr/       rasterizado PNG y SVG para el pipeline de reconocimiento
src/shared/    contrato IPC compartido
```

## Documentación

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): capas, persistencia y flujos.
- [docs/NOTEBOOKS.md](docs/NOTEBOOKS.md): cuadernos, recuperación, exportación y migración.
- [docs/INPUT-PEN.md](docs/INPUT-PEN.md): diagnóstico de la tableta, correcciones
  de entrada, modo de diagnóstico y decisión Wayland/XWayland.
- [docs/TESTING.md](docs/TESTING.md): lo comprobado y lo que queda por probar a
  mano.
- [docs/PERFORMANCE.md](docs/PERFORMANCE.md): diagnóstico, mediciones y banco reproducible.
- [docs/WRITING.md](docs/WRITING.md): perfiles de escritura, comparación con Lorien y prueba física.
- [docs/SELECTION.md](docs/SELECTION.md): selección, portapapeles y rendimiento de transformación.
- [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md): atribuciones y licencias.

## Límites conocidos

- Una sola ventana y un solo documento abierto a la vez.
- El OCR necesita el modelo descargado; no hay OCR simulado.
- La exportación escribe notas nuevas con nombre libre; no sobrescribe notas
  existentes.
- Cornell se reconoce por geometría de la plantilla; sin plantilla cae a
  Markdown plano.
- Si la XP-Pen no escribe, compara Wayland y XWayland con el panel de
  diagnóstico; ver [docs/INPUT-PEN.md](docs/INPUT-PEN.md).
- La cola, la recuperación y los conflictos están probados con dobles en
  pruebas; las pruebas manuales de uso real siguen pendientes (ver
  `docs/TESTING.md`).
