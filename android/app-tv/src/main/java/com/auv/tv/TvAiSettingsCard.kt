package com.auv.tv

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.auv.core.AiProviderConfig
import com.auv.core.AiProviderPresetOption
import kotlinx.coroutines.delay

@Composable
internal fun TvAiSettingsSection(
    vm: TvViewModel,
    topBarFocus: FocusRequester? = null,
    canJumpUpToTopBar: () -> Boolean = { false },
) {
    val status by vm.aiVaultStatus.collectAsState()
    val syncStatus by vm.syncStatus.collectAsState()
    val busy by vm.aiBusy.collectAsState()
    val testing by vm.aiTesting.collectAsState()
    val testResult by vm.aiTestResult.collectAsState()

    var editDialogOpen by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .tvFrostedGlass(RoundedCornerShape(20.dp))
            .padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = "AI 模型服务",
                color = TvCinema.TextPrimary,
                fontSize = 16.sp,
                fontWeight = FontWeight.Bold,
            )
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(
                        if (status.configured) TvCinema.Success.copy(alpha = 0.16f)
                        else TvCinema.GlassSubtle,
                    )
                    .border(
                        0.8.dp,
                        if (status.configured) TvCinema.Success.copy(alpha = 0.42f) else TvCinema.GlassBorder,
                        RoundedCornerShape(999.dp),
                    )
                    .padding(horizontal = 10.dp, vertical = 4.dp),
            ) {
                Text(
                    text = if (status.configured) {
                        "已配置 · ${status.config?.providerLabel ?: "AI"}"
                    } else {
                        "未配置"
                    },
                    color = if (status.configured) TvCinema.Success else TvCinema.TextMuted,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }

        if (status.configured && status.config != null) {
            val cfg = status.config!!
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(TvCinema.GlassSubtle)
                    .border(0.7.dp, TvCinema.GlassBorder, RoundedCornerShape(14.dp))
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = "${cfg.model} · ${status.maskedApiKey}",
                    color = TvCinema.TextPrimary,
                    fontSize = 13.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = cfg.baseUrl,
                    color = TvCinema.TextMuted,
                    fontSize = 11.5.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        testResult?.takeIf { it.ok }?.let { okRes ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(TvCinema.Success.copy(alpha = 0.15f))
                    .border(0.8.dp, TvCinema.Success.copy(alpha = 0.35f), RoundedCornerShape(12.dp))
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.CheckCircle,
                    contentDescription = null,
                    tint = TvCinema.Success,
                    modifier = Modifier.size(15.dp),
                )
                Text(
                    text = "连接正常 · ${okRes.model} · ${okRes.latencyMs}ms",
                    color = TvCinema.Success,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
        }

        val upToTopBarModifier = if (topBarFocus != null) {
            Modifier.onPreviewKeyEvent { evt ->
                if (evt.type == KeyEventType.KeyDown && evt.key == Key.DirectionUp && canJumpUpToTopBar()) {
                    runCatching {
                        topBarFocus.requestFocus()
                        true
                    }.getOrDefault(false)
                } else {
                    false
                }
            }
        } else {
            Modifier
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            TvFocusCard(
                onClick = { editDialogOpen = true },
                cornerRadius = 12.dp,
                scaleOnFocus = 1.03f,
                modifier = Modifier.weight(1f).then(upToTopBarModifier),
            ) { focused ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.Center,
                ) {
                    Icon(
                        imageVector = if (status.configured) Icons.Rounded.Edit else Icons.Rounded.AutoAwesome,
                        contentDescription = null,
                        tint = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(
                        text = if (status.configured) "修改配置" else "手动配置",
                        color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            if (syncStatus.isLinked) {
                TvFocusCard(
                    onClick = { if (!busy) vm.syncAiVaultNow() },
                    cornerRadius = 12.dp,
                    scaleOnFocus = 1.03f,
                    modifier = Modifier.weight(1f).then(upToTopBarModifier),
                ) { focused ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.Center,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Refresh,
                            contentDescription = null,
                            tint = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(Modifier.width(6.dp))
                        Text(
                            text = if (busy) "同步中…" else "同步配置",
                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }

            if (status.configured) {
                TvFocusCard(
                    onClick = { if (!testing) vm.testAiProviderConnection() },
                    cornerRadius = 12.dp,
                    scaleOnFocus = 1.03f,
                    modifier = Modifier.weight(1f).then(upToTopBarModifier),
                ) { focused ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.Center,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Bolt,
                            contentDescription = null,
                            tint = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(Modifier.width(5.dp))
                        Text(
                            text = if (testing) "测试中…" else "测试连接",
                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }
    }

    if (editDialogOpen) {
        TvAiConfigEditDialog(
            initialConfig = status.config,
            maskedApiKey = status.maskedApiKey,
            busy = busy,
            onDismiss = { editDialogOpen = false },
            onSave = { preset, base, mdl, key ->
                vm.saveAiProviderConfig(preset, base, mdl, key)
                editDialogOpen = false
            },
            onClear = if (status.configured) {
                {
                    vm.clearAiProviderConfig()
                    editDialogOpen = false
                }
            } else {
                null
            },
        )
    }
}

@Composable
private fun TvAiConfigEditDialog(
    initialConfig: AiProviderConfig?,
    maskedApiKey: String,
    busy: Boolean,
    onDismiss: () -> Unit,
    onSave: (AiProviderPresetOption, String, String, String) -> Unit,
    onClear: (() -> Unit)?,
) {
    var preset by remember(initialConfig) {
        mutableStateOf(AiProviderPresetOption.fromId(initialConfig?.providerId))
    }
    var baseUrl by remember(initialConfig) {
        mutableStateOf(initialConfig?.baseUrl ?: AiProviderPresetOption.DEEPSEEK.defaultBaseUrl)
    }
    var model by remember(initialConfig) {
        mutableStateOf(initialConfig?.model ?: AiProviderPresetOption.DEEPSEEK.defaultModel)
    }
    // Never echo saved plaintext API key back into UI input state
    var apiKey by remember(initialConfig) {
        mutableStateOf("")
    }
    var providerPickerOpen by remember { mutableStateOf(false) }
    val providerBtnFocus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        delay(80)
        runCatching { providerBtnFocus.requestFocus() }
    }

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedTextColor = TvCinema.TextPrimary,
        unfocusedTextColor = TvCinema.TextPrimary,
        focusedBorderColor = TvCinema.AccentCyan,
        unfocusedBorderColor = TvCinema.GlassBorder,
        focusedLabelColor = TvCinema.AccentCyan,
        unfocusedLabelColor = TvCinema.TextMuted,
        cursorColor = TvCinema.AccentCyan,
    )

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = TvCinema.SurfaceCard,
        shape = RoundedCornerShape(22.dp),
        title = {
            Text("配置 AI 模型服务", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold)
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                TvFocusCard(
                    onClick = { providerPickerOpen = true },
                    cornerRadius = 12.dp,
                    scaleOnFocus = 1.02f,
                    modifier = Modifier.fillMaxWidth().focusRequester(providerBtnFocus),
                ) { focused ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "模型供应商",
                                color = if (focused) TvCinema.AccentCyan else TvCinema.TextMuted,
                                fontSize = 11.sp,
                            )
                            Text(
                                text = preset.label,
                                color = TvCinema.TextPrimary,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Icon(
                            imageVector = Icons.Rounded.KeyboardArrowDown,
                            contentDescription = "选择供应商",
                            tint = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }

                OutlinedTextField(
                    value = model,
                    onValueChange = { model = it },
                    label = { Text("模型名称") },
                    singleLine = true,
                    colors = fieldColors,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = baseUrl,
                    onValueChange = { baseUrl = it },
                    label = { Text("接口地址") },
                    singleLine = true,
                    colors = fieldColors,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = apiKey,
                    onValueChange = { apiKey = it },
                    label = { Text("API Key") },
                    placeholder = {
                        Text(
                            if (initialConfig != null && maskedApiKey.isNotBlank()) {
                                maskedApiKey
                            } else {
                                preset.placeholderKey
                            },
                        )
                    },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    colors = fieldColors,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (onClear != null) {
                    TvFocusCard(
                        onClick = onClear,
                        cornerRadius = 999.dp,
                    ) { focused ->
                        Row(
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.DeleteOutline,
                                contentDescription = null,
                                tint = if (focused) TvCinema.TextPrimary else TvCinema.Danger,
                                modifier = Modifier.size(15.dp),
                            )
                            Spacer(Modifier.width(4.dp))
                            Text(
                                "清除",
                                color = if (focused) TvCinema.TextPrimary else TvCinema.Danger,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }
                }

                TvFocusCard(
                    onClick = {
                        if (!busy && (apiKey.isNotBlank() || initialConfig != null)) {
                            onSave(preset, baseUrl, model, apiKey)
                        }
                    },
                    style = TvFocusStyle.PrimaryCta,
                    cornerRadius = 999.dp,
                ) {
                    Text(
                        text = if (busy) "保存中…" else "保存",
                        color = TvCinema.OnPrimaryCta,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp),
                    )
                }
            }
        },
        dismissButton = {
            TvFocusCard(
                onClick = onDismiss,
                cornerRadius = 999.dp,
            ) { focused ->
                Text(
                    "取消",
                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp),
                )
            }
        },
    )

    if (providerPickerOpen) {
        val activeOptFocus = remember { FocusRequester() }
        LaunchedEffect(Unit) {
            delay(80)
            runCatching { activeOptFocus.requestFocus() }
        }
        AlertDialog(
            onDismissRequest = { providerPickerOpen = false },
            containerColor = TvCinema.SurfaceCard,
            shape = RoundedCornerShape(22.dp),
            title = {
                Text("选择模型供应商", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold)
            },
            text = {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 360.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(AiProviderPresetOption.entries, key = { it.id }) { opt ->
                        val active = preset == opt
                        TvFocusCard(
                            onClick = {
                                preset = opt
                                baseUrl = opt.defaultBaseUrl
                                model = opt.defaultModel
                                providerPickerOpen = false
                            },
                            selected = active,
                            cornerRadius = 12.dp,
                            scaleOnFocus = 1.02f,
                            modifier = Modifier
                                .fillMaxWidth()
                                .then(if (active) Modifier.focusRequester(activeOptFocus) else Modifier),
                        ) { focused ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = opt.label,
                                        color = if (focused || active) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    if (opt.defaultModel.isNotBlank()) {
                                        Text(
                                            text = opt.defaultModel,
                                            color = TvCinema.TextMuted,
                                            fontSize = 11.5.sp,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                                if (active) {
                                    Icon(
                                        imageVector = Icons.Rounded.Check,
                                        contentDescription = null,
                                        tint = TvCinema.AccentCyan,
                                        modifier = Modifier.size(18.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TvFocusCard(
                    onClick = { providerPickerOpen = false },
                    cornerRadius = 999.dp,
                ) { focused ->
                    Text(
                        "关闭",
                        color = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp),
                    )
                }
            },
        )
    }
}
