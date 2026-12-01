import { Tabs } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AppState, Image } from 'react-native';
import { useAuth } from '../../hooks/useAuth';
import { useContributionsSummary } from '../../hooks/useMyContributions';
import { COLORS, CONTRIBUTIONS_ENABLED } from '../../lib/constants';
import { useI18n } from '../../lib/I18nContext';

// Cambiar de pestaña recalcula el globito, pero no mas de una vez cada tanto:
// son varias consultas y se puede ir y volver entre pestañas muy rapido.
const BADGE_REFRESH_MS = 30_000;

function TabIcon({ source, focused }: { source: any; focused: boolean }) {
  return (
    <Image
      source={source}
      style={{ width: 29, height: 29, opacity: focused ? 1 : 0.45 }}
      resizeMode="contain"
    />
  );
}

export default function TabsLayout() {
  const { t } = useI18n();
  const { userId } = useAuth();

  // Globito de Aportes: resultados nuevos (aprobado, rechazado, reemplazado,
  // reporte resuelto) desde la ultima visita a la pestaña. Mientras se esta en
  // ella no se muestra -- se acaban de ver --; al salir se recalcula, y para
  // entonces la pantalla ya marco la visita, asi que vuelve a 0.
  const { newCount, refetch } = useContributionsSummary(CONTRIBUTIONS_ENABLED ? userId : null);
  const [activeTab, setActiveTab] = useState<string>('index');
  // Copia sincrona de activeTab para el listener: el estado solo cambia en el
  // render siguiente, y un evento que llegara antes leeria el valor viejo.
  const activeTabRef = useRef('index');
  const lastRefresh = useRef(0);

  const refreshBadge = (force = false) => {
    const now = Date.now();
    if (!force && now - lastRefresh.current < BADGE_REFRESH_MS) return;
    lastRefresh.current = now;
    refetch();
  };

  // Al volver a la app: puede haberse revisado algo mientras estaba cerrada.
  useEffect(() => {
    const sub = AppState.addEventListener('change', st => { if (st === 'active') refreshBadge(true); });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refetch]);

  const badge = CONTRIBUTIONS_ENABLED && activeTab !== 'contributions' && newCount > 0
    ? (newCount > 9 ? '9+' : newCount)
    : undefined;

  return (
    <Tabs
      screenListeners={{
        state: (e: any) => {
          const st = e.data?.state;
          const name = st?.routes?.[st.index]?.name as string | undefined;
          const prev = activeTabRef.current;
          if (!name || name === prev) return;
          activeTabRef.current = name;
          // Salir de Aportes siempre recalcula: es cuando el contador baja.
          refreshBadge(prev === 'contributions');
          setActiveTab(name);
        },
      }}
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: COLORS.surface1,
          borderTopColor: COLORS.border,
          borderTopWidth: 1,
        },
        tabBarActiveTintColor: COLORS.purple2,
        tabBarInactiveTintColor: COLORS.textMuted,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t('tabHome'),
          tabBarIcon: ({ focused }) => (
            <TabIcon source={require('../../assets/images/menu/home.png')} focused={focused} />
          ),
        }}
      />
      <Tabs.Screen
        name="collection"
        options={{
          title: t('tabCollection'),
          tabBarIcon: ({ focused }) => (
            <TabIcon source={require('../../assets/images/menu/collection.png')} focused={focused} />
          ),
        }}
      />
      <Tabs.Screen
        name="wishlist"
        options={{
          title: t('tabWishlist'),
          tabBarIcon: ({ focused }) => (
            <TabIcon source={require('../../assets/images/menu/wishlist.png')} focused={focused} />
          ),
        }}
      />
      <Tabs.Screen
        name="contributions"
        options={{
          // "Mis aportes": lo enviado y en que quedo. Aportar se hace desde la
          // ficha de cada card; aca se sigue el resultado.
          href: CONTRIBUTIONS_ENABLED ? undefined : null,
          title: t('tabContributions'),
          tabBarBadge: badge,
          tabBarBadgeStyle: {
            backgroundColor: COLORS.pink, color: '#fff',
            fontSize: 10, fontWeight: '800',
          },
          tabBarIcon: ({ focused }) => (
            <TabIcon source={require('../../assets/images/menu/contribute.png')} focused={focused} />
          ),
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: t('tabProfile'),
          tabBarIcon: ({ focused }) => (
            <TabIcon source={require('../../assets/images/menu/profile.png')} focused={focused} />
          ),
        }}
      />
    </Tabs>
  );
}
