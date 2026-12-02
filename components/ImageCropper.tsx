import { Image } from 'expo-image';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  Dimensions,
  PanResponder,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

import { COLORS } from '../lib/constants';
import { useI18n } from '../lib/I18nContext';

/**
 * Recorte 2:3 con encuadre manual.
 *
 * Existe porque `allowsEditing` del image picker no es portable: Android respeta
 * el aspect, iOS lo ignora y fuerza un recorte cuadrado, y web no recorta. Antes
 * se compensaba recortando al centro a ciegas, que resolvia la proporcion pero
 * no dejaba elegir QUE parte de la foto entra.
 *
 * Se usa PanResponder, de React Native, en vez de react-native-gesture-handler:
 * no esta instalado, es nativo --implicaria otro rebuild-- y para mover y
 * escalar una imagen el gesto no necesita correr fuera del hilo de JS. De paso
 * funciona igual en las tres plataformas.
 */

/** Proporcion real de una photocard: 55x85mm. */
const ASPECT = 2 / 3;

export interface CropRect {
  originX: number;
  originY: number;
  width: number;
  height: number;
  /**
   * Giro en grados (0, 90, 180, 270, horario) que se aplica ANTES de recortar.
   * El rect esta en pixeles de la imagen ya girada.
   */
  rotation?: number;
}

interface Props {
  visible: boolean;
  /** Titulo a mostrar. Por defecto "Encuadra la photocard". */
  title?: string;
  /** Ancho/alto del marco. Por defecto 2:3 (photocard); 1 para el avatar. */
  aspect?: number;
  /**
   * Guia dibujada sobre el marco: 'card' (borde de photocard con esquinas
   * redondeadas), 'circle' (como se vera un avatar) o 'none'. Por defecto
   * 'card' si el marco es de photocard.
   */
  guide?: 'card' | 'circle' | 'none';
  uri: string | null;
  /** Dimensiones reales del archivo, en pixeles. */
  imageWidth: number;
  imageHeight: number;
  onCancel: () => void;
  onConfirm: (crop: CropRect) => void;
}

