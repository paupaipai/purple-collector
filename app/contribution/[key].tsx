import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import ContributionStatusPill from '../../components/ContributionStatusPill';
import GalaxyBackground from '../../components/GalaxyBackground';
import GlassCard from '../../components/GlassCard';
import ScreenHeader from '../../components/ScreenHeader';
import { useAuth } from '../../hooks/useAuth';
import { cancelContribution, useMyContributions, useMyReportedImages } from '../../hooks/useMyContributions';
import { COLORS } from '../../lib/constants';
import { useDialog } from '../../lib/DialogContext';
import { useI18n } from '../../lib/I18nContext';
import { formatPoints } from '../../lib/challenge';
import { goBack } from '../../lib/navigation';
import { rejectionReasonKey } from '../../lib/submissions';

/** Por que una imagen no suma (o dejo de sumar). Solo si ya se reviso. */
const CHALLENGE_NOTE_KEY: Partial<Record<string, string>> = {
  replaced: 'contributionReplacedNote',
  taken_down: 'contributionTakenDownNote',
  voided: 'contributionVoidedNote',
  not_eligible: 'contributionNotEligibleNote',
};

/**
 * Detalle de un envio de "Mis aportes": la imagen grande, en que quedo y por
 * que. Mientras siga en revision se puede cancelar; despues ya no le pertenece
 * a quien lo envio (la traza de moderacion tiene que sobrevivir).
 */
