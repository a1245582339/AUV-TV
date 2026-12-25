<script setup lang="ts">
import { computed } from 'vue';
import {
  WECHAT_REWARD_QR,
  getKoFiUrl,
  hasSponsorChannels,
} from '../support';
import { trackDocsEvent } from './posthogDocs';

const koFiUrl = computed(() => getKoFiUrl());
const wechatQr = computed(() => WECHAT_REWARD_QR.trim());
const visible = computed(() => hasSponsorChannels());

function handleKoFiClick(): void {
  trackDocsEvent('docs_sponsor_kofi_clicked');
}
</script>

<template>
  <section v-if="visible" id="sponsor" class="auv-support-card" aria-label="赞赏支持">
    <div class="auv-support-main">
      <p class="auv-support-eyebrow">赞赏支持 · 永久免费无广告</p>
      <h3 class="auv-support-title">请作者喝杯咖啡</h3>
      <p class="auv-support-desc">
        如果 <strong>地道影视 · AUV</strong> 帮到了你，欢迎请作者喝杯咖啡，支持网页版、桌面端与安卓手机/电视端持续维护更新。
      </p>

      <div v-if="koFiUrl" class="auv-support-channels">
        <div class="auv-channel-row">
          <div class="auv-channel-info">
            <span class="auv-channel-name">Ko-fi 在线赞赏</span>
            <span class="auv-channel-meta">支持 PayPal / 国际信用卡</span>
          </div>
          <a
            class="auv-support-btn"
            :href="koFiUrl"
            target="_blank"
            rel="noopener noreferrer"
            @click="handleKoFiClick"
          >
            前往 Ko-fi
          </a>
        </div>
      </div>
    </div>

    <div v-if="wechatQr" class="auv-support-qr-box">
      <div class="auv-support-qr-frame">
        <img
          :src="wechatQr"
          alt="微信赞赏码"
          class="auv-support-qr-img"
          width="196"
          height="196"
          loading="lazy"
        />
      </div>
      <span class="auv-support-qr-caption">微信扫一扫赞赏</span>
    </div>
  </section>
</template>
