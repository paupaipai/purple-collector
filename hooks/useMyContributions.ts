import { useCallback, useEffect, useState } from 'react';

import { COMMUNITY_REVIEW_BUCKET } from '../lib/constants';
import { getContributionsSeenAt } from '../lib/contributionsSeen';
import { ReportReason, ReportStatus } from '../lib/types';
import { getCardImageUrl, supabase } from '../lib/supabase';
import { fetchMyImageStates, ImageChallengeState } from '../lib/challenge';
import { t } from '../lib/i18n';
import { ImageStatus } from '../lib/types';

/**
 * Lo que esta persona ha aportado, con el resultado de cada cosa.
 *
 * Es el bucle que faltaba. Hasta ahora se podia aportar una imagen o proponer
 * una card y no habia NINGUN sitio donde enterarse de si se aprobo o se
 * rechazo: habia que acordarse de la card e ir a mirarla al album. Quien aporta
 * sin saber en que quedo no aporta una segunda vez.
 *
 * Junta dos tablas porque son dos cosas distintas que se aportan:
 *
 *   - `card_images`      una imagen para una card que YA existe
 *   - `card_submissions` una card que no estaba en el catalogo
 *
 * Las dos tienen el mismo ciclo (pending -> approved | rejected) y el mismo
 * motivo de rechazo, asi que en la lista se ven igual y solo las distingue una
 * etiqueta. Para quien aporta, "mande algo y esto paso" es una sola historia.
 */

export type ContributionKind = 'image' | 'card';

export interface MyContribution {
  /** Unico entre las dos tablas: los ids se repiten. */
  key: string;
  kind: ContributionKind;
  /** id de card_images; null en las propuestas de card nueva. */
  imageId: number | null;
  status: ImageStatus;
  /** Nombre de la card: el propuesto, o el de la card que ya existia. */
  title: string;
  /** Album y miembro, para ubicarla sin abrir nada. */
  subtitle: string;
  createdAt: string;
  /** Cuando se aprobo o rechazo; null si sigue en revision. */
  reviewedAt: string | null;
  /** Firmada si sigue en revision, publica si ya se aprobo. */
  thumbUrl: string | null;
  rejectionReason: string | null;
  /** Para saltar al album cuando ya esta publicada. */
  albumId: number | null;
  /** Estado en el concurso vigente (solo imagenes); null si no hay concurso. */
  challengeState: ImageChallengeState | null;
  /** Puntos que da hoy en el concurso (0 o 0,5). */
  challengePoints: number;
  /** Cuando se reemplazo o retiro: cuenta como resultado nuevo. */
  changedAt: string | null;
  /** Lado de la card que se aporto (solo imagenes). */
  side: 'front' | 'back' | null;
  /** Donde esta el archivo: para borrarlo al cancelar un envio pendiente. */
  bucketId: string;
  storagePath: string;
}

// 10 minutos: lo que dura mirar la lista, sin dejar URLs vivas de mas.
const SIGNED_URL_TTL_SECONDS = 600;

/**
 * Si esta persona tiene handle publico.
 *
 * Sin handle, lo que aporta sale SIN FIRMAR: la pastilla `@` de la grilla solo
 * aparece si card_images.contributor_handle tiene algo. Nada se lo decia, asi
 * que se aportaba y la atribucion no salia nunca sin explicacion.
 */
export function useMyHandle(userId: string | null) {
  const [handle, setHandle] = useState<string | null>(null);

  const fetchHandle = useCallback(async () => {
    if (!userId) {
      setHandle(null);
      return;
    }
    const { data } = await supabase
      .from('user_profiles')
      .select('username')
      .eq('id', userId)
      .single();
    setHandle(data?.username ?? null);
  }, [userId]);

  useEffect(() => { fetchHandle(); }, [fetchHandle]);

  return { handle, refetch: fetchHandle };
}

