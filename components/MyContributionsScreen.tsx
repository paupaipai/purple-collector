import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import ContributionStatusPill, { ContributionPointsPill } from './ContributionStatusPill';
import ErrorView from './ErrorView';
import GalaxyBackground from './GalaxyBackground';
import GlassCard from './GlassCard';
import { useAuth } from '../hooks/useAuth';
import {
  MyContribution,
  MyReport,
  useMyContributions,
  useMyHandle,
  useMyReportedImages,
  useMyReports,
} from '../hooks/useMyContributions';
import { CARD_SUBMISSIONS_ENABLED, COLORS } from '../lib/constants';
import { formatPoints } from '../lib/challenge';
import { useDialog } from '../lib/DialogContext';
import { getContributionsSeenAt, markContributionsSeen } from '../lib/contributionsSeen';
import { useI18n } from '../lib/I18nContext';
import { ImageStatus, ReportReason, ReportStatus } from '../lib/types';

/**
 * Mis aportes: donde vive lo que esta persona ha aportado.
 *
 * Es la pestaña Aportes (`app/(tabs)/contributions.tsx`). La ruta vieja
 * `/my-contributions` redirige aca.
 *
 * POR QUE ES UN TAB Y NO UN BOTON
 *
 * Un tab es un lugar al que se vuelve, no una accion que se hace una vez. Si
 * esto solo abriera el formulario seria un boton disfrazado de destino: entras,
 * subes, y no hay razon para volver.
 *
 * Lo que justifica el sitio fijo es la lista de abajo. Antes se podia aportar y
 * no habia NINGUN sitio donde enterarse de si se aprobo: quien aporta a ciegas
 * no aporta dos veces. Aportar es la accion de arriba; saber en que quedo es la
 * razon de volver.
 */

/**
 * En que quedo un reporte, dicho para quien lo hizo. "Se mantiene" junta
 * resolved_kept y dismissed: para quien reporto la diferencia no cambia nada.
 */
const REPORT_STATUS_STYLE: Record<ReportStatus, { color: string; icon: any; key: string }> = {
  open:             { color: COLORS.gold,      icon: 'time-outline',             key: 'statusPendingReview' },
  resolved_removed: { color: COLORS.green,     icon: 'checkmark-circle-outline', key: 'reportStatusRemoved' },
  resolved_kept:    { color: COLORS.textMuted, icon: 'eye-outline',              key: 'reportStatusKept' },
  dismissed:        { color: COLORS.textMuted, icon: 'eye-outline',              key: 'reportStatusKept' },
};

const REPORT_REASON_KEY: Partial<Record<ReportReason, string>> = {
  copyright: 'reportCopyright',
  wrong_card: 'reportWrongCard',
  inappropriate: 'reportInappropriate',
  low_quality: 'reportLowQuality',
};

type Filter = 'all' | ImageStatus;

const FILTERS: { id: Filter; key: string }[] = [
  { id: 'all',      key: 'contribFilterAll' },
  { id: 'pending',  key: 'contribFilterPending' },
  { id: 'approved', key: 'contribFilterApproved' },
  { id: 'rejected', key: 'contribFilterRejected' },
];

