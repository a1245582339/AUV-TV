import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import SupportSection from './SupportSection.vue';
import { captureDocsPageview, initDocsPostHog } from './posthogDocs';
import './custom.css';

const theme: Theme = {
  extends: DefaultTheme,
  enhanceApp({ app, router }) {
    app.component('SupportSection', SupportSection);

    if (typeof window !== 'undefined') {
      initDocsPostHog();

      const previousOnAfterRouteChanged = router.onAfterRouteChanged;
      router.onAfterRouteChanged = async (to) => {
        await previousOnAfterRouteChanged?.(to);
        captureDocsPageview();
      };
    }
  },
};

export default theme;
