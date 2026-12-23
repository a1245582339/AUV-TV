import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import SupportSection from './SupportSection.vue';
import './custom.css';

const theme: Theme = {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('SupportSection', SupportSection);
  },
};

export default theme;
