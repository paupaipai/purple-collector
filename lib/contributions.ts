import * as Crypto from 'expo-crypto';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

import {
  CONTRIBUTION_MAX_BYTES,
  CONTRIBUTION_MIME_TYPES,
  CONTRIBUTION_TERMS_VERSION,
  COMMUNITY_REVIEW_BUCKET,
} from './constants';
import { supabase } from './supabase';

/**
 * Flujo de aporte de una imagen a una card (FASE D).
 *
 * El envio siempre nace como `community` + `pending` en el bucket PRIVADO de
 * revision. Nada de eso es decision del cliente: la policy
 * "card_images contributor submits own" lo exige en su WITH CHECK, asi que un
 * cliente modificado que intente marcarse `approved`, `is_primary` o escribir
 * en el bucket publico es rechazado por la base.
 *
 * La ruta es `<auth.uid()>/<uuid>.<ext>`, que es lo que espera la policy de
 * Storage "community review insert own": deriva la propiedad del primer
 * segmento del path, sin join.
 */

export type ContributionFailure =
  | 'cancelled'      // el usuario cerro el selector
  | 'unavailable'    // el modulo nativo no esta en este build
  | 'read_failed'    // se eligio una foto pero no se pudo leer
  | 'camera_permission' // no dio permiso de camara
  | 'no_camera'      // no hay camara (p.ej. el simulador)
  | 'permission'     // no dio permiso de galeria
  | 'too_large'      // supera CONTRIBUTION_MAX_BYTES
  | 'bad_type'       // mime fuera de la whitelist
  | 'no_session'     // sin userId
  | 'upload_failed'  // fallo la subida a Storage
  | 'insert_failed'; // fallo el registro en card_images

/** Lado de la photocard. Coincide con card_images.side. */
export type CardSide = 'front' | 'back';

export type ContributionResult =
  | { ok: true; storagePath: string }
  | { ok: false; reason: ContributionFailure; detail?: string };

/**
 * Nada de esperar para siempre.
 *
 * Una promesa nativa que no resuelve NI rechaza deja el flujo colgado sin
 * error, sin aviso y sin nada en pantalla: exactamente el sintoma mas dificil
 * de diagnosticar, porque no deja rastro. Mejor fallar tarde que no fallar.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label}: sin respuesta en ${ms} ms`)), ms),
    ),
  ]);
}

/**
 * Mide la imagen cuando el picker no sabe decir su tamano.
 *
 * El camino rapido del modulo lee el tamano de la cabecera del archivo
 * (`readVisualSizeFrom`), y cuando no lo consigue el llamante hace `?? .zero`:
 * el asset llega con ancho y alto 0. Las consecuencias no son obvias:
 *
 *   - ImageCropper dibuja la imagen a tamano cero, asi que el recuadro abre
 *     vacio y no hay nada que encuadrar;
 *   - normalizeToPhotocard() devuelve null sin w/h, asi que el recorte se salta
 *     y se sube la foto original, sin proporcion de photocard.
 *
 * Se mide con expo-image-manipulator y NO con Image.getSize de React Native:
 * getSize avisa por callbacks, y si el nativo no llama a ninguno la promesa se
 * queda sin resolver para siempre. renderAsync() es una promesa de verdad, que
 * rechaza cuando falla, y ademas es la misma pieza que hara el recorte despues:
 * si no puede abrir la imagen, el recorte tampoco iba a poder.
 */
async function measureImage(uri: string): Promise<{ width: number; height: number } | null> {
  try {
    const rendered = await withTimeout(
      ImageManipulator.manipulate(uri).renderAsync(),
      8000,
      'medir la imagen',
    );
    if (rendered.width && rendered.height) {
      return { width: rendered.width, height: rendered.height };
    }
  } catch (err) {
    console.error('[contributions] no se pudo medir la foto:', err);
  }
  return null;
}

/** Extension a partir del mime, para no confiar en el nombre del archivo. */
function extensionFor(mimeType: string): string {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  return 'jpg';
}

/** Proporcion real de una photocard: 55x85mm. */
const PHOTOCARD_ASPECT = 2 / 3;
/** Techo de ancho. Las legacy del catalogo rondan los 160px, asi que sobra. */
// 800 px sobra para el detalle de la carta (la grilla usa miniatura).
const MAX_WIDTH = 800;

