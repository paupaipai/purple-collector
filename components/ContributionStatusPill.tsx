import { StyleSheet, Text, View } from 'react-native';

import { MyContribution } from '../hooks/useMyContributions';
import { formatPoints } from '../lib/challenge';
import { COLORS } from '../lib/constants';
import { useI18n } from '../lib/I18nContext';

/**
 * En que quedo un aporte, como pastilla de color. La usan la lista de "Mis
 * aportes" y el detalle de cada envio, asi que se ven igual en los dos.
 *
 * El concurso distingue dentro de "aprobada" las reemplazadas por una de mejor
 * calidad y las retiradas despues de aprobarse: para quien aporto son
 * resultados distintos y cada uno tiene su color.
 */
export function contributionStatus(item: MyContribution): { color: string; key: string } {
  if (item.challengeState === 'replaced') return { color: COLORS.purple3, key: 'statusReplaced' };
  if (item.challengeState === 'taken_down') return { color: COLORS.pink, key: 'statusTakenDown' };
  if (item.status === 'approved') return { color: COLORS.green, key: 'statusApproved' };
  if (item.status === 'rejected') return { color: COLORS.pink, key: 'statusRejected' };
  return { color: COLORS.gold, key: 'statusPendingReview' };
}

export default function ContributionStatusPill({ item }: { item: MyContribution }) {
  const { t } = useI18n();
  const { color, key } = contributionStatus(item);
  return (
    <View style={[styles.pill, { backgroundColor: color + '2E' }]}>
      <Text style={[styles.text, { color }]} numberOfLines={1}>{t(key as any)}</Text>
    </View>
  );
}

/**
 * Puntos que gana hoy una photocard aprobada en el concurso vigente: +0,5 si
 * su lado sigue vigente, 0 si se reemplazo, se anulo o no entra al concurso.
 * Nada si no esta aprobada o no hay concurso (sin estado del concurso).
 */
export function ContributionPointsPill({ item }: { item: MyContribution }) {
  const { t, lang } = useI18n();
  if (item.status !== 'approved' || item.challengeState == null) return null;
  const earned = item.challengePoints > 0;
  const color = earned ? COLORS.purple3 : COLORS.textMuted;
  return (
    <View style={[styles.pill, { backgroundColor: color + '2E' }]}>
      <Text style={[styles.text, { color }]} numberOfLines={1}>
        {earned
          ? t('contributionPoints', { n: formatPoints(item.challengePoints, lang) })
          : t('contributionPointsZero')}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 9, paddingVertical: 3, borderRadius: 7,
  },
  text: { fontSize: 11, fontWeight: '800' },
});
