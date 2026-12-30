import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import DownloadHub from './DownloadHub.vue';
import SupportSection from './SupportSection.vue';
import { captureDocsPageview, initDocsPostHog } from './posthogDocs';
import './custom.css';

const theme: Theme = {
  extends: DefaultTheme,
  enhanceApp({ app, router }) {
    app.component('DownloadHub', DownloadHub);
    app.component('SupportSection', SupportSection);

    if (typeof window !== 'undefined') {
      const syncEmbedMode = () => {
        if (window.location.search.includes('embed=1')) {
          document.documentElement.classList.add('auv-embed', 'dark');
        }
      };
      syncEmbedMode();
      initDocsPostHog();

      const previousOnAfterRouteChanged = router.onAfterRouteChanged;
      router.onAfterRouteChanged = async (to) => {
        syncEmbedMode();
        await previousOnAfterRouteChanged?.(to);
        captureDocsPageview();
      };
    }
  },
};

export default theme;
