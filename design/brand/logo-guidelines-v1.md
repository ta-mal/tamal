# Tamal — Guía de Identidad Visual y Dirección de Logo (v1)

> [!NOTE]
> Documento vivo de diseño para **Tamal** (sistema POS y ERP gastronómico). Resume la dirección visual aprobada hasta este punto, su anatomía geométrica, paletas de color, ángulos explorados y reglas técnicas de implementación.

---

> [!IMPORTANT]
> **Logo oficial desde el 29 dic 2026 (#2052):** el tamal de pie, en tres cuartos y mirando a la derecha (postura V1), con la paleta **Bosque & Lima** y la cinta **Coral Vivo**. Archivo maestro: [`apps/app/src/ui/logo.svg`](../../apps/app/src/ui/logo.svg), que la app usa en la barra y como favicon. Los íconos de instalación están en `apps/app/public`: 192 y 512 px, uno a sangre para Android (`maskable`) y 180 px para iOS. Lo demás de este documento es la exploración previa.

## 1. Posicionamiento y Referentes Estéticos

| Eje | Definición |
| :--- | :--- |
| **Producto** | **Tamal** — Sistema POS (punto de venta) y ERP para restaurantes y negocios de comida. |
| **Referentes funcionales** | **Toast**, **PoloTab** (confianza operativa, velocidad en caja, claridad administrativa). |
| **Referente estético** | **Rex de Superlogical** (y *Ghostty*): software serio de ingeniería con un isotipo cálido, vivo y memorable sobre degradados vibrantes. |
| **Personalidad de marca** | *Moderno, vivo, cercano y digno de Silicon Valley* — evitando tanto el *clip-art* folclórico tradicional como la frialdad corporativa gris. |

---

## 2. Anatomía del Isotipo ("Tamalito")

La dirección elegida toma la silueta auténtica del tamal cocido en hoja de maíz —sin brazos ni piernas— traducida a geometría limpia de software:

1. **Contenedor (App Icon Squircle):**
   - Lienzo estándar `viewBox="0 0 512 512"`.
   - *Squircle* macOS/iOS: `x="24" y="24" width="464" height="464" rx="108"` (~23.3% de radio).
   - Borde interior sutil de acabado vítreo: `stroke="#FFFFFF" stroke-opacity="0.20"` (`2.5px`).
2. **Silueta del Tamal:**
   - Bloque vertical rectangular con ligera curvatura orgánica en costados y bordes superior/inferior (evita la ambigüedad de burrito/cono).
   - **Traslape de hoja:** Plano vertical secundario en uno de los costados para sugerir el envoltorio de la hoja sin saturar el ícono.
   - **Grano de hoja:** 4 a 5 trazos verticales sutiles (`stroke-width="3.2"`) con terminaciones redondeadas (`stroke-linecap="round"`).
3. **Cinta Central y Amarre:**
   - Banda horizontal que abraza la cintura con nudo central redondeado.
   - **Elemento distintivo clave:** Dos puntas colgando hacia abajo en forma de **V invertida (`/ \`)** centradas debajo del nudo.
4. **Expresión (Ojos estilo Rex):**
   - Dos ojos ovalados verticales colocados juntos en el tercio superior.
   - Destello especular blanco en la parte superior de cada ojo para dar vida y dirección a la mirada (sin boca ni nariz en la línea moderna).

---

## 3. Ángulos y Variantes Exploradas

Todas las variantes están guardadas como archivos vectoriales `.svg` y pueden probarse combinadas en el Brand Lab de Ángulos y Colores.

| Código | Ángulo / Postura | Paleta Base | Uso Ideal | Archivo SVG |
| :--- | :--- | :--- | :--- | :--- |
| **M1** | Frontal simétrico | Rex Original | Ícono oficial equilibrado, app store, header principal | [tamal_mod_1_rex_classic.svg](logo-referencias/tamal_mod_1_rex_classic.svg) |
| **M2** | Inclinación ligera (`-4°`) | Esmeralda & Movimiento | Diferenciación visual frente al naranja de Toast | [tamal_mod_2_emerald_alive.svg](logo-referencias/tamal_mod_2_emerald_alive.svg) |
| **V1** | 3/4 Derecha (`+5°`, grosor lateral visible) | Cobalto & Cian | Look fintech/ERP con volumen tridimensional limpio | [tamal_v1_3q_cobalt.svg](logo-referencias/tamal_v1_3q_cobalt.svg) |
| **V2** | Vista picada (`-10°`, abertura superior visible) | Terracota & Vino | Enfoque gastronómico cálido y tangible | [tamal_v2_topdown_crimson.svg](logo-referencias/tamal_v2_topdown_crimson.svg) |
| **V3** | Asomado en esquina (`-26°` dentro del squircle) | Bosque & Lima | Máximo carisma en Dock de macOS / iPad | [tamal_v3_peek_lime.svg](logo-referencias/tamal_v3_peek_lime.svg) |
| **V4** | Contrapicado 3/4 Izquierda (`-5°`) | Amatista & Magenta | Herramienta *pro* estilo Linear / Raycast | [tamal_v4_hero_violet.svg](logo-referencias/tamal_v4_hero_violet.svg) |
| **V5** | Diagonal rápida (`+22°`, sprint) | Grafito & Ámbar | Velocidad en cobro y pantallas nocturnas (KDS) | [tamal_v5_diagonal_obsidian.svg](logo-referencias/tamal_v5_diagonal_obsidian.svg) |

*(Referencia adicional de la exploración paralela: tamal_brand_lab_v2.html incluye también las variantes planas **M3** y la línea ilustrada estilo Cuphead **C1–C3**).*

---

## 4. Paletas de Color Documentadas

### A. Fondos de Marca (Degradados del Squircle)

| Paleta | Inicio (`0%`) | Medio (`50–55%`) | Fin (`100%`) | Color de Ojos |
| :--- | :--- | :--- | :--- | :--- |
| **Rex Original (M1)** | `#FF7A38` | `#EE3B6B` | `#581B6E` | `#270E2E` |
| **Esmeralda & Movimiento (M2)** | `#0EA5E9` | `#10B981` | `#065F46` | `#062E24` |
| **Cobalto & Cian (V1)** | `#1D4ED8` | `#4338CA` | `#06B6D4` | `#1E1B4B` |
| **Terracota & Vino (V2)** | `#FB923C` | `#E11D48` | `#881337` | `#4C0519` |
| **Bosque & Lima (V3)** | `#064E3B` | `#10B981` | `#84CC16` | `#052E23` |
| **Amatista & Magenta (V4)** | `#3B0764` | `#7C3AED` | `#EC4899` | `#2E054E` |
| **Grafito & Ámbar (V5)** | `#27272A` | `#18181B` | `#09090B` *(aura `#F59E0B`)* | `#18181B` |

### B. Superficies del Tamal (Primer Plano)

- **Hoja Marfil / Crema (M1, V1, V4):** `#FFFDF8` → `#FBEED6` → `#ECCE9F` (traslape `#E2BC84` / `#D4AA6E`).
- **Hoja Maíz Dorado (M2, V3, V5):** `#FFFDF4` → `#FDE8BA` → `#F3C572` (traslape `#E5B054` / `#E8BE6B`).
- **Cintas de Acento (cuando no es blanca/crema):**
  - Coral Vivo (M2/V3): `#FF5F3D` → `#FF834F` / `#FF653E`
  - Ámbar Solar (V5): `#F97316` → `#F59E0B`

---

## 5. Tipografía y *Wordmark*

- **Escritura oficial del *wordmark*:** **`tamal`** siempre en **minúsculas** para reforzar la estética moderna de Silicon Valley (`toast`, `stripe`, `linear`, `rex`).
- **Familias recomendadas:**
  - Principal (UI y Marketing): **Plus Jakarta Sans**, **Outfit** o **DM Sans** (`SemiBold 600` / `Bold 700`).
  - Alternativa nativa Apple/Web: **SF Pro Display** / **Inter**.
- **Espaciado (*tracking*):** `-0.03em` a `-0.04em`.
- **Bloqueo horizontal estándar (*Lockup*):** Isotipo a la izquierda (`32px–56px`) + separación de `10px–12px` + `tamal` (con descriptor opcional `POS & ERP` debajo en `12px` con opacidad secundaria).

---

## 6. Reglas de Aplicación en POS, KDS y Tickets

```mermaid
flowchart LR
    A["Isotipo Maestro (512px SVG)"] --> B["App Icon / iPad Dock (64px+)"]
    A --> C["Header POS Light / KDS Dark (32px)"]
    A --> D["Favicon Web (16px)"]
    A --> E["Ticket Térmico 80mm (1 Tinta B/N)"]
```

- **Tamaños mínimos recomendados:**
  - **Con degradado completo y líneas de grano:** `>= 32px`.
  - **Favicon (`16px`):** Mantener la silueta limpia, ojos con alto contraste y cinta sólida; evitar sombras suaves muy difusas.
  - **Impresora térmica (`80mm`, 1 tinta B/N):** Exportar una versión simplificada sin *squircle* relleno (solo contorno negro del tamal, ojos sólidos y cinta con puntas en alto contraste) para evitar manchas en papel térmico.
- **Qué evitar:**
  - No agregar brazos, piernas o boca a la versión principal del logotipo (reservar el estilo ilustrado *Cuphead* únicamente para *stickers*, *merch* o estados vacíos de onboarding).
  - No usar colores de bajo contraste entre el tamal y el fondo del *squircle*.

---

## 7. Próximos Pasos para Cerrar el Kit Final

1. ~~Elegir **1 ángulo ganador** y **1 paleta oficial**~~: V1 con Bosque & Lima (#2052).
2. Generar el **paquete de entrega final**:
   - `tamal-icon.svg` (versión oficial a color).
   - `tamal-lockup-light.svg` y `tamal-lockup-dark.svg` (isotipo + tipografía `tamal`).
   - `tamal-thermal-bw.svg` (versión pura a 1 tinta para recibos).
   - ~~Set de *favicons* e íconos~~: listo (#2052).