/** Rectangulo de recorte en pixeles de la imagen original. */
export interface CropRect {
  originX: number;
  originY: number;
  width: number;
  height: number;
  /** Giro horario (0/90/180/270) que va ANTES del recorte; el rect es de la imagen girada. */
  rotation?: number;
}

/**
 * Deja la imagen en 2:3 exacto y a un tamano razonable.
 *
 * El encuadre lo elige la persona en ImageCropper y llega aqui como `crop`. Si
 * no llega --por ejemplo si algo fallo antes-- se cae al mayor rectangulo 2:3
 * CENTRADO, que al menos garantiza la proporcion.
 *
 * El encuadre NO puede delegarse en `allowsEditing` del picker: `aspect` solo lo
 * respeta Android, iOS lo ignora y fuerza un recorte cuadrado, y web no recorta.
 * El primer aporte de prueba entro en 158x162 por eso.
 *
 * Sale siempre en JPEG (antes un PNG seguia en PNG y pesaba hasta 1,5 MB). La
 * transparencia no importa: el recorte es un rectangulo de la foto, sin fondo
 * transparente que conservar.
 */
export async function normalizeToPhotocard(
  asset: ImagePicker.ImagePickerAsset,
  mimeType: string,
  crop?: CropRect,
): Promise<{ uri: string; width: number; height: number } | null> {
  const w = asset.width;
  const h = asset.height;
  if (!w || !h) return null;

  let rect = crop;
  if (!rect) {
    let cropW = w;
    let cropH = Math.round(w / PHOTOCARD_ASPECT);
    if (cropH > h) {
      cropH = h;
      cropW = Math.round(h * PHOTOCARD_ASPECT);
    }
    rect = {
      originX: Math.round((w - cropW) / 2),
      originY: Math.round((h - cropH) / 2),
      width: cropW,
      height: cropH,
    };
  }

  const cropW = rect.width;
  // El giro primero: el rect del cropper esta en pixeles de la imagen girada.
  const base = ImageManipulator.manipulate(asset.uri);
  const rotated = rect.rotation ? base.rotate(rect.rotation) : base;
  const { rotation: _r, ...cropRect } = rect;
  const context = rotated.crop(cropRect);

  if (cropW > MAX_WIDTH) context.resize({ width: MAX_WIDTH });

  const rendered = await context.renderAsync();
  const saved = await rendered.saveAsync({
    // Siempre JPEG al 75 %: una foto de photocard no necesita transparencia, y
    // en PNG pesaba hasta 1,5 MB. 800x1200 al 75 % deja ~150-250 kB, con
    // detalle de sobra para una futura opcion de "ampliar".
    compress: 0.75,
    format: SaveFormat.JPEG,
  });

  return { uri: saved.uri, width: saved.width, height: saved.height };
}

/**
 * Abre la galeria y devuelve el asset elegido, ya validado contra los limites
 * del bucket. Se valida ANTES de subir para dar un error legible en vez de un
 * 400 del storage.
 */
export type PickedImage =
  | { ok: true; asset: ImagePicker.ImagePickerAsset }
  | { ok: false; reason: ContributionFailure };

/**
 * Opciones comunes de la galeria y de la camara.
 *
 * "Cannot load representation of type public.jpeg".
 *
 * El modulo tiene dos caminos para leer la foto. El RAPIDO copia el archivo
 * original pidiendo el tipo generico `public.image`. El LENTO pide el primer
 * tipo que el asset declara --que suele ser `public.jpeg`-- y falla cuando el
 * sistema no puede producir esos bytes, que es lo que pasa con varios assets
 * del simulador.
 *
 * El camino rapido solo se toma si NO hay allowsEditing, si la calidad es 1 y
 * si el modo de representacion es `current` (el de por defecto). De los tres,
 * el que nos sacaba de ahi era `quality: 0.9`.
 *
 * Poner 1 no empeora nada: normalizeToPhotocard() recorta y reencoda despues
 * con compress 0.75, asi que pedirle al picker que reencode primero era
 * comprimir dos veces y perder calidad para nada.
 *
 * Sin el cropper nativo: se comporta distinto en cada plataforma. El encuadre
 * lo elige la persona en ImageCropper, que es igual en las tres.
 */
