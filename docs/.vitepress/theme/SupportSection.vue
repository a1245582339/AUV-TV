<script setup lang="ts">
import { computed } from 'vue';
import { BUY_ME_A_COFFEE_URL } from '../support';

const supportUrl = computed(() => BUY_ME_A_COFFEE_URL.trim());
</script>

<template>
  <section v-if="supportUrl" class="auv-support-card" aria-label="支持与赞助">
    <div class="auv-support-copy">
      <p class="auv-support-eyebrow">喜欢 地道影视 · AUV？</p>
      <h3 class="auv-support-title">请作者喝杯咖啡</h3>
      <p class="auv-support-desc">
        如果这个免费小工具帮到了你，欢迎请作者喝杯咖啡，支持后续持续维护与优化。
      </p>
    </div>
    <a
      class="auv-support-btn"
      :href="supportUrl"
      target="_blank"
      rel="noopener noreferrer"
    >
      ☕ 请喝杯咖啡
    </a>
  </section>
</template>
