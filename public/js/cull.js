// Reglas para no dibujar lo que la niebla ya tapa. Lógica pura (se prueba en Node).
// Cada lote estático del mapa lleva un `reach`: fracción de la distancia de
// niebla a la que deja de dibujarse.

export const CULL = {
  SMALL: 0.32,    // matorrales, flores, chatarra suelta: se pierden pronto
  STREET: 0.46,  // atrezo de calle (farolas, puestos, carteles): modelos densos que de lejos no se distinguen
  MEDIUM: 0.64,  // rocas, cajas, barreras
  LARGE: 1.02,    // edificios, árboles, colosos
  TALL: 1.62,     // lo que asoma por encima de la niebla baja (torres) se ve más lejos
  TALL_TOP: 24,   // m sobre su propio suelo a partir de los cuales algo cuenta como alto
  AERIAL_SMALL: 170, // m: en vista aérea lo pequeño solo se dibuja así de cerca
  SHADOW_PAD: 26, // m más allá de la caja de sombras hasta donde un lote sigue proyectando
};

// Los adornos de calle pequeños (cy_ac, cy_crates…) se pierden pronto; farolas, puestos y carteles aguantan más.
const SMALL = /^(bush|flowers|deco_scrap|tuft|gravel|cy_(ac|crates|dumpster|vending|kiosk|booth)$)/, STREET = /^cy_/, MEDIUM = /^(rock_|barrier|crate|stone_block|cactus|deco_spool|deco_terminal|deco_generator)/;

// `name`: modelo o tipo de pieza; `top`: cuánto sobresale el lote de SU suelo (m),
// no su cota: un matorral en lo alto de un cerro sigue siendo un matorral. Lo
// pequeño nunca cuenta como alto; el resto sí (una torre, o el depósito de su azotea).
export function batchReach(name = '', top = 0) {
  if (SMALL.test(name)) return CULL.SMALL;
  if (top > CULL.TALL_TOP) return CULL.TALL;
  if (STREET.test(name)) return CULL.STREET;
  if (MEDIUM.test(name)) return CULL.MEDIUM;
  return CULL.LARGE;
}

// `distance`: de la cámara al borde más cercano del lote, en planta (m).
// `aerial` 0..1: en la caída la niebla se abre a más de un kilómetro; lo grande
// se sigue viendo (es la primera imagen de la isla) y lo pequeño no merece dibujarse.
// `detail` 0..1: recorte del nivel de calidad (js/quality.js) para ese lote.
export function batchVisible(distance, reach, fogFar, aerial = 0, detail = 1) {
  if (aerial > 0.25 && reach < CULL.LARGE) return distance < CULL.AERIAL_SMALL * detail;
  return distance < fogFar * reach * detail;
}

// Recorte que le toca a un lote: lo pequeño y mediano usa `small`; los modelos
// grandes repetidos (árboles, colosos, chatarra) usan `large`; la arquitectura
// fundida y lo alto no se recortan nunca: son la silueta de la ciudad.
export function batchDetail(reach, prop, small = 1, large = 1) {
  if (reach < CULL.LARGE) return small;
  return prop && reach === CULL.LARGE ? large : 1;
}

// ¿Proyecta sombra a esa distancia? `extent`: semilado de la caja de sombras.
export function batchCasts(distance, extent) {
  return distance < extent + CULL.SHADOW_PAD;
}

// Cajas de colisión que se pintan en el minimapa: ni piezas construidas, ni
// troncos o postes, ni lo que flota muy por encima del suelo (aros, pasarelas
// altas, brazos de antena). Las torres altas sí salen.
export function onMinimap(box, groundY) {
  if (box.piece || box.trunk || box.noMap) return false;
  return box.min.y - groundY < 12;
}