export default function ContributionDetail() {
  const { key } = useLocalSearchParams<{ key: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t, lang } = useI18n();
  const { alert } = useDialog();
  const { userId } = useAuth();
  const { items, loading } = useMyContributions(userId);
  const { reportedIds } = useMyReportedImages(userId);
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const item = items.find(i => i.key === key);

  const onCancel = async () => {
    if (!item) return;
    setCancelling(true);
    const ok = await cancelContribution(item);
    setCancelling(false);
    setConfirming(false);
    if (ok) goBack(router, '/contributions');
    else alert(t('contributionCancel'), t('contributionCancelFailed'));
  };

  const sentLabel = !item ? '' : item.kind === 'card'
    ? t('contributionSentCard')
    : t(item.side === 'back' ? 'contributionSentBack' : 'contributionSentFront');

  const cancelDesc = !item ? '' : item.kind === 'card'
    ? t('contributionCancelDescCard')
    : t(item.side === 'back' ? 'contributionCancelDescBack' : 'contributionCancelDescFront');

  const sentOn = item
    ? t('contributionSentOn').replace('{date}', new Date(item.createdAt).toLocaleDateString(
        lang === 'en' ? 'en-US' : 'es-CL', { day: 'numeric', month: 'short', year: 'numeric' }))
    : '';

  const reason = item?.status === 'rejected' && item.rejectionReason
    ? (() => {
        // Token del enum ('wrong_card') o frase libre de un retiro por reporte.
        const k = rejectionReasonKey(item.rejectionReason!);
        return k ? t(k as any) : item.rejectionReason!;
      })()
    : null;
  const noteKey = item && item.status !== 'pending' && item.challengeState
    ? CHALLENGE_NOTE_KEY[item.challengeState]
    : undefined;
  const reported = !!item && item.status === 'approved' && item.imageId != null && reportedIds.has(item.imageId);

  return (
    <View style={styles.root}>
      <GalaxyBackground />
      <SafeAreaView style={styles.flex} edges={['top']}>
        <ScreenHeader title={t('contributionDetailTitle')} fallback="/contributions" />

        {loading ? (
          <ActivityIndicator color={COLORS.purple2} style={styles.spinner} />
        ) : !item ? (
          <Text style={styles.notFound}>{t('contributionNotFound')}</Text>
        ) : (
          <>
            <ScrollView contentContainerStyle={styles.body}>
              <GlassCard style={styles.card}>
                <Text style={styles.title}>{item.title}</Text>
                {item.subtitle ? <Text style={styles.sub}>{item.subtitle}</Text> : null}

                {item.thumbUrl ? (
                  <Image source={{ uri: item.thumbUrl }} style={styles.image} contentFit="cover" />
                ) : (
                  <View style={[styles.image, styles.imageEmpty]}>
                    <Ionicons name="image-outline" size={32} color={COLORS.textMuted} />
                  </View>
                )}

                <Text style={styles.sentLabel}>{sentLabel}</Text>
                <View style={styles.pillWrap}><ContributionStatusPill item={item} /></View>

                {/* Puntos de esta photocard en el concurso: +0,5 por lado vigente. */}
                {item.status === 'approved' && item.challengeState != null && (
                  <View style={styles.pointsBox}>
                    <Text style={[styles.pointsValue, item.challengePoints <= 0 && { color: COLORS.textMuted }]}>
                      {item.challengePoints > 0
                        ? `+${formatPoints(item.challengePoints, lang)}`
                        : '0'}
                    </Text>
                    <Text style={styles.pointsLabel}>{t('contributionPointsEarned')}</Text>
                  </View>
                )}
              </GlassCard>

              <Text style={styles.meta}>{sentOn}</Text>

              {reported && (
                <View style={styles.noteRow}>
                  <Ionicons name="flag-outline" size={13} color={COLORS.gold} />
                  <Text style={[styles.note, { color: COLORS.gold }]}>{t('contributionReported')}</Text>
                </View>
              )}
              {/* El motivo entero: es lo unico que permite corregir y reintentar. */}
              {reason ? <Text style={styles.note}>{reason}</Text> : null}
              {noteKey ? <Text style={styles.note}>{t(noteKey as any)}</Text> : null}
            </ScrollView>

            <View style={[styles.footer, { paddingBottom: insets.bottom + 12 }]}>
              {item.status === 'pending' ? (
                <TouchableOpacity onPress={() => setConfirming(true)} activeOpacity={0.85} style={styles.dangerBtn}>
                  <Text style={styles.dangerText}>{t('contributionCancel')}</Text>
                </TouchableOpacity>
              ) : item.status === 'approved' && item.albumId != null ? (
                <TouchableOpacity
                  onPress={() => router.push(`/album/${item.albumId}`)}
                  activeOpacity={0.85}
                  style={styles.secondaryBtn}
                >
                  <Text style={styles.secondaryText}>{t('contributionOpenAlbum')}</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </>
        )}
      </SafeAreaView>

      {/* Confirmacion como hoja inferior, sobre la pantalla atenuada. */}
      <Modal visible={confirming} transparent animationType="fade" onRequestClose={() => setConfirming(false)}>
        <Pressable style={styles.backdrop} onPress={() => !cancelling && setConfirming(false)}>
          <Pressable style={[styles.sheet, { paddingBottom: insets.bottom + 16 }]} onPress={() => {}}>
            <View style={styles.grabber} />
            <Text style={styles.sheetTitle}>{t('contributionCancelTitle')}</Text>
            <Text style={styles.sheetDesc}>{cancelDesc}</Text>
            <TouchableOpacity onPress={onCancel} disabled={cancelling} activeOpacity={0.85} style={styles.dangerBtn}>
              {cancelling
                ? <ActivityIndicator color={COLORS.textPrimary} />
                : <Text style={styles.dangerText}>{t('contributionCancelConfirm')}</Text>}
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setConfirming(false)}
              disabled={cancelling}
              activeOpacity={0.85}
              style={styles.secondaryBtn}
            >
              <Text style={styles.secondaryText}>{t('contributionCancelKeep')}</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  flex: { flex: 1 },
  spinner: { marginTop: 40 },
  notFound: { color: COLORS.textMuted, textAlign: 'center', marginTop: 40, fontSize: 13 },

  body: { paddingHorizontal: 16, paddingBottom: 24, gap: 10 },
  card: { gap: 0, paddingVertical: 16 },
  title: { fontSize: 18, fontWeight: '800', color: COLORS.textPrimary },
  sub: { fontSize: 12, color: COLORS.textSecondary, marginTop: 3 },
  image: {
    width: '62%', aspectRatio: 2 / 3, alignSelf: 'center', marginTop: 16,
    borderRadius: 10, backgroundColor: '#0d0520',
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)',
  },
  imageEmpty: { alignItems: 'center', justifyContent: 'center' },
  sentLabel: { fontSize: 13, fontWeight: '800', color: COLORS.textPrimary, textAlign: 'center', marginTop: 14 },
  pillWrap: { alignItems: 'center', marginTop: 10 },
  pointsBox: {
    alignItems: 'center', marginTop: 14, paddingVertical: 10, borderRadius: 12,
    backgroundColor: 'rgba(192,132,252,0.12)',
  },
  pointsValue: { fontSize: 24, fontWeight: '900', color: COLORS.purple3 },
  pointsLabel: { fontSize: 11, fontWeight: '700', color: COLORS.textSecondary, marginTop: 2 },
  meta: { fontSize: 12, color: COLORS.textSecondary, marginLeft: 4 },
  noteRow: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
  note: { flex: 1, fontSize: 12, lineHeight: 17, fontStyle: 'italic', color: COLORS.textSecondary, marginLeft: 4 },

  footer: { paddingHorizontal: 16, paddingTop: 8 },
  dangerBtn: {
    paddingVertical: 14, borderRadius: 12, alignItems: 'center',
    backgroundColor: COLORS.pink + '33', borderWidth: 1, borderColor: COLORS.pink + '66',
  },
  dangerText: { fontSize: 14, fontWeight: '800', color: COLORS.textPrimary },
  secondaryBtn: {
    paddingVertical: 14, borderRadius: 12, alignItems: 'center',
    backgroundColor: 'rgba(168,85,247,0.18)', borderWidth: 1, borderColor: 'rgba(168,85,247,0.35)',
  },
  secondaryText: { fontSize: 14, fontWeight: '800', color: COLORS.textPrimary },

  backdrop: { flex: 1, backgroundColor: 'rgba(5,0,15,0.6)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: COLORS.surface1, borderTopLeftRadius: 22, borderTopRightRadius: 22,
    borderWidth: 1, borderColor: COLORS.border,
    paddingHorizontal: 18, paddingTop: 10, gap: 10,
  },
  grabber: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: COLORS.purple3, marginBottom: 6 },
  sheetTitle: { fontSize: 18, fontWeight: '800', color: COLORS.textPrimary },
  sheetDesc: { fontSize: 13, color: COLORS.textSecondary, marginBottom: 6 },
});