const PICKER_OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ['images'],
  allowsEditing: false,
  quality: 1,
  exif: false,
};

/**
 * Lo que pasa DESPUES de que la persona elija o dispare, que es identico en los
 * dos caminos.
 */
async function finishPick(result: ImagePicker.ImagePickerResult): Promise<PickedImage> {
  if (result.canceled || !result.assets || result.assets.length === 0) {
    return { ok: false, reason: 'cancelled' };
  }

  const asset = result.assets[0];

  // Sin dimensiones no se puede encuadrar ni recortar, y el fallo seria MUDO:
  // el cropper abriria vacio. Se miden aqui, una sola vez, en vez de que cada
  // pantalla tenga que acordarse.
  if (!asset.width || !asset.height) {
    const measured = await measureImage(asset.uri);
    if (!measured) {
      console.error('[contributions] no se pudo medir la foto:', asset.uri);
      return { ok: false, reason: 'read_failed' };
    }
    console.warn('[contributions] el picker no dio tamano; medido:', measured);
    return { ok: true, asset: { ...asset, ...measured } };
  }

  // Ni el tamano ni el mime del original se validan aca: normalizeToPhotocard()
  // recorta, reescala y reencoda, asi que lo que importa es el archivo
  // RESULTANTE. Validar el original rechazaria una foto de movil de 8 MP que
  // normalizada pesa 200 kB.
  return { ok: true, asset };
}

/** Elegir una foto de la galeria. */
export async function pickContributionImage(): Promise<PickedImage> {
  // expo-image-picker es un modulo nativo: en un dev client o un build anterior
  // a su instalacion no existe, y llamarlo lanza. Sin este guard, tocar
  // "Aportar imagen" reventaria la pantalla en vez de dar un aviso.
  //
  // Pedir el permiso sirve ademas para SABER si el modulo esta: si esta llamada
  // pasa, el modulo existe, y cualquier fallo posterior es de la foto elegida,
  // no del build. Sin esa distincion todo error acababa diciendo "actualiza la
  // app", que manda a la persona a hacer algo que no arregla nada.
  try {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return { ok: false, reason: 'permission' };
  } catch (err) {
    console.error('[contributions] image picker unavailable:', err);
    return { ok: false, reason: 'unavailable' };
  }

  let result: ImagePicker.ImagePickerResult;
  try {
    // Sin tope, una galeria que no devuelve deja el flujo colgado sin error y
    // sin nada en pantalla. 5 minutos es de sobra para elegir una foto.
    result = await withTimeout(
      ImagePicker.launchImageLibraryAsync({ ...PICKER_OPTIONS }),
      300000,
      'elegir foto',
    );
  } catch (err) {
    // Aca el modulo ya demostro que existe, asi que esto es la foto: puede ser
    // un asset que iOS no logra materializar, o uno que ya no esta.
    console.error('[contributions] no se pudo leer la foto elegida:', err);
    return { ok: false, reason: 'read_failed' };
  }

  return finishPick(result);
}

/**
 * Hacer la foto con la camara.
 *
 * Es el camino natural para aportar: tienes la photocard en la mano. La galeria
 * sigue existiendo para fotos que ya tienes hechas.
 *
 * OJO: el simulador de iOS NO tiene camara. Alli esto devuelve 'no_camera' en
 * vez de un error opaco, porque es lo primero que va a pasarle a quien lo
 * pruebe sin un dispositivo.
 */
export async function captureContributionImage(): Promise<PickedImage> {
  try {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return { ok: false, reason: 'camera_permission' };
  } catch (err) {
    console.error('[contributions] camara no disponible en este build:', err);
    return { ok: false, reason: 'unavailable' };
  }

  let result: ImagePicker.ImagePickerResult;
  try {
    result = await withTimeout(
      ImagePicker.launchCameraAsync({ ...PICKER_OPTIONS }),
      300000,
      'hacer foto',
    );
  } catch (err) {
    // En un simulador el modulo existe y el permiso pasa, pero no hay camara
    // que abrir. Se distingue para poder decirlo con claridad.
    console.error('[contributions] no se pudo abrir la camara:', err);
    return { ok: false, reason: 'no_camera' };
  }

  return finishPick(result);
}

