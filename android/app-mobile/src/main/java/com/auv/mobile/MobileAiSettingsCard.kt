package com.auv.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.auv.core.AiProviderPresetOption

@Composable
internal fun MobileAiSettingsSection(vm: MobileViewModel) {
    val status by vm.aiVaultStatus.collectAsState()
    val syncStatus by vm.syncStatus.collectAsState()
    val busy by vm.aiBusy.collectAsState()
    val testing by vm.aiTesting.collectAsState()
    val testResult by vm.aiTestResult.collectAsState()

    val savedCfg = status.config
    var selectedPreset by remember(savedCfg?.providerId, savedCfg?.updatedAt) {
        mutableStateOf(AiProviderPresetOption.fromId(savedCfg?.providerId))
    }
    var baseUrl by remember(savedCfg?.baseUrl, savedCfg?.updatedAt) {
        mutableStateOf(savedCfg?.baseUrl ?: AiProviderPresetOption.DEEPSEEK.defaultBaseUrl)
    }
    var modelName by remember(savedCfg?.model, savedCfg?.updatedAt) {
        mutableStateOf(savedCfg?.model ?: AiProviderPresetOption.DEEPSEEK.defaultModel)
    }
    // Never echo saved plaintext API key back into UI text state
    var apiKey by remember(savedCfg?.updatedAt, status.configured) {
        mutableStateOf("")
    }
    var showKey by remember(savedCfg?.updatedAt, status.configured) { mutableStateOf(false) }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = "AI 模型服务",
                color = CinemaTheme.TextSecondary,
                fontSize = 12.5.sp,
                fontWeight = FontWeight.SemiBold,
            )
            if (syncStatus.isLinked) {
                Row(
                    modifier = Modifier
                        .frostedGlass(RoundedCornerShape(999.dp))
                        .clickable(enabled = !busy) { vm.syncAiVaultNow() }
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Refresh,
                        contentDescription = null,
                        tint = CinemaTheme.AccentCyan,
                        modifier = Modifier.size(13.dp),
                    )
                    Text(
                        text = if (busy) "同步中…" else "同步配置",
                        color = CinemaTheme.AccentCyan,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .frostedGlass(RoundedCornerShape(18.dp))
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(if (status.configured) CinemaTheme.AccentCyanSoft else CinemaTheme.GlassElevated)
                            .border(
                                0.8.dp,
                                if (status.configured) CinemaTheme.AccentCyanBorder else CinemaTheme.GlassBorder,
                                RoundedCornerShape(10.dp),
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.AutoAwesome,
                            contentDescription = null,
                            tint = if (status.configured) CinemaTheme.AccentCyan else CinemaTheme.TextMuted,
                            modifier = Modifier.size(17.dp),
                        )
                    }
                    Spacer(Modifier.width(10.dp))
                    Column {
                        Text(
                            text = if (status.configured) {
                                savedCfg?.providerLabel?.ifBlank { selectedPreset.shortLabel } ?: selectedPreset.shortLabel
                            } else {
                                "模型供应商与密钥"
                            },
                            color = CinemaTheme.TextPrimary,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 14.5.sp,
                        )
                        Text(
                            text = if (status.configured) {
                                buildString {
                                    append(status.maskedApiKey)
                                    if (syncStatus.isLinked) {
                                        append(" · 已信任 ${status.trustedDeviceCount} 台设备")
                                    }
                                }
                            } else {
                                "未配置"
                            },
                            color = if (status.configured) CinemaTheme.Success else CinemaTheme.TextMuted,
                            fontSize = 11.5.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AiProviderPresetOption.entries.forEach { preset ->
                    val active = selectedPreset == preset
                    Box(
                        modifier = Modifier
                            .then(
                                if (active) Modifier.cyanSelectedGlass(RoundedCornerShape(999.dp))
                                else Modifier.frostedGlass(RoundedCornerShape(999.dp)),
                            )
                            .clickable {
                                selectedPreset = preset
                                if (preset != AiProviderPresetOption.CUSTOM) {
                                    baseUrl = preset.defaultBaseUrl
                                    modelName = preset.defaultModel
                                }
                                vm.clearAiTestResult()
                            }
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Text(
                            text = preset.shortLabel,
                            color = if (active) CinemaTheme.AccentCyan else CinemaTheme.TextSecondary,
                            fontSize = 12.sp,
                            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Medium,
                        )
                    }
                }
            }

            MobileAiInputField(
                label = "接口地址",
                value = baseUrl,
                placeholder = "https://api.deepseek.com/v1",
                monospace = true,
                onValueChange = {
                    baseUrl = it
                    vm.clearAiTestResult()
                },
            )

            MobileAiInputField(
                label = "模型名称",
                value = modelName,
                placeholder = selectedPreset.defaultModel.ifBlank { "deepseek-chat" },
                monospace = true,
                onValueChange = {
                    modelName = it
                    vm.clearAiTestResult()
                },
            )

            Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text("API Key", color = CinemaTheme.TextMuted, fontSize = 11.5.sp)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .background(CinemaTheme.BgDeep)
                        .border(0.8.dp, CinemaTheme.GlassBorder, RoundedCornerShape(12.dp))
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(modifier = Modifier.weight(1f)) {
                        if (apiKey.isEmpty()) {
                            Text(
                                text = if (status.configured && status.maskedApiKey.isNotBlank()) {
                                    "已加密保存 (${status.maskedApiKey})，留空保持不变"
                                } else {
                                    selectedPreset.placeholderKey
                                },
                                color = CinemaTheme.TextSubtle,
                                fontSize = 13.sp,
                                fontFamily = FontFamily.Monospace,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        BasicTextField(
                            value = apiKey,
                            onValueChange = {
                                apiKey = it
                                vm.clearAiTestResult()
                            },
                            singleLine = true,
                            visualTransformation = if (showKey) {
                                VisualTransformation.None
                            } else {
                                PasswordVisualTransformation()
                            },
                            cursorBrush = SolidColor(CinemaTheme.AccentCyan),
                            textStyle = TextStyle(
                                color = CinemaTheme.TextPrimary,
                                fontSize = 13.sp,
                                fontFamily = FontFamily.Monospace,
                            ),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                    Spacer(Modifier.width(8.dp))
                    Icon(
                        imageVector = if (showKey) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                        contentDescription = if (showKey) "隐藏" else "显示",
                        tint = CinemaTheme.TextMuted,
                        modifier = Modifier
                            .size(18.dp)
                            .clickable { showKey = !showKey },
                    )
                }
            }

            testResult?.takeIf { it.ok }?.let { okRes ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(CinemaTheme.Success.copy(alpha = 0.14f))
                        .border(0.7.dp, CinemaTheme.Success.copy(alpha = 0.35f), RoundedCornerShape(10.dp))
                        .padding(horizontal = 11.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.CheckCircle,
                        contentDescription = null,
                        tint = CinemaTheme.Success,
                        modifier = Modifier.size(15.dp),
                    )
                    Text(
                        text = "连接正常 · ${okRes.model} · ${okRes.latencyMs}ms",
                        color = CinemaTheme.Success,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }

            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline)

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                if (status.publicKeyShortId.isNotBlank()) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        modifier = Modifier.weight(1f, fill = false),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Key,
                            contentDescription = null,
                            tint = CinemaTheme.TextMuted,
                            modifier = Modifier.size(12.dp),
                        )
                        Text(
                            text = status.publicKeyShortId,
                            color = CinemaTheme.TextMuted,
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace,
                            maxLines = 1,
                        )
                    }
                } else {
                    Spacer(Modifier.width(1.dp))
                }

                val canSubmit = apiKey.isNotBlank() || status.configured
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Box(
                        modifier = Modifier
                            .frostedGlass(RoundedCornerShape(999.dp))
                            .clickable(enabled = !testing && !busy && canSubmit) {
                                vm.testAiProviderConnection(selectedPreset, baseUrl, modelName, apiKey)
                            }
                            .padding(horizontal = 12.dp, vertical = 7.dp),
                    ) {
                        Text(
                            text = if (testing) "测试中…" else "测试连接",
                            color = if (canSubmit) CinemaTheme.TextPrimary else CinemaTheme.TextSubtle,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }

                    if (status.configured) {
                        Box(
                            modifier = Modifier
                                .frostedGlass(RoundedCornerShape(999.dp))
                                .clickable(enabled = !busy && !testing) { vm.clearAiProviderConfig() }
                                .padding(horizontal = 12.dp, vertical = 7.dp),
                        ) {
                            Text(
                                text = "清除",
                                color = CinemaTheme.Danger,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                    }

                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(
                                if (canSubmit && !busy) CinemaTheme.PrimaryCtaBrush
                                else CinemaTheme.GlassElevatedBrush,
                            )
                            .clickable(enabled = !busy && canSubmit) {
                                vm.saveAiProviderConfig(selectedPreset, baseUrl, modelName, apiKey)
                                apiKey = ""
                                showKey = false
                            }
                            .padding(horizontal = 15.dp, vertical = 7.dp),
                    ) {
                        Text(
                            text = if (busy) "保存中…" else "保存",
                            color = if (canSubmit && !busy) CinemaTheme.PureWhite else CinemaTheme.TextSubtle,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun MobileAiInputField(
    label: String,
    value: String,
    placeholder: String,
    monospace: Boolean = false,
    onValueChange: (String) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Text(label, color = CinemaTheme.TextMuted, fontSize = 11.5.sp)
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(CinemaTheme.BgDeep)
                .border(0.8.dp, CinemaTheme.GlassBorder, RoundedCornerShape(12.dp))
                .padding(horizontal = 12.dp, vertical = 10.dp),
        ) {
            if (value.isEmpty()) {
                Text(
                    text = placeholder,
                    color = CinemaTheme.TextSubtle,
                    fontSize = 13.sp,
                    fontFamily = if (monospace) FontFamily.Monospace else FontFamily.Default,
                )
            }
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                singleLine = true,
                cursorBrush = SolidColor(CinemaTheme.AccentCyan),
                textStyle = TextStyle(
                    color = CinemaTheme.TextPrimary,
                    fontSize = 13.sp,
                    fontFamily = if (monospace) FontFamily.Monospace else FontFamily.Default,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}
