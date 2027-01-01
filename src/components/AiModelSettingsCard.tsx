import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Eye, EyeOff, KeyRound, RefreshCw, Sparkles, Trash2, X, Zap } from 'lucide-react';
import {
  AI_CONFIG_CHANGED_EVENT,
  AI_PROVIDER_PRESETS,
  type AiConnectionTestResult,
  type AiKeyVaultStatus,
  clearAndSyncAiProviderConfig,
  getAiKeyVaultStatus,
  saveAndSyncAiProviderConfig,
  syncAiKeyVaultNow,
  testAiProviderConnection,
} from '../sync/e2eeSync';

export interface AiModelSettingsCardProps {
  onToast?: (msg: string) => void;
}

export const AiModelSettingsCard: React.FC<AiModelSettingsCardProps> = ({ onToast }) => {
  const [status, setStatus] = useState<AiKeyVaultStatus | null>(null);
  const [providerId, setProviderId] = useState<string>('deepseek');
  const [baseUrl, setBaseUrl] = useState<string>(AI_PROVIDER_PRESETS[0].baseUrl);
  const [model, setModel] = useState<string>(AI_PROVIDER_PRESETS[0].defaultModel);
  const [apiKey, setApiKey] = useState<string>('');
  const [showKey, setShowKey] = useState<boolean>(false);
  const dirtyRef = useRef<boolean>(false);

  const [saving, setSaving] = useState<boolean>(false);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [testing, setTesting] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<AiConnectionTestResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [pickerOpen, setPickerOpen] = useState<boolean>(false);

  useEffect(() => {
    if (!pickerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPickerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pickerOpen]);

  const hydrateFromStatus = useCallback((next: AiKeyVaultStatus, forceFormReset = false) => {
    setStatus(next);
    if (next.config && (forceFormReset || !dirtyRef.current)) {
      setProviderId(next.config.providerId || 'deepseek');
      setBaseUrl(next.config.baseUrl || '');
      setModel(next.config.model || '');
      // Never echo saved plaintext API Key back into DOM input state
      setApiKey('');
      setShowKey(false);
      if (forceFormReset) dirtyRef.current = false;
    } else if (!next.config && forceFormReset) {
      const def = AI_PROVIDER_PRESETS[0];
      setProviderId(def.id);
      setBaseUrl(def.baseUrl);
      setModel(def.defaultModel);
      setApiKey('');
      setShowKey(false);
      dirtyRef.current = false;
    }
  }, []);

  const reloadStatus = useCallback(
    async (forceFormReset = false) => {
      try {
        const s = await getAiKeyVaultStatus();
        hydrateFromStatus(s, forceFormReset);
      } catch {
        // Ignore transient read errors
      }
    },
    [hydrateFromStatus]
  );

  useEffect(() => {
    void reloadStatus(false);
  }, [reloadStatus]);

  useEffect(() => {
    const onChanged = () => {
      void reloadStatus(true);
    };
    const onSyncStatus = () => {
      void reloadStatus(false);
    };
    window.addEventListener(AI_CONFIG_CHANGED_EVENT, onChanged);
    window.addEventListener('tvbox-sync-status-changed', onSyncStatus);
    window.addEventListener('tvbox-sync-state-applied', onChanged);
    return () => {
      window.removeEventListener(AI_CONFIG_CHANGED_EVENT, onChanged);
      window.removeEventListener('tvbox-sync-status-changed', onSyncStatus);
      window.removeEventListener('tvbox-sync-state-applied', onChanged);
    };
  }, [reloadStatus]);

  const activePreset = useMemo(
    () => AI_PROVIDER_PRESETS.find((p) => p.id === providerId) ?? AI_PROVIDER_PRESETS[0],
    [providerId]
  );

  const handleSelectPreset = (nextId: string) => {
    const preset = AI_PROVIDER_PRESETS.find((p) => p.id === nextId);
    setProviderId(nextId);
    if (preset) {
      setBaseUrl(preset.baseUrl);
      setModel(preset.defaultModel);
    }
    setPickerOpen(false);
    dirtyRef.current = true;
    setErrorMsg('');
    setTestResult(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setTestResult(null);
    setSaving(true);
    try {
      const res = await saveAndSyncAiProviderConfig({
        providerId,
        providerLabel: activePreset.label,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKey.trim(),
      });
      dirtyRef.current = false;
      await reloadStatus(true);
      onToast?.(
        res.syncedToNetdisk && res.trustedDeviceCount > 1
          ? `已保存并同步至 ${res.trustedDeviceCount} 台设备`
          : '已保存 AI 模型配置'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    setErrorMsg('');
    setTestResult(null);
    setSaving(true);
    try {
      const res = await clearAndSyncAiProviderConfig();
      dirtyRef.current = false;
      await reloadStatus(true);
      onToast?.(res.syncedToNetdisk ? '已清除配置并同步' : '已清除 AI 模型配置');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '清除失败');
    } finally {
      setSaving(false);
    }
  };

  const handleManualSync = async () => {
    setErrorMsg('');
    setSyncing(true);
    try {
      const next = await syncAiKeyVaultNow();
      hydrateFromStatus(next, true);
      onToast?.(next.configured ? '已同步最新 AI 模型配置' : '已完成设备密钥同步');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '同步失败');
    } finally {
      setSyncing(false);
    }
  };

  const handleTestConnection = async () => {
    setErrorMsg('');
    setTestResult(null);
    setTesting(true);
    try {
      const res = await testAiProviderConnection({
        providerId,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKey.trim(),
      });
      setTestResult(res);
      if (!res.ok && res.error) {
        setErrorMsg(res.error);
      }
    } finally {
      setTesting(false);
    }
  };

  const configuredLabel = status?.configured
    ? status.config?.providerLabel || activePreset.label
    : '';

  return (
    <div
      className="tv-settings-card tv-settings-section-gap ph-no-capture"
      data-ph-no-capture="true"
      data-testid="settings-ai-model-card"
    >
      <div className="tv-section-topbar">
        <div className="tv-ai-card-title-row">
          <h2>AI 模型服务</h2>
          <span
            className={`tv-ai-status-pill ${status?.configured ? 'is-configured' : ''}`}
            data-testid="ai-vault-status-pill"
          >
            {status?.configured ? `已配置 · ${configuredLabel}` : '未配置'}
          </span>
        </div>

        {status?.syncLinked && (
          <button
            type="button"
            className="tv-pill-btn is-subtle tv-icon-label-btn"
            data-testid="ai-sync-vault-btn"
            disabled={syncing}
            onClick={() => void handleManualSync()}
          >
            <RefreshCw size={13} className={syncing ? 'tv-spin-icon' : ''} aria-hidden="true" />
            <span>{syncing ? '同步中…' : '同步配置'}</span>
          </button>
        )}
      </div>

      <form className="tv-ai-form-grid" onSubmit={handleSave}>
        <div className="tv-field">
          <span>模型供应商</span>
          <button
            type="button"
            className="tv-ai-provider-select-btn"
            data-testid="ai-provider-select-btn"
            aria-haspopup="listbox"
            aria-expanded={pickerOpen}
            onClick={() => setPickerOpen(true)}
          >
            <span className="tv-ai-provider-select-main">
              <span className="tv-ai-provider-select-label">{activePreset.label}</span>
              {activePreset.defaultModel && (
                <span className="tv-ai-provider-select-tag">{activePreset.defaultModel}</span>
              )}
            </span>
            <ChevronDown size={16} className="tv-ai-provider-select-chevron" aria-hidden="true" />
          </button>
        </div>

        <label className="tv-field">
          <span>模型名称</span>
          <input
            type="text"
            className="tv-text-input"
            data-testid="ai-model-name-input"
            placeholder={activePreset.defaultModel || '输入模型 ID'}
            value={model}
            onChange={(e) => {
              setModel(e.target.value);
              dirtyRef.current = true;
              setTestResult(null);
            }}
          />
        </label>

        <label className="tv-field tv-ai-full-span">
          <span>接口地址</span>
          <input
            type="url"
            className="tv-text-input"
            data-testid="ai-base-url-input"
            placeholder={activePreset.baseUrl || 'https://api.deepseek.com/v1'}
            value={baseUrl}
            onChange={(e) => {
              setBaseUrl(e.target.value);
              dirtyRef.current = true;
              setTestResult(null);
            }}
          />
        </label>

        <label className="tv-field tv-ai-key-field">
          <span>API Key</span>
          <div className="tv-ai-key-input-wrap">
            <input
              type={showKey ? 'text' : 'password'}
              className="tv-text-input tv-ai-key-input"
              data-testid="ai-api-key-input"
              autoComplete="off"
              spellCheck={false}
              placeholder={
                status?.configured && status.maskedApiKey
                  ? `已加密保存 (${status.maskedApiKey})，留空保持不变`
                  : activePreset.placeholderKey
              }
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                dirtyRef.current = true;
                setTestResult(null);
              }}
            />
            <button
              type="button"
              className="tv-ai-key-eye-btn"
              data-testid="ai-toggle-key-visibility-btn"
              aria-label={showKey ? '隐藏密钥' : '显示密钥'}
              onClick={() => setShowKey((v) => !v)}
            >
              {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </label>

        {errorMsg && (
          <div className="tv-inline-alert tv-ai-full-span" data-testid="ai-config-error">
            {errorMsg}
          </div>
        )}

        {testResult?.ok && (
          <div className="tv-ai-test-ok tv-ai-full-span" data-testid="ai-connection-test-ok">
            <Check size={14} aria-hidden="true" />
            <span>
              连接正常 · {testResult.model} · {testResult.latencyMs}ms
            </span>
          </div>
        )}

        <div className="tv-ai-footer-bar tv-ai-full-span">
          <div className="tv-ai-meta-tags">
            {status?.publicKeyShortId && (
              <span className="tv-ai-meta-chip" data-testid="ai-device-pubkey-id">
                <KeyRound size={12} aria-hidden="true" />
                <span>本机指纹 {status.publicKeyShortId}</span>
              </span>
            )}
            {status?.syncLinked && (
              <span className="tv-ai-meta-chip is-cyan" data-testid="ai-trusted-device-count">
                <Sparkles size={12} aria-hidden="true" />
                <span>已信任 {status.trustedDeviceCount} 台设备</span>
              </span>
            )}
          </div>

          <div className="tv-row-btns">
            <button
              type="button"
              className="tv-pill-btn is-subtle tv-icon-label-btn"
              data-testid="ai-test-connection-btn"
              disabled={testing || saving || (!apiKey.trim() && !status?.configured)}
              onClick={() => void handleTestConnection()}
            >
              <Zap size={13} aria-hidden="true" />
              <span>{testing ? '测试中…' : '测试连接'}</span>
            </button>

            {status?.configured && (
              <button
                type="button"
                className="tv-pill-btn is-subtle tv-icon-label-btn"
                data-testid="ai-clear-config-btn"
                disabled={saving || testing}
                onClick={() => void handleClear()}
              >
                <Trash2 size={13} aria-hidden="true" />
                <span>清除</span>
              </button>
            )}

            <button
              type="submit"
              className="tv-pill-btn is-primary"
              data-testid="ai-save-config-btn"
              disabled={saving || (!apiKey.trim() && !status?.configured)}
            >
              {saving ? '保存中…' : '保存'}
            </button>
          </div>
        </div>
      </form>

      {pickerOpen && (
        <div
          className="tv-modal-backdrop tv-ai-provider-popup-backdrop"
          data-testid="ai-provider-picker-modal"
          onClick={() => setPickerOpen(false)}
        >
          <div
            className="tv-modal-card tv-ai-provider-popup-card"
            role="dialog"
            aria-modal="true"
            aria-label="选择模型供应商"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tv-modal-header">
              <h2 className="tv-modal-title">选择模型供应商</h2>
              <button
                type="button"
                className="tv-icon-close-btn"
                aria-label="关闭"
                onClick={() => setPickerOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="tv-ai-provider-popup-list" role="listbox" data-testid="ai-provider-presets">
              {AI_PROVIDER_PRESETS.map((preset) => {
                const isSelected = providerId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-testid={`ai-preset-${preset.id}`}
                    className={`tv-ai-provider-option ${isSelected ? 'is-active' : ''}`}
                    onClick={() => handleSelectPreset(preset.id)}
                  >
                    <div className="tv-ai-provider-option-body">
                      <span className="tv-ai-provider-option-name">{preset.label}</span>
                      <span className="tv-ai-provider-option-meta">
                        {preset.defaultModel
                          ? `默认旗舰模型 · ${preset.defaultModel}`
                          : '手动填写任意 OpenAI 兼容接口地址与模型名称'}
                      </span>
                    </div>
                    {isSelected && (
                      <Check size={16} className="tv-ai-provider-option-check" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
