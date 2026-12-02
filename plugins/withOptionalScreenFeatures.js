// "orientation": "portrait" hace que Android declare android.hardware.screen.portrait
// como obligatoria, y Play Console bloquea el envio porque excluye tablets/escritorio/XR.
// La marcamos opcional: la app sigue fija en vertical, pero se puede instalar en todos.
//
// Lo mismo con la camara: expo-image-picker pide android.permission.CAMERA y, sin un
// uses-feature explicito, Google Play asume que la camara (y el autofoco) son
// obligatorios y deja fuera los dispositivos sin camara (443 en el build 17). La app
// ya funciona sin camara: captureContributionImage devuelve 'no_camera' y se puede
// aportar desde la galeria.
const { withAndroidManifest } = require('expo/config-plugins');

const FEATURES = [
  'android.hardware.screen.portrait',
  'android.hardware.screen.landscape',
  'android.hardware.camera',
  'android.hardware.camera.autofocus',
];

module.exports = function withOptionalScreenFeatures(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    manifest['uses-feature'] = (manifest['uses-feature'] || []).filter(
      (f) => !FEATURES.includes(f.$['android:name'])
    );
    for (const name of FEATURES) {
      manifest['uses-feature'].push({ $: { 'android:name': name, 'android:required': 'false' } });
    }
    return cfg;
  });
};
