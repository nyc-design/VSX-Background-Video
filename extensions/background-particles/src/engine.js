// tsParticles with the parts the effects and mouse reactions use. page.js imports this only when
// particles are shown, so a window with them off never loads it.
// tsParticles 4 draws on the page's main thread when the pointer reacts: its OffscreenCanvas mode has no
// interactivity yet. Its 5.0 release plans worker support with interactivity (tsparticles issue #6029).
import { tsParticles } from '@tsparticles/engine';
import { loadBasic } from '@tsparticles/basic';
import { loadInteractivityPlugin } from '@tsparticles/plugin-interactivity';
import { loadParticlesLinksInteraction } from '@tsparticles/interaction-particles-links';
import { loadExternalRepulseInteraction } from '@tsparticles/interaction-external-repulse';
import { loadExternalAttractInteraction } from '@tsparticles/interaction-external-attract';
import { loadExternalGrabInteraction } from '@tsparticles/interaction-external-grab';
import { loadExternalBubbleInteraction } from '@tsparticles/interaction-external-bubble';

let loaded = null;
// The engine with every plugin loaded. Plugins must be loaded before the first tsParticles.load.
export function particlesEngine() {
  loaded ??= (async () => {
    await loadBasic(tsParticles);
    await loadInteractivityPlugin(tsParticles);
    await Promise.all([
      loadParticlesLinksInteraction(tsParticles),
      loadExternalRepulseInteraction(tsParticles),
      loadExternalAttractInteraction(tsParticles),
      loadExternalGrabInteraction(tsParticles),
      loadExternalBubbleInteraction(tsParticles),
    ]);
    return tsParticles;
  })();
  return loaded;
}
