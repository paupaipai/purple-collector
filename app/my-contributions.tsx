import { Redirect } from 'expo-router';

/**
 * Ruta vieja de "Mis aportes". Ahora vive en la pestaña Aportes, pero esta
 * ruta se mantiene porque los push ya enviados (y moderate-card-image) llevan
 * a "/my-contributions".
 */
export default function MyContributionsRoute() {
  return <Redirect href="/contributions" />;
}
