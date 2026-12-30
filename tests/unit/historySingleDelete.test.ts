// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryView } from '../../src/components/HistoryView';
import {
  getWatchHistory,
  getWatchHistoryTombstones,
  removeWatchHistoryItem,
  saveWatchProgress,
} from '../../src/storage/localStore';
import type { WatchHistoryItem } from '../../src/types/tvbox';

describe('Watch history single-item delete & bulk clear confirmation', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const sampleItems: WatchHistoryItem[] = [
    {
      id: 'site_a::101',
      vod_id: '101',
      vod_name: '庆余年 第二季',
      vod_pic: '',
      siteKey: 'site_a',
      siteName: '极速源',
      lineIndex: 0,
      lineName: '主线',
      episodeIndex: 2,
      episodeName: '第03集',
      episodeUrl: 'https://example.com/101-3.m3u8',
      positionSec: 320,
      durationSec: 2700,
      updatedAt: 1700000100000,
    },
    {
      id: 'site_b::202',
      vod_id: '202',
      vod_name: '唐朝诡事录之西行',
      vod_pic: '',
      siteKey: 'site_b',
      siteName: '高清源',
      lineIndex: 0,
      lineName: '蓝光',
      episodeIndex: 7,
      episodeName: '第08集',
      episodeUrl: 'https://example.com/202-8.m3u8',
      positionSec: 910,
      durationSec: 2800,
      updatedAt: 1700000200000,
    },
  ];

  it('removes only the clicked item without triggering playback, and requires confirmation to clear all', () => {
    const onRemove = vi.fn();
    const onRelay = vi.fn();
    const onSelect = vi.fn();
    const onClear = vi.fn();

    act(() => {
      root.render(
        React.createElement(HistoryView, {
          historyList: sampleItems,
          onSelectVod: onSelect,
          onRelayHistoryItem: onRelay,
          onRemoveHistoryItem: onRemove,
          onClearHistory: onClear,
        })
      );
    });

    const removeBtn = container.querySelector(
      '[data-testid="remove-history-site_a::101"]'
    ) as HTMLButtonElement | null;
    expect(removeBtn).toBeTruthy();

    act(() => {
      removeBtn!.click();
    });

    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledWith('site_a::101');
    expect(onRelay).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();

    // Clicking bulk clear opens confirmation modal first
    const clearBtn = container.querySelector(
      '[data-testid="clear-history-btn"]'
    ) as HTMLButtonElement | null;
    expect(clearBtn).toBeTruthy();
    act(() => {
      clearBtn!.click();
    });
    expect(onClear).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="clear-history-confirm-modal"]')).toBeTruthy();

    const confirmBtn = container.querySelector(
      '[data-testid="clear-history-confirm-btn"]'
    ) as HTMLButtonElement | null;
    expect(confirmBtn).toBeTruthy();
    act(() => {
      confirmBtn!.click();
    });
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('removeWatchHistoryItem removes only the target entry and records a strictly newer sync tombstone', () => {
    saveWatchProgress({
      vod_id: '101',
      vod_name: '庆余年 第二季',
      vod_pic: '',
      siteKey: 'site_a',
      siteName: '极速源',
      lineIndex: 0,
      lineName: '主线',
      episodeIndex: 1,
      episodeName: '第02集',
      episodeUrl: 'https://example.com/101-2.m3u8',
      positionSec: 120,
      durationSec: 2700,
    });
    saveWatchProgress({
      vod_id: '202',
      vod_name: '唐朝诡事录之西行',
      vod_pic: '',
      siteKey: 'site_b',
      siteName: '高清源',
      lineIndex: 0,
      lineName: '蓝光',
      episodeIndex: 4,
      episodeName: '第05集',
      episodeUrl: 'https://example.com/202-5.m3u8',
      positionSec: 500,
      durationSec: 2800,
    });

    const before = getWatchHistory();
    expect(before).toHaveLength(2);
    const targetBefore = before.find((x) => x.id === 'site_a::101')!;

    const after = removeWatchHistoryItem('site_a::101');
    expect(after).toHaveLength(1);
    expect(after[0].id).toBe('site_b::202');
    expect(getWatchHistory().map((x) => x.id)).toEqual(['site_b::202']);

    const tombstones = getWatchHistoryTombstones();
    expect(tombstones).toHaveLength(1);
    expect(tombstones[0].deleted).toBe(true);
    expect(tombstones[0].vodId).toBe('101');
    expect(tombstones[0].updatedAt).toBeGreaterThan(targetBefore.updatedAt);
  });
});