export default function MyContributionsScreen() {
  const router = useRouter();
  const { t, lang } = useI18n();
  const { alert } = useDialog();
  const { userId } = useAuth();
  const [filter, setFilter] = useState<Filter>('all');
  const { items, loading, error, refetch, silentRefetch } = useMyContributions(userId);
  const { handle, refetch: refetchHandle } = useMyHandle(userId);
  const { reports, refetch: refetchReports } = useMyReports(userId);
  const { reportedIds, refetch: refetchReported } = useMyReportedImages(userId);

  // Visita anterior: lo revisado despues de esa marca se resalta como "Nuevo".
  // Se lee al entrar y enseguida se marca esta visita, asi que el globito de la
  // pestaña vuelve a 0 pero los resaltados se mantienen mientras se mira.
  // undefined = todavia leyendo; null = nunca entro (todo resuelto es nuevo).
  const [prevSeenAt, setPrevSeenAt] = useState<string | null | undefined>(undefined);
  useFocusEffect(useCallback(() => {
    if (!userId) return;
    let cancelled = false;
    getContributionsSeenAt(userId).then(seen => {
      if (cancelled) return;
      setPrevSeenAt(seen);
      markContributionsSeen(userId);
    });
    return () => { cancelled = true; };
  }, [userId]));

  const isNew = (item: MyContribution) => {
    if (prevSeenAt === undefined || item.status === 'pending') return false;
    // Lo ultimo que le paso: aprobada/rechazada, o despues reemplazada/retirada.
    const last = [item.reviewedAt, item.changedAt].filter(Boolean).sort().pop();
    return !!last && (prevSeenAt === null || last > prevSeenAt);
  };

  // Volver de la bandeja de moderacion es justo cuando esta lista cambia: lo
  // que estaba "en revision" pasa a aprobado o rechazado. Sin esto se quedaba
  // con lo que hubiera al montar la tab, que es la primera vez que entras.
  useFocusEffect(useCallback(() => {
    silentRefetch();
    refetchReports();
    refetchReported();
    // Al volver de ponerse el nombre de usuario, para que el aviso se vaya solo.
    refetchHandle();
  }, [silentRefetch, refetchHandle, refetchReports, refetchReported]));

  const refreshAll = useCallback(() => {
    refetch();
    refetchReports();
    refetchReported();
  }, [refetch, refetchReports, refetchReported]);

  const isNewReport = (r: MyReport) =>
    prevSeenAt !== undefined
    && r.status !== 'open'
    && !!r.resolvedAt
    && (prevSeenAt === null || r.resolvedAt > prevSeenAt);

  // Aportar imagenes se hace desde la ficha de cada card: el boton explica
  // eso y lleva al catalogo. Con propuestas de cards nuevas encendidas, abre
  // directamente ese formulario.
  const onContribute = () => {
    if (CARD_SUBMISSIONS_ENABLED) {
      router.push('/contribute/new-card');
      return;
    }
    alert(t('contributeCtaHowTitle'), t('contributeCtaHowDesc'), [
      { text: t('cancel'), style: 'cancel' },
      { text: t('contributeCtaGo'), onPress: () => router.navigate('/') },
    ]);
  };

  // Total del concurso vigente: suma de los 0,5 de cada lado que sigue vigente.
  // Solo si hay estado del concurso (no hay concurso o la cuenta no participa
  // -> no se muestra).
  const inChallenge = items.some(i => i.challengeState != null);
  const totalPoints = items.reduce((sum, i) => sum + i.challengePoints, 0);

  const visible = filter === 'all' ? items : items.filter(i => i.status === filter);

  return (
    <View style={styles.root}>
      <GalaxyBackground />
      <SafeAreaView style={styles.flex} edges={['top']}>
        <View style={styles.header}>
          <Text style={styles.title}>{t('myContributionsTitle')}</Text>
        </View>

        <ScrollView
          contentContainerStyle={styles.body}
          refreshControl={
            <RefreshControl refreshing={false} onRefresh={refreshAll} tintColor={COLORS.purple2} />
          }
        >
          {/* La accion, arriba y grande: es a lo que se viene la primera vez. */}
          <TouchableOpacity onPress={onContribute} activeOpacity={0.85} style={styles.cta}>
            <Ionicons name="add" size={18} color={COLORS.bg} />
            <Text style={styles.ctaTitle}>{t('contributeCta')}</Text>
          </TouchableOpacity>

          {inChallenge && (
            <TouchableOpacity onPress={() => router.push('/challenge')} activeOpacity={0.85}>
              <GlassCard style={styles.totalCard}>
                <Ionicons name="trophy-outline" size={20} color={COLORS.purple3} />
                <Text style={styles.totalLabel}>{t('contributionPointsEarned')}</Text>
                <Text style={styles.totalValue}>{formatPoints(totalPoints, lang)}</Text>
                <Ionicons name="chevron-forward" size={16} color={COLORS.textMuted} />
              </GlassCard>
            </TouchableOpacity>
          )}

          {/* Filtros por estado. Los reportes solo salen en "Todos". */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
            {FILTERS.map(f => {
              const active = f.id === filter;
              return (
                <TouchableOpacity
                  key={f.id}
                  onPress={() => setFilter(f.id)}
                  activeOpacity={0.8}
                  style={[styles.chip, active && styles.chipActive]}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>{t(f.key as any)}</Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {/* Solo si YA aporto algo: antes de aportar, pedir un handle es
              pedir un dato porque si. */}
          {!handle && items.length > 0 && (
            <TouchableOpacity
              onPress={() => router.push('/profile?handle=1')}
              activeOpacity={0.8}
            >
              <GlassCard style={styles.handleCard}>
                <Ionicons name="at" size={18} color={COLORS.gold} />
                <View style={styles.flex}>
                  <Text style={styles.handleTitle}>{t('handleNudgeTitle')}</Text>
                  <Text style={styles.handleDesc}>{t('handleNudgeDesc')}</Text>
                </View>
                <Ionicons name="chevron-forward" size={16} color={COLORS.textMuted} />
              </GlassCard>
            </TouchableOpacity>
          )}

          {loading ? (
            <ActivityIndicator color={COLORS.purple2} style={styles.spinner} />
          ) : error ? (
            <ErrorView message={error} onRetry={refetch} />
          ) : items.length === 0 ? (
            <GlassCard style={styles.empty}>
              <Ionicons name="sparkles-outline" size={26} color={COLORS.textMuted} />
              <Text style={styles.emptyTitle}>{t('myContributionsEmpty')}</Text>
              <Text style={styles.emptyDesc}>{t('myContributionsEmptyDesc')}</Text>
            </GlassCard>
          ) : visible.length === 0 ? (
            <Text style={styles.filterEmpty}>{t('contribFilterEmpty')}</Text>
          ) : (
            visible.map(item => {
              const sub = [
                item.subtitle,
                item.side ? t(item.side === 'back' ? 'sideBack' : 'sideFront') : null,
              ].filter(Boolean).join(' · ');
              return (
                <TouchableOpacity
                  key={item.key}
                  onPress={() => router.push(`/contribution/${item.key}`)}
                  activeOpacity={0.8}
                >
                  <GlassCard style={styles.item}>
                    <View style={styles.itemRow}>
                      {item.thumbUrl ? (
                        <Image source={{ uri: item.thumbUrl }} style={styles.thumb} contentFit="cover" />
                      ) : (
                        <View style={[styles.thumb, styles.thumbEmpty]}>
                          <Ionicons name="image-outline" size={16} color={COLORS.textMuted} />
                        </View>
                      )}

                      <View style={styles.flex}>
                        <Text style={styles.itemTitle} numberOfLines={2}>{item.title}</Text>
                        {sub ? <Text style={styles.itemSub} numberOfLines={1}>{sub}</Text> : null}

                        <View style={styles.statusRow}>
                          <ContributionStatusPill item={item} />
                          <ContributionPointsPill item={item} />
                          {isNew(item) && (
                            <View style={styles.newTag}>
                              <Text style={styles.newTagText}>{t('contributionNew')}</Text>
                            </View>
                          )}
                          {/* Reportada y en revision: solo un aviso, el detalle lo explica. */}
                          {item.status === 'approved' && item.imageId != null && reportedIds.has(item.imageId) && (
                            <Ionicons name="flag-outline" size={13} color={COLORS.gold} />
                          )}
                        </View>

                      </View>

                      <Ionicons name="chevron-forward" size={16} color={COLORS.textMuted} />
                    </View>
                  </GlassCard>
                </TouchableOpacity>
              );
            })
          )}

          {/* Mis reportes: solo si hizo alguno. Va aqui y no en otra pantalla
              porque es la misma pregunta -- "mande algo, en que quedo". */}
          {filter === 'all' && reports.length > 0 && (
            <>
              <Text style={styles.sectionTitle}>{t('myReports')}</Text>
              {reports.map(r => {
                const st = REPORT_STATUS_STYLE[r.status] ?? REPORT_STATUS_STYLE.open;
                const reasonKey = REPORT_REASON_KEY[r.reason];
                return (
                  <GlassCard key={`rep-${r.id}`} style={styles.item}>
                    <View style={styles.itemRow}>
                      <View style={[styles.thumb, styles.thumbEmpty]}>
                        <Ionicons name="flag-outline" size={16} color={COLORS.textMuted} />
                      </View>
                      <View style={styles.flex}>
                        <Text style={styles.itemTitle} numberOfLines={2}>
                          {r.cardName ?? t('reportCardUnknown')}
                        </Text>
                        {r.subtitle ? <Text style={styles.itemSub} numberOfLines={1}>{r.subtitle}</Text> : null}
                        <Text style={styles.kind}>
                          {reasonKey ? t(reasonKey as any) : t('reportKind')}
                        </Text>
                        <View style={styles.statusRow}>
                          <Ionicons name={st.icon} size={13} color={st.color} />
                          <Text style={[styles.statusText, { color: st.color }]}>{t(st.key as any)}</Text>
                          {isNewReport(r) && (
                            <View style={styles.newTag}>
                              <Text style={styles.newTagText}>{t('contributionNew')}</Text>
                            </View>
                          )}
                        </View>
                      </View>
                    </View>
                  </GlassCard>
                );
              })}
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  flex: { flex: 1 },
  header: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10 },
  title: { fontSize: 24, fontWeight: '800', color: COLORS.textPrimary },

  body: { padding: 12, gap: 10, paddingBottom: 28 },

  cta: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: 14, borderRadius: 14, backgroundColor: COLORS.purple3,
  },
  ctaTitle: { fontSize: 14, fontWeight: '800', color: COLORS.bg },

  totalCard: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  totalLabel: { flex: 1, fontSize: 13, fontWeight: '700', color: COLORS.textSecondary },
  totalValue: { fontSize: 20, fontWeight: '900', color: COLORS.purple3 },
  filters: { gap: 6, paddingVertical: 2 },
  chip: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 9,
    backgroundColor: 'rgba(255,255,255,0.07)',
  },
  chipActive: { backgroundColor: COLORS.purple1 },
  chipText: { fontSize: 12, fontWeight: '700', color: COLORS.textSecondary },
  chipTextActive: { color: '#fff' },
  filterEmpty: { fontSize: 12, color: COLORS.textMuted, textAlign: 'center', marginTop: 20 },


  handleCard: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    borderColor: COLORS.gold + '44',
  },
  handleTitle: { fontSize: 13, fontWeight: '800', color: COLORS.textPrimary },
  handleDesc: { fontSize: 11, lineHeight: 15, color: COLORS.textMuted, marginTop: 2 },

  sectionTitle: {
    fontSize: 11, fontWeight: '800', color: COLORS.textMuted,
    letterSpacing: 0.6, marginTop: 8, marginLeft: 4,
  },
  spinner: { marginTop: 28 },

  empty: { alignItems: 'center', gap: 6, paddingVertical: 28 },
  emptyTitle: { fontSize: 14, fontWeight: '800', color: COLORS.textPrimary },
  emptyDesc: { fontSize: 12, color: COLORS.textMuted, textAlign: 'center' },

  item: { gap: 0 },
  itemRow: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  thumb: {
    width: 46, aspectRatio: 2 / 3, borderRadius: 7,
    backgroundColor: '#0d0520',
    borderWidth: 1, borderColor: 'rgba(168,85,247,0.2)',
  },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  itemTitle: { fontSize: 13, fontWeight: '800', color: COLORS.textPrimary },
  itemSub: { fontSize: 11, color: COLORS.textSecondary, marginTop: 1 },
  kind: { fontSize: 9, color: COLORS.textMuted, marginTop: 3, letterSpacing: 0.3 },
  statusRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  statusText: { fontSize: 11, fontWeight: '800' },
  reportedRow: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    marginTop: 9, marginLeft: 57,
  },
  reportedText: { fontSize: 11, color: COLORS.gold, flex: 1, lineHeight: 15 },
  newTag: {
    marginLeft: 4, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999,
    backgroundColor: COLORS.purple1,
  },
  newTagText: { fontSize: 9, fontWeight: '800', color: '#fff', letterSpacing: 0.3 },
  reason: {
    fontSize: 11, fontStyle: 'italic', color: COLORS.textSecondary,
    marginTop: 9, lineHeight: 15, marginLeft: 57,
  },
});