export default function ImageCropper({
  visible, title, aspect = ASPECT, guide, uri, imageWidth, imageHeight, onCancel, onConfirm,
}: Props) {
  const { t } = useI18n();
  const guideKind = guide ?? (aspect === ASPECT ? 'card' : 'none');
  // Las photocards llegan casi siempre con un filo del fondo alrededor (y en
  // las esquinas, que son redondeadas): se arranca un 3 % mas cerca para que
  // ese filo quede fuera sin que la persona tenga que hacer nada.
  const initialZoom = guideKind === 'card' ? 1.03 : 1;

  // Giro elegido con el boton "Girar". Algunas camaras de Android guardan la
  // foto acostada cuando el telefono esta plano (photocard sobre la mesa): el
  // sensor no sabe donde es "arriba". Girar aca lo corrige para cualquier foto.
  const [rotation, setRotation] = useState(0);
  const sideways = rotation % 180 !== 0;
  // Medidas de la imagen tal como se ve, ya girada.
  const viewW = sideways ? imageHeight : imageWidth;
  const viewH = sideways ? imageWidth : imageHeight;

  /**
   * El boton atras de Android lo daba el Modal; aqui hay que atenderlo a mano.
   */
  useEffect(() => {
    if (!visible || Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onCancel();
      return true;
    });
    return () => sub.remove();
  }, [visible, onCancel]);

  // El marco: lo mas ancho que quepa dejando aire, sin pasarse de alto.
  const frame = useMemo(() => {
    const { width: sw, height: sh } = Dimensions.get('window');
    let w = sw - 64;
    let h = w / aspect;
    const maxH = sh * 0.6;
    if (h > maxH) { h = maxH; w = h * aspect; }
    return { w, h };
  }, [visible, aspect]);

  // Escala minima: la imagen tiene que CUBRIR el marco, nunca dejar huecos.
  const baseScale = useMemo(() => {
    if (!viewW || !viewH) return 1;
    return Math.max(frame.w / viewW, frame.h / viewH);
  }, [frame.w, frame.h, viewW, viewH]);

  // Multiplicador del usuario sobre baseScale. Nunca baja de 1 para que el
  // invariante de cobertura se mantenga solo.
  const [zoom, setZoom] = useState(initialZoom);
  // Desplazamiento del centro de la imagen respecto del centro del marco.
  const [offset, setOffset] = useState({ x: 0, y: 0 });

  // Los gestos necesitan leer el estado sin recrear el PanResponder en cada
  // render, de ahi las refs espejo.
  const zoomRef = useRef(initialZoom);
  const offsetRef = useRef({ x: 0, y: 0 });

  // El componente no se desmonta al cerrarse (devuelve null): sin esto, la
  // siguiente foto abriria con el zoom y la posicion de la anterior.
  useEffect(() => {
    if (!visible) return;
    zoomRef.current = initialZoom;
    offsetRef.current = { x: 0, y: 0 };
    setZoom(initialZoom);
    setOffset({ x: 0, y: 0 });
    setRotation(0);
  }, [visible, uri, initialZoom]);
  const gestureStart = useRef({ x: 0, y: 0, zoom: 1, distance: 0 });

  /** Impide que la imagen se despegue del marco. */
  const clamp = (x: number, y: number, z: number) => {
    const shownW = viewW * baseScale * z;
    const shownH = viewH * baseScale * z;
    const maxX = Math.max(0, (shownW - frame.w) / 2);
    const maxY = Math.max(0, (shownH - frame.h) / 2);
    return {
      x: Math.min(maxX, Math.max(-maxX, x)),
      y: Math.min(maxY, Math.max(-maxY, y)),
    };
  };

  const distanceBetween = (touches: any[]) => {
    const [a, b] = touches;
    return Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
  };

  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,

    onPanResponderGrant: (evt) => {
      const touches = evt.nativeEvent.touches;
      gestureStart.current = {
        x: offsetRef.current.x,
        y: offsetRef.current.y,
        zoom: zoomRef.current,
        distance: touches.length === 2 ? distanceBetween(touches) : 0,
      };
    },

    onPanResponderMove: (evt, gesture) => {
      const touches = evt.nativeEvent.touches;

      if (touches.length === 2) {
        // Pellizco. Si el gesto empezo con un dedo y se sumo el segundo, se
        // toma esa distancia como referencia en vez de arrastrar un valor viejo.
        const dist = distanceBetween(touches);
        if (gestureStart.current.distance === 0) {
          gestureStart.current.distance = dist;
          gestureStart.current.zoom = zoomRef.current;
          return;
        }
        const next = Math.min(5, Math.max(1,
          gestureStart.current.zoom * (dist / gestureStart.current.distance)));
        zoomRef.current = next;
        setZoom(next);
        const clamped = clamp(offsetRef.current.x, offsetRef.current.y, next);
        offsetRef.current = clamped;
        setOffset(clamped);
        return;
      }

      const clamped = clamp(
        gestureStart.current.x + gesture.dx,
        gestureStart.current.y + gesture.dy,
        zoomRef.current,
      );
      offsetRef.current = clamped;
      setOffset(clamped);
    },
  }), [baseScale, frame.w, frame.h, viewW, viewH]);

  /** Gira 90 grados en sentido horario y vuelve a centrar. */
  const rotate = () => {
    setRotation(r => (r + 90) % 360);
    zoomRef.current = initialZoom;
    offsetRef.current = { x: 0, y: 0 };
    setZoom(initialZoom);
    setOffset({ x: 0, y: 0 });
  };

  const reset = () => {
    zoomRef.current = initialZoom;
    offsetRef.current = { x: 0, y: 0 };
    setZoom(initialZoom);
    setOffset({ x: 0, y: 0 });
  };

  // Botones de zoom: en la web con mouse no hay pellizco, y sin ellos no habia
  // forma de acercar.
  const stepZoom = (delta: number) => {
    const next = Math.min(5, Math.max(1, Math.round((zoomRef.current + delta) * 100) / 100));
    zoomRef.current = next;
    setZoom(next);
    const clamped = clamp(offsetRef.current.x, offsetRef.current.y, next);
    offsetRef.current = clamped;
    setOffset(clamped);
  };

  /** Pasa el marco de coordenadas de pantalla a pixeles de la imagen. */
  const confirm = () => {
    const scale = baseScale * zoomRef.current;
    const shownW = viewW * scale;
    const shownH = viewH * scale;

    const cropW = Math.round(frame.w / scale);
    const cropH = Math.round(frame.h / scale);
    const originX = Math.round((shownW / 2 - offsetRef.current.x - frame.w / 2) / scale);
    const originY = Math.round((shownH / 2 - offsetRef.current.y - frame.h / 2) / scale);

    onConfirm({
      // El redondeo puede sacar un pixel fuera de rango y el manipulador falla
      // con un rect que no cabe, asi que se acota al tamano real.
      originX: Math.min(Math.max(0, originX), Math.max(0, viewW - cropW)),
      originY: Math.min(Math.max(0, originY), Math.max(0, viewH - cropH)),
      width: Math.min(cropW, viewW),
      height: Math.min(cropH, viewH),
      rotation,
    });
  };

  // La caja de la imagen va con sus medidas SIN girar; el giro es visual y es
  // alrededor de su centro, que coincide con el del marco. Asi lo que se ve
  // ocupa viewW x viewH, que es lo que miden clamp() y confirm().
  const boxW = imageWidth * baseScale * zoom;
  const boxH = imageHeight * baseScale * zoom;

  // NO es un <Modal> a proposito.
  //
  // Un Modal de React Native es una presentacion de UIKit, y iOS la rechaza si
  // hay otra en curso -- por ejemplo el selector de fotos cerrandose, que es
  // justo el momento en que esto se abre. El rechazo es MUDO para JS: no hay
  // error, el componente cree que esta visible, y queda una capa montada que se
  // come los toques. Sintoma: la pantalla se queda pegada y no pasa nada.
  //
  // Una capa absoluta dentro del arbol que ya existe no presenta nada: no puede
  // chocar, no depende de cuanto dure una animacion ajena, y se comporta igual
  // en las tres plataformas. Se pierde el boton atras de Android, que se
  // repone arriba a mano.
  if (!visible || !uri) return null;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="auto">
      <View style={styles.backdrop}>
        <Text style={styles.title}>{title ?? t('cropTitle')}</Text>
        <Text style={styles.hint}>{t(guideKind === 'card' ? 'cropHintCard' : 'cropHint')}</Text>

        <View style={[styles.frame, { width: frame.w, height: frame.h }]} {...responder.panHandlers}>
          {uri ? (
            <Image
              source={{ uri }}
              style={{
                width: boxW,
                height: boxH,
                transform: [
                  { translateX: offset.x },
                  { translateY: offset.y },
                  { rotate: `${rotation}deg` },
                ],
              }}
              contentFit="fill"
            />
          ) : null}
          {/* Guia: no recorta nada, solo muestra donde debe quedar el borde. */}
          {guideKind === 'card' && (
            <View pointerEvents="none" style={[styles.guideCard, { borderRadius: frame.w * 0.07 }]} />
          )}
          {guideKind === 'circle' && (
            <View pointerEvents="none" style={[styles.guideCircle, { borderRadius: frame.w / 2 }]} />
          )}
        </View>

        <View style={styles.zoomRow}>
          <TouchableOpacity onPress={() => stepZoom(-0.05)} activeOpacity={0.7} style={styles.zoomBtn}
            accessibilityRole="button" accessibilityLabel="-">
            <Text style={styles.zoomText}>−</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={reset} activeOpacity={0.7} style={styles.reset}>
            <Text style={styles.resetText}>{t('cropReset')}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={rotate} activeOpacity={0.7} style={styles.rotateBtn}
            accessibilityRole="button" accessibilityLabel={t('cropRotate')}>
            <Text style={styles.rotateText}>↻ {t('cropRotate')}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => stepZoom(0.05)} activeOpacity={0.7} style={styles.zoomBtn}
            accessibilityRole="button" accessibilityLabel="+">
            <Text style={styles.zoomText}>+</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.actions}>
          <TouchableOpacity onPress={onCancel} activeOpacity={0.7} style={[styles.btn, styles.cancel]}>
            <Text style={styles.cancelText}>{t('cancel')}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={confirm} activeOpacity={0.7} style={[styles.btn, styles.confirm]}>
            <Text style={styles.confirmText}>{t('cropConfirm')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(5,0,15,0.96)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  title: { fontSize: 16, fontWeight: '800', color: COLORS.textPrimary },
  hint: { fontSize: 12, color: COLORS.textMuted, marginTop: 6, marginBottom: 18, textAlign: 'center' },
  guideCard: {
    ...StyleSheet.absoluteFillObject,
    margin: 3,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: 'rgba(233,213,255,0.75)',
  },
  guideCircle: {
    ...StyleSheet.absoluteFillObject,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: 'rgba(233,213,255,0.75)',
  },
  zoomRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 14 },
  zoomBtn: {
    width: 40, height: 40, borderRadius: 20,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: COLORS.borderActive, backgroundColor: 'rgba(168,85,247,0.12)',
  },
  zoomText: { fontSize: 20, fontWeight: '800', color: COLORS.purple3, lineHeight: 22 },
  frame: {
    overflow: 'hidden',
    borderRadius: 12,
    backgroundColor: '#000',
    borderWidth: 2,
    borderColor: COLORS.purple2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reset: { paddingVertical: 6, paddingHorizontal: 12 },
  rotateBtn: {
    height: 40, paddingHorizontal: 14, borderRadius: 20,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: COLORS.borderActive, backgroundColor: 'rgba(168,85,247,0.12)',
  },
  rotateText: { fontSize: 13, fontWeight: '800', color: COLORS.purple3 },
  resetText: { fontSize: 12, fontWeight: '700', color: COLORS.purple3 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 18, width: '100%', maxWidth: 380 },
  btn: { flex: 1, alignItems: 'center', paddingVertical: 13, borderRadius: 12 },
  cancel: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)' },
  cancelText: { fontSize: 13, fontWeight: '700', color: COLORS.textSecondary },
  confirm: { backgroundColor: COLORS.purple1 },
  confirmText: { fontSize: 13, fontWeight: '800', color: '#fff' },
});