/**
 * Sube una imagen al bucket PRIVADO de revision y devuelve lo que hace falta
 * para registrarla.
 *
 * Esta separado del insert porque hay dos cosas que se aportan --una imagen
 * para una card existente (`card_images`) y una card nueva entera
 * (`card_submissions`)-- y la parte de la imagen es exactamente la misma. Lo
 * unico que cambia es el prefijo de la ruta, que sirve para saber de un vistazo
 * que hay en el bucket.
 *
 * La ruta empieza SIEMPRE por el uid porque la policy de Storage
 * "community review insert own" deriva la propiedad del primer segmento del
 * path; los segmentos siguientes son libres.
 */
export async function uploadReviewImage(params: {
  userId: string;
  asset: ImagePicker.ImagePickerAsset;
  crop?: CropRect;
  /** Segundo segmento de la ruta. 'cards' para una propuesta de card nueva. */
  folder?: string;
}): Promise<
  | {
      ok: true;
      storagePath: string;
      mime: string;
      width: number | null;
      height: number | null;
      byteSize: number;
    }
  | { ok: false; reason: ContributionFailure; detail?: string }
> {
  const { userId, asset, crop, folder } = params;
  const sourceMime = asset.mimeType ?? 'image/jpeg';

  // Si el normalizado falla se sube el original: es mejor un aporte con mal
  // encuadre --que el moderador puede rechazar-- que perderlo entero.
  let normalized: { uri: string; width: number; height: number } | null = null;
  try {
    normalized = await normalizeToPhotocard(asset, sourceMime, crop);
  } catch (err) {
    console.error('[contributions] no se pudo normalizar el encuadre:', err);
  }

  // El mime tiene que describir el archivo que se sube, no el que se eligio:
  // normalizeToPhotocard() siempre devuelve JPEG, asi que un HEIC o PNG del
  // carrete llega al bucket como JPEG. Subirlo con el mime original lo haria
  // rechazar por la whitelist.
  const finalMime = normalized ? 'image/jpeg' : sourceMime;

  // Solo hace falta comprobar la whitelist en el camino de respaldo: lo que sale
  // del normalizador siempre es png o jpeg.
  if (!normalized && !CONTRIBUTION_MIME_TYPES.includes(finalMime)) {
    return { ok: false, reason: 'bad_type' };
  }

  const finalUri = normalized?.uri ?? asset.uri;
  const segments = [userId, folder, `${Crypto.randomUUID()}.${extensionFor(finalMime)}`];
  const storagePath = segments.filter(Boolean).join('/');

  // En React Native no hay Blob util para el SDK de storage; el camino fiable
  // es leer el file:// como ArrayBuffer.
  let body: ArrayBuffer;
  try {
    const response = await fetch(finalUri);
    body = await response.arrayBuffer();
  } catch (err: any) {
    return { ok: false, reason: 'upload_failed', detail: String(err?.message ?? err) };
  }

  // Ahora si: el limite del bucket se comprueba sobre los bytes reales, justo
  // antes de mandarlos, para dar un error legible en vez de un 400 del storage.
  if (body.byteLength > CONTRIBUTION_MAX_BYTES) {
    return { ok: false, reason: 'too_large' };
  }

  const { error: uploadError } = await supabase.storage
    .from(COMMUNITY_REVIEW_BUCKET)
    .upload(storagePath, body, { contentType: finalMime, upsert: false, cacheControl: '31536000' });

  if (uploadError) {
    return { ok: false, reason: 'upload_failed', detail: uploadError.message };
  }

  return {
    ok: true,
    storagePath,
    mime: finalMime,
    width: normalized?.width ?? asset.width ?? null,
    height: normalized?.height ?? asset.height ?? null,
    byteSize: body.byteLength,
  };
}

/**
 * Sube el asset y registra la aportacion.
 *
 * Los terminos no son decorativos: la constraint
 * card_images_community_has_terms rechaza la fila sin `terms_accepted_at` y
 * `terms_version`, asi que no hay forma de registrar un aporte sin dejar
 * constancia de que se aceptaron.
 */