export function useMyContributions(userId: string | null) {
  const [items, setItems] = useState<MyContribution[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchAll = useCallback(async (silent = false) => {
    if (!userId) {
      setItems([]);
      setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    setError(null);

    // Las dos policies de lectura ("contributor reads own" y "submitter reads
    // own") ya devuelven solo lo propio; el filtro explicito esta para que la
    // consulta diga lo que quiere, no para protegerla.
    const [images, subs, states] = await Promise.all([
      supabase
        .from('card_images')
        .select('id, card_id, side, status, rejection_reason, created_at, reviewed_at, bucket_id, storage_path')
        .eq('contributed_by', userId)
        .eq('source_type', 'community')
        .order('created_at', { ascending: false }),
      supabase
        .from('card_submissions')
        .select(`
          id, status, rejection_reason, created_at, reviewed_at, bucket_id, storage_path,
          member, card_name, album_id, created_card_id, album_unlisted, notes,
          albums ( name )
        `)
        .eq('submitted_by', userId)
        .order('created_at', { ascending: false }),
      fetchMyImageStates(),
    ]);

    if (images.error || subs.error) {
      setError((images.error ?? subs.error)!.message);
      setLoading(false);
      return;
    }

    // Dos motivos para mirar cards_full: las imagenes aportadas no llevan el
    // nombre de la card encima, y una propuesta APROBADA necesita la imagen de
    // la card que creo -- su propio storage_path apunta al bucket de revision,
    // de donde la edge function ya borro el objeto al publicarlo.
    const cardIds = Array.from(new Set([
      ...(images.data ?? []).map((r: any) => r.card_id as number),
      ...(subs.data ?? []).map((r: any) => r.created_card_id as number | null).filter(Boolean),
    ])) as number[];
    const { data: cards } = cardIds.length > 0
      ? await supabase
          .from('cards_full')
          .select('id, card_name, member, album_id, album_name, primary_image_path, primary_image_bucket')
          .in('id', cardIds)
      : { data: [] as any[] };

    const cardById = new Map<number, any>((cards ?? []).map((c: any) => [c.id, c]));

    // Una sola llamada para firmar todo lo que sigue en el bucket privado: una
    // por fila serian N viajes para pintar una lista.
    const privatePaths = [
      ...(images.data ?? []),
      ...(subs.data ?? []),
    ]
      .filter((r: any) => r.bucket_id === COMMUNITY_REVIEW_BUCKET)
      .map((r: any) => r.storage_path as string);

    const urlByPath = new Map<string, string>();
    if (privatePaths.length > 0) {
      const { data: signed } = await supabase.storage
        .from(COMMUNITY_REVIEW_BUCKET)
        .createSignedUrls(privatePaths, SIGNED_URL_TTL_SECONDS);
      for (const s of signed ?? []) {
        if ((s as any).signedUrl && !(s as any).error) {
          urlByPath.set((s as any).path, (s as any).signedUrl);
        }
      }
    }

    /** Publica si ya salio del bucket de revision; firmada si sigue dentro. */
    const thumbFor = (row: any): string | null =>
      row.bucket_id === COMMUNITY_REVIEW_BUCKET
        ? urlByPath.get(row.storage_path) ?? null
        : getCardImageUrl({
            primary_image_path: row.storage_path,
            primary_image_bucket: row.bucket_id,
          });

    // Aprobar una propuesta crea ADEMAS una fila en card_images, porque asi es
    // como la imagen queda publicada. Pero para quien aporto es UNA sola cosa:
    // sin esto su propuesta aparecia dos veces, como "Card nueva" y como
    // "Imagen para una card existente".
    //
    // Se identifica por el NOMBRE DE ARCHIVO, que es el uuid que genero la
    // subida y viaja con la imagen pase lo que pase. Antes se comparaba la ruta
    // entera (`<cardId>/<archivo>`) y bastaba mover la imagen de card para que
    // dejara de emparejar y el aporte volviera a salir dos veces.
    //
    // Sigue sin usarse card_id, que seria lo obvio: asi, si mas adelante aporta
    // OTRA imagen a esa misma card, esa si se ve -- otro envio, otro uuid.
    const nombreArchivo = (ruta: string) => String(ruta).split('/').pop();
    const publicadaPorPropuesta = new Set(
      (subs.data ?? [])
        .filter((r: any) => r.status === 'approved' && r.created_card_id)
        .map((r: any) => nombreArchivo(r.storage_path)),
    );

    const fromImages: MyContribution[] = (images.data ?? [])
      .filter((row: any) => !publicadaPorPropuesta.has(nombreArchivo(row.storage_path)))
      .map((row: any) => {
      const card = cardById.get(row.card_id);
      const st = states.get(row.id);
      return {
        challengeState: st?.state ?? null,
        challengePoints: st?.points ?? 0,
        changedAt: st?.changedAt ?? null,
        key: `img-${row.id}`,
        kind: 'image' as const,
        imageId: row.id as number,
        status: row.status as ImageStatus,
        title: card?.card_name ?? `#${row.card_id}`,
        subtitle: [card?.album_name, card?.member].filter(Boolean).join(' · '),
        createdAt: row.created_at,
        reviewedAt: row.reviewed_at ?? null,
        thumbUrl: thumbFor(row),
        rejectionReason: row.rejection_reason,
        albumId: card?.album_id ?? null,
        side: row.side === 'back' ? 'back' as const : row.side === 'front' ? 'front' as const : null,
        bucketId: row.bucket_id,
        storagePath: row.storage_path,
      };
    });

    const fromSubs: MyContribution[] = (subs.data ?? []).map((row: any) => {
      // Una propuesta aprobada ya no tiene imagen propia: su storage_path
      // apunta al bucket de revision y ese objeto se borro al publicarla. La
      // que hay que enseñar es la de la card que creo.
      const creada = row.created_card_id ? cardById.get(row.created_card_id) : null;
      const thumb = creada?.primary_image_path
        ? getCardImageUrl({
            primary_image_path: creada.primary_image_path,
            primary_image_bucket: creada.primary_image_bucket,
          })
        : thumbFor(row);

      return {
        challengeState: null,
        challengePoints: 0,
        changedAt: null,
        key: `sub-${row.id}`,
        kind: 'card' as const,
        imageId: null,
        status: row.status as ImageStatus,
        // Sin album no hay nombre de card: se muestra la descripcion que dio.
        title: row.album_unlisted ? (row.notes ?? '') : row.card_name,
        subtitle: [row.album_unlisted ? t('albumUnlistedTag') : row.albums?.name, row.member]
          .filter(Boolean).join(' · '),
        createdAt: row.created_at,
        reviewedAt: row.reviewed_at ?? null,
        thumbUrl: thumb,
        rejectionReason: row.rejection_reason,
        albumId: row.album_id ?? null,
        side: null,
        bucketId: row.bucket_id,
        storagePath: row.storage_path,
      };
    });

    // Las dos listas vienen ordenadas por separado; se mezclan por fecha para
    // que lo ultimo que mandaste este arriba, sea del tipo que sea.
    setItems(
      [...fromImages, ...fromSubs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    );
    setLoading(false);
  }, [userId]);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  // Memoizadas, y esto NO es cosmetico: las pantallas hacen
  //   useFocusEffect(useCallback(() => silentRefetch(), [silentRefetch]))
  // y useFocusEffect depende de la identidad del callback. Si estas funciones
  // se recrearan en cada render, el efecto se volveria a disparar despues de
  // cada setState que el propio fetch provoca: refrescar -> render -> nueva
  // identidad -> refrescar. Medido antes de arreglarlo: 87 consultas en 25
  // segundos con la app QUIETA.
  const refetchNow = useCallback(() => fetchAll(false), [fetchAll]);
  const refetchSilently = useCallback(() => fetchAll(true), [fetchAll]);

  return {
    items, loading, error,
    refetch: refetchNow,
    silentRefetch: refetchSilently,
  };
}

/**
 * Cancela un envio que sigue en revision: borra la fila y el archivo del bucket
 * de revision. Las policies solo dejan borrar lo propio y pendiente
 * ("contributor deletes own pending" / "submitter deletes own pending"), asi
 * que si mientras tanto se aprobo o rechazo, no se borra nada y devuelve false.
 *
 * El archivo va despues de la fila: si fallara, queda un objeto huerfano en un
 * bucket privado, que es mucho mejor que una fila pendiente sin imagen.
 */
export async function cancelContribution(item: MyContribution): Promise<boolean> {
  if (item.status !== 'pending') return false;
  const table = item.kind === 'image' ? 'card_images' : 'card_submissions';
  const id = Number(item.key.split('-')[1]);
  const { data, error } = await supabase
    .from(table)
    .delete()
    .eq('id', id)
    .eq('status', 'pending')
    .select('id');
  if (error || !data || data.length === 0) return false;
  if (item.bucketId === COMMUNITY_REVIEW_BUCKET && item.storagePath) {
    await supabase.storage.from(COMMUNITY_REVIEW_BUCKET).remove([item.storagePath]);
  }
  return true;
}

/**
 * Resultados nuevos (aprobados o rechazados desde la ultima visita a "Mis
 * aportes") y cuantos siguen en revision. Para el globito de la pestaña Aportes.
 *
 * Solo cuenta (`head: true`), no baja filas: el globito no necesita la lista.
 *
 * Las propuestas APROBADAS no se cuentan aparte: aprobar una crea su fila en
 * card_images (approved, con reviewed_at), que ya entra en el primer conteo.
 * Contarla tambien en card_submissions la sumaria dos veces.
 */
export function useContributionsSummary(userId: string | null) {
  const [newCount, setNewCount] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);

  const fetchSummary = useCallback(async () => {
    if (!userId) {
      setNewCount(0);
      setPendingCount(0);
      return;
    }
    const seenAt = await getContributionsSeenAt(userId);

    let images = supabase.from('card_images').select('id', { count: 'exact', head: true })
      .eq('contributed_by', userId).eq('source_type', 'community')
      .in('status', ['approved', 'rejected']);
    let subs = supabase.from('card_submissions').select('id', { count: 'exact', head: true })
      .eq('submitted_by', userId).eq('status', 'rejected');
    if (seenAt) {
      images = images.gt('reviewed_at', seenAt);
      subs = subs.gt('reviewed_at', seenAt);
    }

    const [newImages, newSubs, pendImages, pendSubs, reports, states] = await Promise.all([
      images,
      subs,
      supabase.from('card_images').select('id', { count: 'exact', head: true })
        .eq('contributed_by', userId).eq('source_type', 'community').eq('status', 'pending'),
      supabase.from('card_submissions').select('id', { count: 'exact', head: true })
        .eq('submitted_by', userId).eq('status', 'pending'),
      // Pocos por persona: se traen y se cuentan aca.
      fetchMyReports(userId),
      fetchMyImageStates(),
    ]);
    // Reemplazos por calidad: no cambian reviewed_at de la imagen propia, asi
    // que se cuentan aparte. (Los retiros si lo cambian y ya entran arriba.)
    const newReplaced = [...states.values()].filter(s =>
      s.state === 'replaced' && !!s.changedAt && (!seenAt || s.changedAt > seenAt)).length;
    const newReports = reports.filter(r =>
      r.status !== 'open' && !!r.resolvedAt && (!seenAt || r.resolvedAt > seenAt)).length;

    // Ante un error se deja lo que habia: mejor eso que un contador en 0 falso.
    if (!newImages.error && !newSubs.error) {
      setNewCount((newImages.count ?? 0) + (newSubs.count ?? 0) + newReports + newReplaced);
    }
    if (!pendImages.error && !pendSubs.error) {
      setPendingCount((pendImages.count ?? 0) + (pendSubs.count ?? 0));
    }
  }, [userId]);

  useEffect(() => { fetchSummary(); }, [fetchSummary]);

  return { newCount, pendingCount, refetch: fetchSummary };
}

/** Un reporte que hizo esta persona, con lo minimo para ubicarlo. */
export interface MyReport {
  id: number;
  status: ReportStatus;
  reason: ReportReason;
  createdAt: string;
  resolvedAt: string | null;
  cardName: string | null;
  subtitle: string;
  albumId: number | null;
}

/**
 * Los reportes propios (RPC my_image_reports, SECURITY DEFINER: la imagen
 * retirada ya no es legible por quien reporto, y aun asi hay que decirle de que
 * card era). Si la funcion falla o no existe, la lista queda vacia y la seccion
 * no se muestra: nunca rompe la pantalla de aportes.
 */
export async function fetchMyReports(userId: string | null): Promise<MyReport[]> {
  if (!userId) return [];
  const { data, error } = await supabase.rpc('my_image_reports');
  if (error || !Array.isArray(data)) return [];
  return data.map((r: any) => ({
    id: r.id,
    status: r.status as ReportStatus,
    reason: r.reason as ReportReason,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at ?? null,
    cardName: r.card_name ?? null,
    subtitle: [r.album_name, r.member].filter(Boolean).join(' · '),
    albumId: r.album_id ?? null,
  }));
}

export function useMyReports(userId: string | null) {
  const [reports, setReports] = useState<MyReport[]>([]);
  const load = useCallback(async () => {
    setReports(await fetchMyReports(userId));
  }, [userId]);
  useEffect(() => { load(); }, [load]);
  return { reports, refetch: load };
}

/**
 * Ids de las imagenes propias con un reporte abierto (RPC my_reported_images).
 * Solo eso: ni quien reporto ni el motivo. Si falla, conjunto vacio.
 */
export function useMyReportedImages(userId: string | null) {
  const [ids, setIds] = useState<Set<number>>(new Set());
  const load = useCallback(async () => {
    if (!userId) { setIds(new Set()); return; }
    const { data, error } = await supabase.rpc('my_reported_images');
    if (error || !Array.isArray(data)) return;
    setIds(new Set(data.map((r: any) => r.card_image_id as number)));
  }, [userId]);
  useEffect(() => { load(); }, [load]);
  return { reportedIds: ids, refetch: load };
}