export async function submitContribution(params: {
  cardId: number;
  userId: string | null;
  asset: ImagePicker.ImagePickerAsset;
  /** Encuadre elegido en ImageCropper. Sin el se recorta al centro. */
  crop?: CropRect;
  /** Lado de la photocard. Cada lado se modera por separado. */
  side?: CardSide;
}): Promise<ContributionResult> {
  const { cardId, userId, asset, crop, side = 'front' } = params;
  if (!userId) return { ok: false, reason: 'no_session' };

  const uploaded = await uploadReviewImage({ userId, asset, crop });
  if (!uploaded.ok) return uploaded;

  const { error: insertError } = await supabase.from('card_images').insert({
    card_id: cardId,
    bucket_id: COMMUNITY_REVIEW_BUCKET,
    storage_path: uploaded.storagePath,
    source_type: 'community',
    status: 'pending',
    is_primary: false,
    side,
    contributed_by: userId,
    terms_accepted_at: new Date().toISOString(),
    terms_version: CONTRIBUTION_TERMS_VERSION,
    width: uploaded.width,
    height: uploaded.height,
    // El tamano del asset original ya no aplica tras recortar y reescalar; el
    // real es el del buffer que se acaba de subir.
    byte_size: uploaded.byteSize,
  });

  if (insertError) {
    // El objeto ya subio pero la fila no entro. Sin esto quedaria un huerfano
    // en el bucket que nada referencia -- exactamente los 33 que la auditoria
    // encontro en `photocards`. La policy de DELETE del bucket de revision
    // permite al autor borrar lo propio, asi que esta limpieza si es posible.
    await supabase.storage.from(COMMUNITY_REVIEW_BUCKET).remove([uploaded.storagePath]);
    return { ok: false, reason: 'insert_failed', detail: insertError.message };
  }

  return { ok: true, storagePath: uploaded.storagePath };
}

/** Aportes propios sin resolver: card_id -> lados en revision. */
export type PendingContributions = Map<number, Set<CardSide>>;

/** Suma lados en revision a una card, sin mutar el mapa original. */
export function addPendingSides(
  prev: PendingContributions,
  cardId: number,
  sides: CardSide[],
): PendingContributions {
  if (sides.length === 0) return prev;
  const next = new Map(prev);
  next.set(cardId, new Set([...(prev.get(cardId) ?? []), ...sides]));
  return next;
}

/**
 * Las cards del usuario con una aportacion propia sin resolver, y que lado
 * (frente / reverso) esta en revision.
 *
 * La policy "card_images contributor reads own" es la que hace esto posible sin
 * exponer nada: solo devuelve las filas de quien consulta.
 */
export async function fetchMyPendingContributions(
  userId: string | null,
  cardIds: number[],
): Promise<PendingContributions> {
  const result: PendingContributions = new Map();
  if (!userId || cardIds.length === 0) return result;

  const { data, error } = await supabase
    .from('card_images')
    .select('card_id, side')
    .eq('contributed_by', userId)
    .eq('status', 'pending')
    .in('card_id', cardIds);

  if (error || !data) return result;
  for (const row of data as { card_id: number; side: CardSide | null }[]) {
    const sides = result.get(row.card_id) ?? new Set<CardSide>();
    sides.add(row.side ?? 'front');
    result.set(row.card_id, sides);
  }
  return result;
}

/**
 * Lados de una card con una imagen de la comunidad en revision, de cualquier
 * persona (RPC card_pending_sides). No dice de quien es. Sin sesion o ante un
 * error devuelve vacio: el modal simplemente no muestra el aviso.
 */
export async function fetchCardPendingSides(cardId: number): Promise<Set<CardSide>> {
  const out = new Set<CardSide>();
  try {
    const { data, error } = await supabase.rpc('card_pending_sides', { p_card_id: cardId });
    if (error) return out;
    for (const row of (data ?? []) as { side: string | null }[]) {
      out.add(row.side === 'back' ? 'back' : 'front');
    }
  } catch {
    // sin aviso
  }
  return out;
}
