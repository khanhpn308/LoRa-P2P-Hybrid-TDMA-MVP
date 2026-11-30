package com.example.loraapp

import android.content.Context
import android.content.SharedPreferences
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.Image
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import kotlin.math.exp
import kotlin.math.sin
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DateRangePicker
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.rememberDateRangePickerState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import android.widget.Toast
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.example.loraapp.ui.theme.AppThemeState
import com.example.loraapp.ui.theme.KEY_THEME_MODE
import com.example.loraapp.ui.theme.LORAAPPTheme
import com.example.loraapp.ui.theme.PREFS_NAME
import com.example.loraapp.ui.theme.THEME_LIGHT
import com.example.loraapp.ui.theme.readThemeMode
import com.example.loraapp.ui.theme.writeThemeMode
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Bảng màu dùng chung, phản ứng theo theme đang chọn (Light / Dark / System).
// Đọc qua AppThemeState.palette nên mọi screen tự đổi màu khi theme thay đổi.
private val Primary: Color get() = AppThemeState.palette.Primary
private val PrimaryDark: Color get() = AppThemeState.palette.PrimaryDark
private val Bg: Color get() = AppThemeState.palette.Bg
private val CardLow: Color get() = AppThemeState.palette.CardLow
private val Container: Color get() = AppThemeState.palette.Container
private val OnSurface: Color get() = AppThemeState.palette.OnSurface
private val OnVariant: Color get() = AppThemeState.palette.OnVariant
private val Outline: Color get() = AppThemeState.palette.Outline
private val Error: Color get() = AppThemeState.palette.Error
private val Green: Color get() = AppThemeState.palette.Green

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        hideSystemNavigation()
        val systemDark = resources.configuration.uiMode and
            android.content.res.Configuration.UI_MODE_NIGHT_MASK ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES
        AppThemeState.setMode(readThemeMode(this), systemDark)
        setContent {
            // AppThemeState.mode là state -> đọc trực tiếp để mọi thay đổi theme
            // từ màn hình Setting đều recompose toàn app ngay lập tức.
            val themeMode = AppThemeState.mode
            val systemDarkNow = androidx.compose.foundation.isSystemInDarkTheme()
            androidx.compose.runtime.LaunchedEffect(themeMode, systemDarkNow) {
                AppThemeState.setMode(themeMode, systemDarkNow)
            }
            LORAAPPTheme(themeMode = themeMode) {
                Surface(modifier = Modifier.fillMaxSize(), color = Bg) {
                    AppRoot()
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        hideSystemNavigation()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemNavigation()
    }

    private fun hideSystemNavigation() {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.navigationBars())
    }
}

@Composable
private fun AppRoot() {
    var screen by rememberSaveable { mutableStateOf("login") }
    var loggedUser by rememberSaveable { mutableStateOf("") }
    var incidentInitialChip by rememberSaveable { mutableStateOf(0) }
    var showManageMenu by rememberSaveable { mutableStateOf(false) }
    val currentUser = remember(loggedUser) {
        DemoUsers.firstOrNull { it.email.equals(loggedUser, true) || it.username.equals(loggedUser, true) }
            ?: DemoUsers.first()
    }
    if (screen == "login") {
        LoginScreen(onSuccess = { u -> loggedUser = u; screen = "dashboard" })
    } else if (screen == "dashboard") {
        DemoDashboard(
            username = loggedUser,
            onLogout = { screen = "login" },
            onOpenIncidents = { chip ->
                incidentInitialChip = chip
                screen = "incidents"
            },
            onOpenGateway = { screen = "gateway" },
            onOpenNode = { screen = "node" },
            onTabSelect = { tab ->
                if (tab == 1) {
                    incidentInitialChip = 0
                    screen = "incidents"
                } else if (tab == 2) {
                    showManageMenu = true
                } else if (tab == 3) {
                    screen = "settings"
                }
            }
        )
    } else if (screen == "incidents") {
        BackHandler { screen = "dashboard" }
        IncidentScreen(
            username = loggedUser,
            initialChip = incidentInitialChip,
            onLogout = { screen = "login" },
            onBack = { screen = "dashboard" },
            onTabSelect = { tab ->
                if (tab == 0) screen = "dashboard"
                else if (tab == 2) showManageMenu = true
                else if (tab == 3) screen = "settings"
            }
        )
    } else if (screen == "gateway") {
        BackHandler { screen = "dashboard" }
        GatewayScreen(
            onLogout = { screen = "login" },
            onBack = { screen = "dashboard" },
            onTabSelect = { tab ->
                if (tab == 0) screen = "dashboard"
                else if (tab == 1) {
                    incidentInitialChip = 0
                    screen = "incidents"
                } else if (tab == 2) showManageMenu = true
                else if (tab == 3) screen = "settings"
            }
        )
    } else if (screen == "node") {
        BackHandler { screen = "dashboard" }
        NodeScreen(
            onLogout = { screen = "login" },
            onBack = { screen = "dashboard" },
            onTabSelect = { tab ->
                if (tab == 0) screen = "dashboard"
                else if (tab == 1) {
                    incidentInitialChip = 0
                    screen = "incidents"
                } else if (tab == 2) showManageMenu = true
                else if (tab == 3) screen = "settings"
            }
        )
    } else if (screen == "settings") {
        BackHandler { screen = "dashboard" }
        SettingScreen(
            user = currentUser,
            onLogout = { screen = "login" },
            onOpenProfile = { screen = "users" },
            onChangePassword = { screen = "resetpw" },
            onTabSelect = { tab ->
                if (tab == 0) screen = "dashboard"
                else if (tab == 1) {
                    incidentInitialChip = 0
                    screen = "incidents"
                } else if (tab == 2) showManageMenu = true
            }
        )
    } else if (screen == "resetpw") {
        BackHandler { screen = "settings" }
        PasswordResetScreen(
            user = currentUser,
            onBack = { screen = "settings" },
            onDone = { screen = "settings" }
        )
    } else {
        BackHandler { screen = "dashboard" }
        UserScreen(
            onLogout = { screen = "login" },
            onBack = { screen = "dashboard" },
            onTabSelect = { tab ->
                if (tab == 0) screen = "dashboard"
                else if (tab == 1) {
                    incidentInitialChip = 0
                    screen = "incidents"
                } else if (tab == 2) showManageMenu = true
            }
        )
    }

    if (showManageMenu) {
        ManageMenuSheet(
            onDismiss = { showManageMenu = false },
            onSelect = { key ->
                showManageMenu = false
                when (key) {
                    "gateway" -> screen = "gateway"
                    "node" -> screen = "node"
                    "users" -> screen = "users"
                }
            }
        )
    }
}

@Composable
private fun LoginScreen(onSuccess: (String) -> Unit) {
    var username by rememberSaveable { mutableStateOf("tech.operator@lora.io") }
    var password by rememberSaveable { mutableStateOf("") }
    var showPw by rememberSaveable { mutableStateOf(false) }
    var remember by rememberSaveable { mutableStateOf(true) }
    var error by rememberSaveable { mutableStateOf("") }
    var loading by rememberSaveable { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Bg)
            .verticalScroll(rememberScrollState())
    ) {
        // Top bar (giống header HTML)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(start = 16.dp, end = 16.dp, top = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(SurfaceCard),
                contentAlignment = Alignment.Center
            ) {
                Image(
                    painter = painterResource(id = R.drawable.logo),
                    contentDescription = "Logo",
                    modifier = Modifier.size(28.dp).clip(RoundedCornerShape(6.dp)),
                    contentScale = ContentScale.Crop
                )
            }
            Spacer(Modifier.width(8.dp))
            Column {
                Text("IIoT LoRa Network", fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = OnSurface)
                Text("Login", fontSize = 12.sp, color = Outline)
            }
            Spacer(Modifier.weight(1f))
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .background(CardLow)
                    .padding(horizontal = 8.dp, vertical = 4.dp)
            ) { Text("📶 Online", fontSize = 12.sp, color = PrimaryDark, fontWeight = FontWeight.Medium) }
            Spacer(Modifier.width(8.dp))
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .background(Container)
                    .padding(horizontal = 8.dp, vertical = 6.dp)
            ) { Text("VI | EN", fontSize = 12.sp, color = OnSurface, fontWeight = FontWeight.SemiBold) }
        }

        // Brand
        Column(
            modifier = Modifier.fillMaxWidth().padding(top = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Box(contentAlignment = Alignment.Center) {
                Image(
                    painter = painterResource(id = R.drawable.logo),
                    contentDescription = "Logo LoRa",
                    modifier = Modifier.size(96.dp).clip(RoundedCornerShape(20.dp)),
                    contentScale = ContentScale.Crop
                )
            }
            Spacer(Modifier.height(12.dp))
            Text("IIoT LoRa Network", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = OnSurface)
            Spacer(Modifier.height(8.dp))
            Row(
                modifier = Modifier.clip(RoundedCornerShape(50)).background(Container)
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(Modifier.size(8.dp).clip(CircleShape).background(Green))
                Spacer(Modifier.width(6.dp))
                Text("Gateway trực tuyến • Sẵn sàng kết nối", fontSize = 12.sp, color = OnVariant)
            }
        }

        // Form card
        Card(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            shape = RoundedCornerShape(12.dp),
            colors = CardDefaults.cardColors(containerColor = SurfaceCard),
            elevation = CardDefaults.cardElevation(4.dp)
        ) {
            Column(Modifier.fillMaxWidth().padding(20.dp)) {
                Text("Đăng nhập tài khoản", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = OnSurface)
                Text("Truy cập mạng LoRa công nghiệp", fontSize = 13.sp, color = Outline)
                Spacer(Modifier.height(16.dp))

                Text("Tài khoản / Mã nhân viên", fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = OnSurface)
                Spacer(Modifier.height(6.dp))
                OutlinedTextField(
                    value = username,
                    onValueChange = { username = it; error = "" },
                    modifier = Modifier.fillMaxWidth().height(56.dp),
                    placeholder = { Text("VD: ENG-8802 hoặc lora.admin") },
                    leadingIcon = { Text("👤") },
                    singleLine = true,
                    shape = RoundedCornerShape(10.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = CardLow, unfocusedContainerColor = CardLow,
                        focusedBorderColor = Primary, unfocusedBorderColor = Color.Transparent
                    )
                )
                Spacer(Modifier.height(12.dp))

                Text("Mật khẩu truy cập", fontWeight = FontWeight.SemiBold, fontSize = 13.sp, color = OnSurface)
                Spacer(Modifier.height(6.dp))
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it; error = "" },
                    modifier = Modifier.fillMaxWidth().height(56.dp),
                    placeholder = { Text("Nhập mật khẩu an toàn") },
                    leadingIcon = { Text("🔒") },
                    trailingIcon = {
                        TextButton(onClick = { showPw = !showPw }) {
                            Text(if (showPw) "Ẩn" else "Hiện", color = Primary, fontSize = 13.sp)
                        }
                    },
                    singleLine = true,
                    shape = RoundedCornerShape(10.dp),
                    visualTransformation = if (showPw) VisualTransformation.None else PasswordVisualTransformation(),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = CardLow, unfocusedContainerColor = CardLow,
                        focusedBorderColor = Primary, unfocusedBorderColor = Color.Transparent
                    )
                )

                if (error.isNotEmpty()) {
                    Spacer(Modifier.height(8.dp))
                    Text(error, color = Error, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }

                Spacer(Modifier.height(8.dp))
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Checkbox(
                        checked = remember, onCheckedChange = { remember = it },
                        colors = CheckboxDefaults.colors(checkedColor = Primary, uncheckedColor = Outline, checkmarkColor = OnPrimary)
                    )
                    Text("Ghi nhớ phiên", fontSize = 13.sp, color = OnSurface)
                    Spacer(Modifier.weight(1f))
                    TextButton(onClick = {}) { Text("Quên mật khẩu?", color = Primary, fontSize = 13.sp) }
                }

                Spacer(Modifier.height(8.dp))
                Button(
                    onClick = {
                        if (username.isBlank() || password.isBlank()) {
                            error = "Vui lòng nhập đầy đủ tài khoản và mật khẩu."
                        } else {
                            error = ""
                            loading = true
                            scope.launch {
                                delay(1000)
                                loading = false
                                onSuccess(username.trim())
                            }
                        }
                    },
                    enabled = !loading,
                    modifier = Modifier.fillMaxWidth().height(48.dp),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Primary, contentColor = OnPrimary)
                ) {
                    if (loading) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), color = OnPrimary, strokeWidth = 2.dp)
                        Spacer(Modifier.width(8.dp))
                        Text("Đang xác thực bảo mật...")
                    } else {
                        Text("Đăng nhập hệ thống", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    }
                }
            }
        }

        Text(
            "LoRa Gateway • v2.4.1 • Bảo mật TLS 1.3",
            modifier = Modifier.fillMaxWidth().padding(bottom = 24.dp),
            textAlign = TextAlign.Center, fontSize = 12.sp, color = Outline
        )
    }
}

@Composable
private fun DemoDashboard(
    username: String,
    onLogout: () -> Unit,
    onOpenIncidents: (Int) -> Unit,
    onOpenGateway: () -> Unit,
    onOpenNode: () -> Unit,
    onTabSelect: (Int) -> Unit
) {
    val areas = listOf(
        "Tất cả khu vực (Toàn nhà máy)",
        "Khu A - Xưởng Đúc Áp Lực",
        "Khu B - Dây Chuyền Gia Công",
        "Khu C - Trạm Nén Khí Trung Tâm"
    )
    var area by rememberSaveable { mutableStateOf(areas[0]) }
    var expanded by rememberSaveable { mutableStateOf(false) }
    var refreshing by rememberSaveable { mutableStateOf(false) }
    var selectedTab by rememberSaveable { mutableStateOf(0) }
    var timestamp by rememberSaveable { mutableStateOf(currentTime() + " (Vừa xong)") }
    val scope = rememberCoroutineScope()

    fun doRefresh() {
        if (refreshing) return
        refreshing = true
        scope.launch {
            delay(600)
            timestamp = currentTime() + " (Vừa xong)"
            refreshing = false
        }
    }

    Column(modifier = Modifier.fillMaxSize().background(Bg)) {
        // Fixed top header
        Row(
            modifier = Modifier.fillMaxWidth().statusBarsPadding()
                .padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("◉", color = Primary, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.width(6.dp))
                    Text(
                        "IIoT LoRa Network", fontWeight = FontWeight.SemiBold, fontSize = 15.sp,
                        color = OnSurface, maxLines = 1, overflow = TextOverflow.Ellipsis
                    )
                }
                Spacer(Modifier.height(2.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(8.dp).clip(CircleShape).background(Green))
                    Spacer(Modifier.width(6.dp))
                    Text("Hệ thống bình thường", fontSize = 12.sp, color = OnVariant, fontWeight = FontWeight.Medium)
                }
            }
            Box(
                modifier = Modifier.size(44.dp).clip(RoundedCornerShape(12.dp))
                    .background(SurfaceCard).clickable { },
                contentAlignment = Alignment.Center
            ) { Text("🔔", fontSize = 20.sp) }
            Spacer(Modifier.width(8.dp))
            Box(
                modifier = Modifier.size(36.dp).clip(CircleShape).background(Primary)
                    .clickable { onLogout() },
                contentAlignment = Alignment.Center
            ) { Text("👤", fontSize = 18.sp) }
        }

        // Scrollable content
        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
        ) {
            // Welcome + logout
            Row(
                modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    "Xin chào, $username", modifier = Modifier.weight(1f),
                    fontSize = 13.sp, color = OnVariant, maxLines = 1, overflow = TextOverflow.Ellipsis
                )
                TextButton(onClick = onLogout) {
                    Text("Đăng xuất", color = Primary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }

            // Area filter card
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Column(Modifier.fillMaxWidth().padding(12.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(modifier = Modifier.weight(1f)) {
                            Row(
                                modifier = Modifier.fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(CardLow)
                                    .clickable { expanded = true }
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text("🏭", fontSize = 18.sp)
                                Spacer(Modifier.width(8.dp))
                                Text(
                                    area, modifier = Modifier.weight(1f),
                                    fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface,
                                    maxLines = 1, overflow = TextOverflow.Ellipsis
                                )
                                Text("▾", fontSize = 16.sp, color = OnVariant)
                            }
                            DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                                areas.forEach {
                                    DropdownMenuItem(
                                        text = { Text(it, fontSize = 13.sp) },
                                        onClick = { area = it; expanded = false }
                                    )
                                }
                            }
                        }
                        Spacer(Modifier.width(8.dp))
                        Box(
                            modifier = Modifier.size(44.dp).clip(RoundedCornerShape(10.dp))
                                .background(CardLow).clickable { doRefresh() },
                            contentAlignment = Alignment.Center
                        ) {
                            if (refreshing) {
                                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = Primary)
                            } else {
                                Text("⟳", fontSize = 22.sp, color = OnVariant)
                            }
                        }
                    }
                    Spacer(Modifier.height(10.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(Modifier.size(8.dp).clip(CircleShape).background(Primary))
                        Spacer(Modifier.width(6.dp))
                        Text("LNS: ", fontSize = 12.sp, color = OnVariant)
                        Text("Trực tuyến", fontSize = 12.sp, color = Primary, fontWeight = FontWeight.Medium)
                        Spacer(Modifier.weight(1f))
                        Text("🕐 $timestamp", fontSize = 12.sp, color = OnVariant)
                    }
                }
            }

            Spacer(Modifier.height(12.dp))

            // KPI cards 2 columns
            Row(modifier = Modifier.fillMaxWidth()) {
                KpiCard(
                    modifier = Modifier.weight(1f),
                    icon = "🛜", title = "Gateway",
                    line1label = "Kết nối", line1value = "8/10",
                    line2label = "Hoạt động", line2value = "7/10",
                    line2color = Primary, progress = 0.8f, progressColor = Primary, ratio = "Tỷ lệ 80%",
                    onClick = onOpenGateway
                )
                Spacer(Modifier.width(12.dp))
                KpiCard(
                    modifier = Modifier.weight(1f),
                    icon = "📡", title = "Node LoRa",
                    line1label = "Kết nối", line1value = "180/200",
                    line2label = "Hoạt động", line2value = "175/200",
                    line2color = PrimaryDark, progress = 0.9f, progressColor = PrimaryDark, ratio = "Tỷ lệ 90%",
                    onClick = onOpenNode
                )
            }

            Spacer(Modifier.height(12.dp))

            // Incidents card
            Card(
                modifier = Modifier.fillMaxWidth().clickable { onOpenIncidents(0) },
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Column {
                    Row(
                        modifier = Modifier.fillMaxWidth()
                            .background(ErrorContainer)
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("⚠️", fontSize = 20.sp)
                        Spacer(Modifier.width(8.dp))
                        Text(
                            "Lỗi đang mở", modifier = Modifier.weight(1f),
                            fontWeight = FontWeight.SemiBold, fontSize = 16.sp, color = OnSurface
                        )
                        Box(
                            modifier = Modifier.clip(RoundedCornerShape(50)).background(Error)
                                .padding(horizontal = 10.dp, vertical = 4.dp)
                        ) { Text("12 sự cố", color = OnError, fontSize = 11.sp, fontWeight = FontWeight.Bold) }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(12.dp)
                    ) {
                        IncidentMiniCard(
                            modifier = Modifier.weight(1f),
                            icon = "🌡️", label = "Nhiệt độ", value = "08", valueColor = WarningOrange,
                            onClick = { onOpenIncidents(1) }
                        )
                        Spacer(Modifier.width(8.dp))
                        IncidentMiniCard(
                            modifier = Modifier.weight(1f),
                            icon = "⏱️", label = "Tốc độ", value = "04", valueColor = Primary,
                            onClick = { onOpenIncidents(2) }
                        )
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
        }

        // Fixed bottom navigation (above Android system navigation bar)
        AppBottomNav(selectedTab = selectedTab, onTabSelect = {
            selectedTab = it
            onTabSelect(it)
        })
    }
}

private data class Incident(
    val id: String,
    val detail: String,
    val kind: String, // "temp" | "speed"
    val critical: Boolean,
    val value: String,
    val unit: String,
    val delta: String,
    val timeAgo: String,
    val timeMillis: Long
)

private fun offsetMillis(days: Long = 0, hours: Long = 0, minutes: Long = 0): Long =
    System.currentTimeMillis() - ((days * 24 + hours) * 60 + minutes) * 60_000L

private val DemoIncidents = listOf(
    Incident("NODE-TEMP-04", "Khu vực A • Động cơ ép trục 02", "temp", true, "88.5", "°C", "+13.5 °C", "2 phút trước", offsetMillis(minutes = 2)),
    Incident("NODE-TEMP-09", "Khu vực B • Lò nhiệt luyện 01", "temp", false, "79.2", "°C", "+4.2 °C", "5 giờ trước", offsetMillis(hours = 5)),
    Incident("NODE-SPD-02", "Khu vực A • Băng tải cấp liệu A1", "speed", true, "1,420", "RPM", "+220 RPM", "2 ngày trước", offsetMillis(days = 2)),
    Incident("NODE-SPD-07", "Khu vực C • Quạt hút khí thải", "speed", false, "980", "RPM", "+130 RPM", "10 ngày trước", offsetMillis(days = 10))
)

private fun startOfDay(millis: Long): Long {
    val c = java.util.Calendar.getInstance()
    c.timeInMillis = millis
    c.set(java.util.Calendar.HOUR_OF_DAY, 0)
    c.set(java.util.Calendar.MINUTE, 0)
    c.set(java.util.Calendar.SECOND, 0)
    c.set(java.util.Calendar.MILLISECOND, 0)
    return c.timeInMillis
}

private fun endOfDay(millis: Long): Long = startOfDay(millis) + 24 * 60 * 60 * 1000L - 1

private fun formatDay(millis: Long): String =
    SimpleDateFormat("dd/MM/yyyy", Locale.getDefault()).format(Date(millis))

@Composable
private fun AppHeader(onProfileClick: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().statusBarsPadding()
            .padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("◉", color = Primary, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.width(6.dp))
                Text(
                    "IIoT LoRa Network", fontWeight = FontWeight.SemiBold, fontSize = 15.sp,
                    color = OnSurface, maxLines = 1, overflow = TextOverflow.Ellipsis
                )
            }
            Spacer(Modifier.height(2.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(8.dp).clip(CircleShape).background(Green))
                Spacer(Modifier.width(6.dp))
                Text("Hệ thống bình thường", fontSize = 12.sp, color = OnVariant, fontWeight = FontWeight.Medium)
            }
        }
        Box(
            modifier = Modifier.size(44.dp).clip(RoundedCornerShape(12.dp))
                .background(SurfaceCard).clickable { },
            contentAlignment = Alignment.Center
        ) { Text("🔔", fontSize = 20.sp) }
        Spacer(Modifier.width(8.dp))
        Box(
            modifier = Modifier.size(36.dp).clip(CircleShape).background(Primary)
                .clickable { onProfileClick() },
            contentAlignment = Alignment.Center
        ) { Text("👤", fontSize = 18.sp) }
    }
}

@Composable
private fun AppBottomNav(selectedTab: Int, onTabSelect: (Int) -> Unit) {
    Surface(
        modifier = Modifier.fillMaxWidth().navigationBarsPadding(),
        color = SurfaceCard,
        shadowElevation = 8.dp
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp, horizontal = 4.dp),
            horizontalArrangement = Arrangement.SpaceAround
        ) {
            BottomTab(icon = "▦", label = "Tổng quan", active = selectedTab == 0, onClick = { onTabSelect(0) })
            BottomTab(icon = "◔", label = "Theo dõi", active = selectedTab == 1, onClick = { onTabSelect(1) })
            BottomTab(icon = "◉", label = "Node", active = selectedTab == 2, onClick = { onTabSelect(2) })
            BottomTab(icon = "⚙", label = "Cài đặt", active = selectedTab == 3, onClick = { onTabSelect(3) })
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun IncidentScreen(
    username: String,
    initialChip: Int = 0,
    onLogout: () -> Unit,
    onBack: () -> Unit,
    onTabSelect: (Int) -> Unit
) {
    var query by rememberSaveable { mutableStateOf("") }
    var chip by rememberSaveable(initialChip) { mutableStateOf(initialChip) }
    var timeFilter by rememberSaveable { mutableStateOf(0) }
    var refreshing by rememberSaveable { mutableStateOf(false) }
    var timestamp by rememberSaveable { mutableStateOf(currentTime() + " (Vừa xong)") }
    var areaExpanded by rememberSaveable { mutableStateOf(false) }
    var area by rememberSaveable { mutableStateOf("Toàn nhà máy (Tất cả khu vực)") }
    var exportMsg by rememberSaveable { mutableStateOf("") }
    var showRangePicker by rememberSaveable { mutableStateOf(false) }
    var customStart by rememberSaveable { mutableStateOf<Long?>(null) }
    var customEnd by rememberSaveable { mutableStateOf<Long?>(null) }
    var dateError by rememberSaveable { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val timeFilters = listOf("24 giờ qua", "Hôm nay", "7 ngày qua", "Tùy chỉnh")

    fun doRefresh() {
        if (refreshing) return
        refreshing = true
        scope.launch {
            delay(600)
            timestamp = currentTime() + " (Vừa xong)"
            refreshing = false
        }
    }

    fun doExport() {
        exportMsg = "Demo: Xuất báo cáo sự cố (PDF / Excel)"
        scope.launch {
            delay(2500)
            exportMsg = ""
        }
    }

    val now = System.currentTimeMillis()
    val timeRange: Pair<Long, Long>? = when (timeFilter) {
        0 -> Pair(now - 24 * 60 * 60 * 1000L, now)
        1 -> Pair(startOfDay(now), endOfDay(now))
        2 -> Pair(now - 7 * 24 * 60 * 60 * 1000L, now)
        3 -> if (customStart != null && customEnd != null) Pair(startOfDay(customStart!!), endOfDay(customEnd!!)) else null
        else -> null
    }

    val filtered = DemoIncidents.filter { inc ->
        val matchChip = when (chip) {
            1 -> inc.kind == "temp"
            2 -> inc.kind == "speed"
            3 -> inc.critical
            else -> true
        }
        val q = query.trim().lowercase()
        val matchQuery = q.isEmpty() ||
            inc.id.lowercase().contains(q) ||
            inc.detail.lowercase().contains(q)
        val matchTime = timeRange == null || (inc.timeMillis in timeRange.first..timeRange.second)
        matchChip && matchQuery && matchTime
    }

    Column(modifier = Modifier.fillMaxSize().background(Bg)) {
        AppHeader(onProfileClick = onLogout)

        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
        ) {
            // Title + badge + refresh
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) {
                Box(
                    modifier = Modifier.size(32.dp).clip(RoundedCornerShape(8.dp))
                        .background(CardLow).clickable { onBack() },
                    contentAlignment = Alignment.Center
                ) { Text("‹", fontSize = 22.sp, color = OnSurface, fontWeight = FontWeight.Bold) }
                Spacer(Modifier.width(8.dp))
                Text("Theo dõi sự cố", fontWeight = FontWeight.Bold, fontSize = 22.sp, color = OnSurface)
                Spacer(Modifier.width(8.dp))
                Box(
                    modifier = Modifier.clip(RoundedCornerShape(50)).background(ErrorContainer)
                        .padding(horizontal = 10.dp, vertical = 4.dp)
                ) { Text("12 đang mở", fontSize = 12.sp, color = Error, fontWeight = FontWeight.Medium) }
                Spacer(Modifier.weight(1f))
                Box(
                    modifier = Modifier.size(36.dp).clip(RoundedCornerShape(10.dp))
                        .background(SurfaceCard).clickable { doRefresh() },
                    contentAlignment = Alignment.Center
                ) {
                    if (refreshing) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = Primary)
                    } else {
                        Text("⟳", fontSize = 20.sp, color = OnVariant)
                    }
                }
            }
            Spacer(Modifier.height(4.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(6.dp).clip(CircleShape).background(Error))
                Spacer(Modifier.width(6.dp))
                Text("Cập nhật lúc: $timestamp", fontSize = 12.sp, color = OnVariant)
            }

            Spacer(Modifier.height(12.dp))
            // Search
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                modifier = Modifier.fillMaxWidth().height(52.dp),
                placeholder = { Text("Tìm mã Node, thiết bị, khu vực...", fontSize = 13.sp) },
                leadingIcon = { Text("⌕", fontSize = 18.sp, color = OnVariant) },
                trailingIcon = {
                    if (query.isNotEmpty()) {
                        TextButton(onClick = { query = "" }) { Text("✕", color = OnVariant) }
                    }
                },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = CardLow, unfocusedContainerColor = CardLow,
                    focusedBorderColor = Primary, unfocusedBorderColor = Color.Transparent
                )
            )

            // Filter chips
            Spacer(Modifier.height(10.dp))
            Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                FilterChip(label = "Tất cả", count = "12", active = chip == 0, onClick = { chip = 0 })
                Spacer(Modifier.width(8.dp))
                FilterChip(label = "Nhiệt độ cao", count = "8", icon = "🌡", active = chip == 1, onClick = { chip = 1 })
                Spacer(Modifier.width(8.dp))
                FilterChip(label = "Bất thường tốc độ", count = "4", icon = "⏱", active = chip == 2, onClick = { chip = 2 })
                Spacer(Modifier.width(8.dp))
                FilterChip(label = "Khẩn cấp", count = "7", dot = true, active = chip == 3, onClick = { chip = 3 })
            }

            // Area selector
            Spacer(Modifier.height(10.dp))
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Box(modifier = Modifier.weight(1f)) {
                    Row(
                        modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(CardLow)
                            .clickable { areaExpanded = true }
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("📍", fontSize = 14.sp)
                        Spacer(Modifier.width(6.dp))
                        Text(area, fontSize = 12.sp, color = OnSurface, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(" ▾", fontSize = 14.sp, color = OnVariant)
                    }
                    DropdownMenu(expanded = areaExpanded, onDismissRequest = { areaExpanded = false }) {
                        listOf(
                            "Toàn nhà máy (Tất cả khu vực)",
                            "Khu A - Xưởng Đúc Áp Lực",
                            "Khu B - Dây Chuyền Gia Công",
                            "Khu C - Trạm Nén Khí Trung Tâm"
                        ).forEach {
                            DropdownMenuItem(text = { Text(it, fontSize = 13.sp) }, onClick = { area = it; areaExpanded = false })
                        }
                    }
                }
                Spacer(Modifier.width(8.dp))
                Text("${filtered.size} / 12 hiển thị", fontSize = 12.sp, color = OnVariant)
            }

            // Time filters
            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("🕐 ", fontSize = 14.sp)
                Text("Thời gian:", fontSize = 12.sp, color = OnVariant, fontWeight = FontWeight.Medium)
            }
            Spacer(Modifier.height(6.dp))
            Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                timeFilters.forEachIndexed { i, t ->
                    val active = timeFilter == i
                    Box(
                        modifier = Modifier.clip(RoundedCornerShape(8.dp))
                            .background(if (active) PrimaryDark else CardLow)
                            .clickable {
                                if (i == 3) {
                                    dateError = ""
                                    showRangePicker = true
                                } else {
                                    timeFilter = i
                                }
                            }
                            .padding(horizontal = 12.dp, vertical = 8.dp)
                    ) {
                        Text(t, fontSize = 12.sp, color = if (active) OnPrimary else OnSurface, fontWeight = FontWeight.Medium)
                    }
                    Spacer(Modifier.width(8.dp))
                }
            }
            if (timeFilter == 3 && customStart != null && customEnd != null) {
                Spacer(Modifier.height(6.dp))
                Text(
                    "Khoảng đã chọn: ${formatDay(customStart!!)} – ${formatDay(customEnd!!)}",
                    fontSize = 12.sp, color = PrimaryDark, fontWeight = FontWeight.Medium
                )
            }
            if (dateError.isNotEmpty()) {
                Spacer(Modifier.height(6.dp))
                Text(dateError, fontSize = 12.sp, color = Error, fontWeight = FontWeight.Medium)
            }

            // Cards
            Spacer(Modifier.height(12.dp))
            if (filtered.isEmpty()) {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                    elevation = CardDefaults.cardElevation(2.dp)
                ) {
                    Text(
                        "Không tìm thấy sự cố phù hợp.",
                        modifier = Modifier.padding(20.dp),
                        fontSize = 13.sp, color = OnVariant, textAlign = TextAlign.Center
                    )
                }
            } else {
                filtered.forEach { inc ->
                    IncidentCard(incident = inc)
                    Spacer(Modifier.height(12.dp))
                }
            }

            // Export
            Button(
                onClick = { doExport() },
                modifier = Modifier.fillMaxWidth().height(48.dp),
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(containerColor = CardLow, contentColor = PrimaryDark)
            ) {
                Text("⇪  Xuất báo cáo sự cố (PDF / Excel)", fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
            }
            if (exportMsg.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Box(
                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Ink)
                        .padding(12.dp)
                ) {
                    Text(exportMsg, color = OnInk, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
            }
            Spacer(Modifier.height(16.dp))
        }

        AppBottomNav(selectedTab = 1, onTabSelect = onTabSelect)

        if (showRangePicker) {
            val pickerState = rememberDateRangePickerState(
                initialSelectedStartDateMillis = customStart,
                initialSelectedEndDateMillis = customEnd
            )
            var pickerError by remember { mutableStateOf("") }
            DatePickerDialog(
                onDismissRequest = { showRangePicker = false; pickerError = "" },
                confirmButton = {
                    TextButton(onClick = {
                        val s = pickerState.selectedStartDateMillis
                        val e = pickerState.selectedEndDateMillis
                        if (s == null || e == null) {
                            pickerError = "Vui lòng chọn ngày bắt đầu và ngày kết thúc."
                            return@TextButton
                        }
                        if (s > e) {
                            pickerError = "Ngày bắt đầu không được sau ngày kết thúc."
                            return@TextButton
                        }
                        val days = (endOfDay(e) - startOfDay(s)) / (24 * 60 * 60 * 1000L) + 1
                        if (days > 30) {
                            pickerError = "Khoảng thời gian tối đa là 30 ngày. Vui lòng chọn lại."
                            return@TextButton
                        }
                        customStart = s
                        customEnd = e
                        dateError = ""
                        timeFilter = 3
                        showRangePicker = false
                    }) { Text("Áp dụng", color = Primary, fontWeight = FontWeight.SemiBold) }
                },
                dismissButton = {
                    TextButton(onClick = { showRangePicker = false }) { Text("Hủy", color = OnVariant) }
                }
            ) {
                Column {
                    DateRangePicker(state = pickerState, showModeToggle = false)
                    if (pickerError.isNotEmpty()) {
                        Text(
                            pickerError,
                            color = Error, fontSize = 13.sp, fontWeight = FontWeight.Medium,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun FilterChip(label: String, count: String, icon: String? = null, dot: Boolean = false, active: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier.clip(RoundedCornerShape(50))
            .background(if (active) Primary else CardLow)
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (dot) {
            Box(Modifier.size(8.dp).clip(CircleShape).background(if (active) OnPrimary else Error))
            Spacer(Modifier.width(6.dp))
        } else if (icon != null) {
            Text(icon, fontSize = 14.sp)
            Spacer(Modifier.width(4.dp))
        }
        Text(label, fontSize = 13.sp, color = if (active) OnPrimary else OnSurface, fontWeight = FontWeight.Medium)
        Spacer(Modifier.width(6.dp))
        Box(
            modifier = Modifier.size(18.dp).clip(CircleShape)
                .background(if (active) OnPrimary.copy(alpha = 0.25f) else Container),
            contentAlignment = Alignment.Center
        ) {
            Text(count, fontSize = 11.sp, color = if (active) OnPrimary else OnVariant, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
private fun IncidentCard(incident: Incident) {
    val isTemp = incident.kind == "temp"
    val critical = incident.critical
    val sideColor = if (critical) Error else WarningOrange
    val valueColor = if (critical) Error else WarningOrange
    val typeLabel = if (isTemp) "Nhiệt độ cao" else "Bất thường tốc độ"
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = SurfaceCard),
        elevation = CardDefaults.cardElevation(2.dp)
    ) {
        Box(modifier = Modifier.fillMaxWidth()) {
            Box(
                modifier = Modifier.width(4.dp).height(170.dp)
                    .clip(RoundedCornerShape(topStart = 12.dp, bottomStart = 12.dp))
                    .background(sideColor)
                    .align(Alignment.CenterStart)
            )
            Column(Modifier.fillMaxWidth().padding(14.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(incident.id, fontWeight = FontWeight.Bold, fontSize = 16.sp, color = OnSurface, modifier = Modifier.weight(1f))
                    Text(incident.timeAgo, fontSize = 12.sp, color = OnVariant)
                }
                Spacer(Modifier.height(4.dp))
                Text("🏭  ${incident.detail}", fontSize = 12.sp, color = OnSurface, fontWeight = FontWeight.Medium)
                Spacer(Modifier.height(2.dp))
                Text(
                    if (isTemp) "🔥  $typeLabel" else "⏱  $typeLabel",
                    fontSize = 12.sp, color = if (isTemp) valueColor else PrimaryDark, fontWeight = FontWeight.Medium
                )
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(CardLow)
                        .padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("GIÁ TRỊ HIỆN TẠI", fontSize = 10.sp, color = OnVariant, fontWeight = FontWeight.Medium)
                        Row(verticalAlignment = Alignment.Bottom) {
                            Text(incident.value, fontSize = 26.sp, fontWeight = FontWeight.Bold, color = valueColor)
                            Spacer(Modifier.width(4.dp))
                            Text(incident.unit, fontSize = 12.sp, color = valueColor, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    Box(
                        modifier = Modifier.clip(RoundedCornerShape(6.dp))
                            .background(if (critical) ErrorContainer else TertiaryFixed)
                            .padding(horizontal = 8.dp, vertical = 4.dp)
                    ) {
                        Text(
                            "▲ ${incident.delta}",
                            fontSize = 12.sp,
                            color = if (critical) Error else WarningOrange,
                            fontWeight = FontWeight.SemiBold
                        )
                    }
                }
            }
        }
    }
}

private data class Gateway(
    val id: String,
    val name: String,
    val area: String,
    val warning: Boolean,
    val freq: String = "AS923-2 (VN)",
    val nodes: Int
)

private val DemoGateways = listOf(
    Gateway("GW-LORA-01", "Trạm Trung Tâm - Xưởng Đúc", "Khu A", false, nodes = 28),
    Gateway("GW-LORA-02", "Xưởng Ép Thủy Lực A", "Khu A", false, nodes = 34),
    Gateway("GW-LORA-03", "Kho Vận & Đóng Gói C", "Khu C", true, nodes = 19),
    Gateway("GW-LORA-04", "Trạm Phụ Trợ Ngoài Trời B2", "Khu B", false, nodes = 41),
    Gateway("GW-LORA-05", "Xưởng Đúc Áp Lực A2", "Khu A", false, nodes = 22),
    Gateway("GW-LORA-06", "Dây Chuyền Gia Công B1", "Khu B", false, nodes = 27),
    Gateway("GW-LORA-07", "Trạm Nén Khí Trung Tâm", "Khu C", false, nodes = 30),
    Gateway("GW-LORA-08", "Kho Nguyên Liệu D", "Khu B", false, nodes = 18)
)

@Composable
private fun GatewayScreen(
    onLogout: () -> Unit,
    onBack: () -> Unit,
    onTabSelect: (Int) -> Unit
) {
    var query by rememberSaveable { mutableStateOf("") }
    var status by rememberSaveable { mutableStateOf(0) } // 0 all, 1 active, 2 warning
    var area by rememberSaveable { mutableStateOf("Toàn xưởng") }
    var areaExpanded by rememberSaveable { mutableStateOf(false) }
    var expandedList by rememberSaveable { mutableStateOf(false) }
    var loadingMore by rememberSaveable { mutableStateOf(false) }
    var showAdd by rememberSaveable { mutableStateOf(false) }
    var selected: Gateway? by rememberSaveable { mutableStateOf(null) }
    var demoMsg by rememberSaveable { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val areas = listOf("Toàn xưởng", "Khu A", "Khu B", "Khu C")

    fun flash(msg: String) {
        demoMsg = msg
        scope.launch {
            delay(2200)
            demoMsg = ""
        }
    }

    val filtered = DemoGateways.filter { gw ->
        val matchStatus = when (status) {
            1 -> !gw.warning
            2 -> gw.warning
            else -> true
        }
        val q = query.trim().lowercase()
        val matchQuery = q.isEmpty() ||
            gw.id.lowercase().contains(q) ||
            gw.name.lowercase().contains(q) ||
            gw.area.lowercase().contains(q)
        val matchArea = area == "Toàn xưởng" || gw.area == area || gw.name.contains(area)
        matchStatus && matchQuery && matchArea
    }
    val visible = if (expandedList) filtered else filtered.take(4)

    Column(modifier = Modifier.fillMaxSize().background(Bg)) {
        AppHeader(onProfileClick = onLogout)
        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
        ) {
            // Page header
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) {
                Box(
                    modifier = Modifier.size(32.dp).clip(RoundedCornerShape(8.dp))
                        .background(CardLow).clickable { onBack() },
                    contentAlignment = Alignment.Center
                ) { Text("‹", fontSize = 22.sp, color = OnSurface, fontWeight = FontWeight.Bold) }
                Spacer(Modifier.width(8.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text("Quản lý Gateway", fontWeight = FontWeight.Bold, fontSize = 22.sp, color = OnSurface)
                }
                Spacer(Modifier.width(8.dp))
                Button(
                    onClick = { showAdd = true },
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = PrimaryContainer, contentColor = OnPrimaryContainer)
                ) { Text("+ Thêm trạm", fontSize = 13.sp, fontWeight = FontWeight.Medium) }
            }

            Spacer(Modifier.height(12.dp))
            // KPI summary
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Row(modifier = Modifier.fillMaxWidth().padding(8.dp)) {
                    GatewayKpi(
                        modifier = Modifier.weight(1f),
                        dot = Green, label = "Đã kết nối", value = "8/10",
                        sub = "80% sẵn sàng", subColor = Green
                    )
                    Spacer(Modifier.width(8.dp))
                    GatewayKpi(
                        modifier = Modifier.weight(1f),
                        dot = Green, label = "Hoạt động", value = "7/10",
                        sub = "70% truyền tải", subColor = OnVariant
                    )
                    Spacer(Modifier.width(8.dp))
                    GatewayKpi(
                        modifier = Modifier.weight(1f),
                        icon = "◉", label = "Phục vụ", value = "180",
                        valueColor = Primary, sub = "Tổng end-nodes", subColor = OnVariant
                    )
                }
            }

            Spacer(Modifier.height(12.dp))
            // Search
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                modifier = Modifier.fillMaxWidth().height(52.dp),
                placeholder = { Text("Tìm mã GW, tên trạm, khu vực...", fontSize = 13.sp) },
                leadingIcon = { Text("⌕", fontSize = 18.sp, color = OnVariant) },
                trailingIcon = {
                    if (query.isNotEmpty()) {
                        TextButton(onClick = { query = "" }) { Text("✕", color = OnVariant) }
                    }
                },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = SurfaceCard, unfocusedContainerColor = SurfaceCard,
                    focusedBorderColor = Primary, unfocusedBorderColor = Color.Transparent
                )
            )

            // Filter chips
            Spacer(Modifier.height(10.dp))
            Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
                GatewayFilterChip(label = "Tất cả (8)", active = status == 0, onClick = { status = 0 })
                Spacer(Modifier.width(8.dp))
                GatewayFilterChip(label = "Hoạt động (7)", dot = Green, active = status == 1, onClick = { status = 1 })
                Spacer(Modifier.width(8.dp))
                GatewayFilterChip(label = "Cảnh báo (1)", dot = Amber, active = status == 2, onClick = { status = 2 })
                Spacer(Modifier.width(8.dp))
                Box {
                    Row(
                        modifier = Modifier.clip(RoundedCornerShape(50)).background(CardLow)
                            .clickable { areaExpanded = true }
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(area, fontSize = 13.sp, color = OnVariant, fontWeight = FontWeight.Medium)
                        Text(" ▾", fontSize = 14.sp, color = OnVariant)
                    }
                    DropdownMenu(expanded = areaExpanded, onDismissRequest = { areaExpanded = false }) {
                        areas.forEach {
                            DropdownMenuItem(
                                text = { Text(it, fontSize = 13.sp) },
                                onClick = { area = it; areaExpanded = false }
                            )
                        }
                    }
                }
            }

            Spacer(Modifier.height(12.dp))
            // Cards
            if (visible.isEmpty()) {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                    elevation = CardDefaults.cardElevation(2.dp)
                ) {
                    Text(
                        "Không tìm thấy trạm phù hợp.",
                        modifier = Modifier.padding(20.dp),
                        fontSize = 13.sp, color = OnVariant, textAlign = TextAlign.Center
                    )
                }
            } else {
                visible.forEach { gw ->
                    GatewayCard(gateway = gw, onClick = { selected = gw })
                    Spacer(Modifier.height(10.dp))
                }
            }

            // Bottom utility
            Spacer(Modifier.height(4.dp))
            Text(
                "Hiển thị ${visible.size} / 8 Gateway toàn mạng",
                modifier = Modifier.fillMaxWidth(),
                textAlign = TextAlign.Center, fontSize = 12.sp, color = OnVariant
            )
            Spacer(Modifier.height(8.dp))
            Button(
                onClick = {
                    if (expandedList) {
                        flash("Demo: Đã hiển thị toàn bộ 8 Gateway")
                    } else {
                        if (loadingMore) return@Button
                        loadingMore = true
                        scope.launch {
                            delay(600)
                            loadingMore = false
                            expandedList = true
                            flash("Demo: Đã tải toàn bộ 8 Gateway")
                        }
                    }
                },
                modifier = Modifier.fillMaxWidth().height(48.dp),
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(containerColor = SurfaceCard, contentColor = OnSurface)
            ) {
                if (loadingMore) {
                    CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = Primary)
                    Spacer(Modifier.width(8.dp))
                    Text("Đang tải...", fontWeight = FontWeight.Medium)
                } else {
                    Text("⟳  Tải thêm trạm", fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                }
            }
            if (demoMsg.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Box(
                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Ink)
                        .padding(12.dp)
                ) {
                    Text(demoMsg, color = OnInk, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
            }
            Spacer(Modifier.height(16.dp))
        }
        AppBottomNav(selectedTab = 2, onTabSelect = onTabSelect)

        if (showAdd) {
            GatewayDemoDialog(
                title = "Thêm trạm mới",
                body = "Demo: Chức năng thêm Gateway sẽ khả dụng ở bản đầy đủ.",
                onDismiss = { showAdd = false }
            )
        }
        if (selected != null) {
            GatewayDemoDialog(
                title = selected!!.id,
                body = "Demo: ${selected!!.name} • ${selected!!.area} • ${selected!!.nodes} Nodes • ${selected!!.freq}",
                onDismiss = { selected = null }
            )
        }
    }
}

private data class NodeJoinRequest(
    val code: String,
    val devEui: String,
    val gateway: String,
    val time: String,
    val signal: String,
    val snr: String,
    val signalLevel: String, // "Tốt" | "Khá" | "Rất tốt" | "Yếu"
    val status: String // "Chờ phê duyệt" | "Xác thực OTAA"
)

private val DemoNodeRequests = listOf(
    NodeJoinRequest("NODE-JOIN-092", "A8-61-0A-32-41-FE-20-01", "GW-01 (Trạm Bắc) - Khu A", "14:28:10 (2p trước)", "-96 dBm (Tốt)", "+8.5 dB", "Tốt", "Chờ phê duyệt"),
    NodeJoinRequest("NODE-JOIN-093", "A8-61-0A-32-41-FE-20-02", "GW-02 (Trạm Nam) - Khu B", "14:22:45 (8p trước)", "-104 dBm (Khá)", "+5.2 dB", "Khá", "Chờ phê duyệt"),
    NodeJoinRequest("NODE-JOIN-094", "A8-61-0A-32-41-FE-20-03", "GW-01 (Trạm Bắc) - Khu A", "14:15:20 (15p trước)", "-88 dBm (Rất tốt)", "+10.1 dB", "Rất tốt", "Xác thực OTAA"),
    NodeJoinRequest("NODE-JOIN-095", "A8-61-0A-32-41-FE-20-04", "GW-03 (Trạm Đông) - Khu C", "14:02:18 (28p trước)", "-112 dBm (Yếu)", "-2.4 dB", "Yếu", "Chờ phê duyệt"),
    NodeJoinRequest("NODE-JOIN-096", "A8-61-0A-32-41-FE-20-05", "GW-02 (Trạm Nam) - Khu B", "13:45:00 (45p trước)", "-99 dBm (Khá)", "+6.8 dB", "Khá", "Chờ phê duyệt")
)

private data class ConnectedNode(
    val code: String,
    val name: String,
    val devEui: String,
    val status: String, // "Bình thường" | "Cảnh báo rung" | "Mất kết nối"
    val rssi: String,
    val snr: String,
    val ago: String,
    val agoMin: Int,
    val location: String,
    val icon: String
)

private val DemoConnectedNodes = listOf(
    ConnectedNode("NODE-TEMP-01", "Dây chuyền 01", "A8-61-0A-32-41-TE-01-01", "Bình thường", "-85 dBm", "+9.2 dB", "12s trước", 0, "Khu A - Xưởng cơ khí (GW-01)", "🌡️"),
    ConnectedNode("NODE-VIB-04", "Máy nén khí 02", "A8-61-0A-32-41-VI-04-02", "Cảnh báo rung", "-98 dBm", "+6.1 dB", "45s trước", 1, "Khu B - Trạm Nén Khí (GW-02)", "📳"),
    ConnectedNode("NODE-PRESS-02", "Đường ống C", "A8-61-0A-32-41-PR-02-03", "Bình thường", "-91 dBm", "+8.0 dB", "1 phút trước", 1, "Khu C - Phân xưởng Đúc (GW-03)", "🧭"),
    ConnectedNode("NODE-TEMP-08", "Kho lạnh B", "A8-61-0A-32-41-TE-08-04", "Mất kết nối", "-118 dBm", "-4.5 dB", "2 giờ trước", 120, "Kho lạnh B - Bảo quản (GW-01)", "📴"),
    ConnectedNode("NODE-HUM-03", "Sơn tĩnh điện", "A8-61-0A-32-41-HU-03-05", "Bình thường", "-89 dBm", "+9.8 dB", "2 phút trước", 2, "Xưởng hoàn thiện D (GW-02)", "💧")
)

private fun buildExtraConnectedNodes(start: Int, count: Int): List<ConnectedNode> {
    val names = listOf("Dây chuyền 02", "Máy nén khí 01", "Đường ống A", "Kho thành phẩm", "Lò sấy C", "Băng tải B")
    val locs = listOf("Khu A - Xưởng cơ khí (GW-01)", "Khu B - Trạm Nén Khí (GW-02)", "Khu C - Phân xưởng Đúc (GW-03)", "Xưởng hoàn thiện D (GW-02)")
    val icons = listOf("🌡️", "📳", "🧭", "💧", "📡")
    return (0 until count).map { i ->
        val idx = start + i
        val kind = idx % 20
        val status = when {
            kind == 7 -> "Cảnh báo rung"
            kind == 17 -> "Mất kết nối"
            else -> "Bình thường"
        }
        ConnectedNode(
            code = "NODE-GEN-${(idx + 10).toString().padStart(2, '0')}",
            name = names[idx % names.size],
            devEui = "A8-61-0A-32-41-GE-${(idx % 99 + 10)}-${(idx % 89 + 10)}",
            status = status,
            rssi = "-${88 + (idx % 18)} dBm",
            snr = "+${6 + (idx % 4)}.${idx % 9} dB",
            ago = "${3 + idx} phút trước",
            agoMin = 3 + idx,
            location = locs[idx % locs.size],
            icon = icons[idx % icons.size]
        )
    }
}

@Composable
private fun NodeScreen(
    onLogout: () -> Unit,
    onBack: () -> Unit,
    onTabSelect: (Int) -> Unit
) {
    var tab by rememberSaveable { mutableStateOf(0) } // 0 connecting (Folder 6), 1 new
    var query by rememberSaveable { mutableStateOf("") }
    var area by rememberSaveable { mutableStateOf("Tất cả") }
    var areaExpanded by rememberSaveable { mutableStateOf(false) }
    var requests by remember { mutableStateOf(DemoNodeRequests) }
    var connected by remember { mutableStateOf(DemoConnectedNodes) }
    var connFilter by rememberSaveable { mutableStateOf(0) } // 0 all, 1 normal, 2 warn, 3 offline
    var sortNewest by rememberSaveable { mutableStateOf(true) }
    var loadingMoreConn by rememberSaveable { mutableStateOf(false) }
    var detailNode: ConnectedNode? by remember { mutableStateOf(null) }
    var acceptTarget: NodeJoinRequest? by remember { mutableStateOf(null) }
    var rejectTarget: NodeJoinRequest? by remember { mutableStateOf(null) }
    var acceptName by rememberSaveable { mutableStateOf("") }
    var acceptArea by rememberSaveable { mutableStateOf("") }
    var acceptAreaExpanded by rememberSaveable { mutableStateOf(false) }
    var acceptError by rememberSaveable { mutableStateOf("") }
    var approvedCount by rememberSaveable { mutableStateOf(0) }
    var refreshing by rememberSaveable { mutableStateOf(false) }
    var approvingAll by rememberSaveable { mutableStateOf(false) }
    var showAdd by rememberSaveable { mutableStateOf(false) }
    var newCode by rememberSaveable { mutableStateOf("") }
    var newEui by rememberSaveable { mutableStateOf("") }
    var demoMsg by rememberSaveable { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val areas = listOf("Tất cả", "Khu A", "Khu B", "Khu C")

    if (detailNode != null) {
        NodeDetailScreen(
            node = detailNode!!,
            onBack = { detailNode = null },
            onLogout = onLogout,
            onTabSelect = onTabSelect
        )
        return
    }

    fun flash(msg: String) {
        demoMsg = msg
        scope.launch {
            delay(2200)
            demoMsg = ""
        }
    }

    val filteredRequests = requests.filter { n ->
        val q = query.trim().lowercase()
        val matchQ = q.isEmpty() || n.code.lowercase().contains(q) || n.devEui.lowercase().contains(q)
        val matchA = area == "Tất cả" || n.gateway.contains(area)
        matchQ && matchA
    }
    val filteredConnected = connected.filter { n ->
        val q = query.trim().lowercase()
        val matchQ = q.isEmpty() ||
            n.code.lowercase().contains(q) ||
            n.name.lowercase().contains(q) ||
            n.devEui.lowercase().contains(q) ||
            n.location.lowercase().contains(q)
        val matchA = area == "Tất cả" || n.location.contains(area)
        val matchS = when (connFilter) {
            1 -> n.status == "Bình thường"
            2 -> n.status.startsWith("Cảnh báo")
            3 -> n.status == "Mất kết nối"
            else -> true
        }
        matchQ && matchA && matchS
    }.let { list ->
        if (sortNewest) list.sortedBy { it.agoMin } else list.sortedByDescending { it.agoMin }
    }

    fun approveOne(code: String, displayName: String, areaLabel: String) {
        val target = requests.firstOrNull { it.code == code } ?: return
        requests = requests.filterNot { it.code == code }
        val gwId = target.gateway.substringBefore(" ").ifEmpty { "GW-01" }
        val loc = if (areaLabel.isNotEmpty()) "$areaLabel ($gwId)" else target.gateway
        val shortName = displayName.ifEmpty { code }
        connected = listOf(
            ConnectedNode(
                code = target.code,
                name = shortName,
                devEui = target.devEui,
                status = "Bình thường",
                rssi = target.signal.substringBefore(" ("),
                snr = target.snr,
                ago = "Vừa xong",
                agoMin = 0,
                location = loc,
                icon = "📡"
            )
        ) + connected
        approvedCount += 1
        tab = 0
        flash("Demo: Đã chấp thuận $code (OTAA Join-Accept)")
    }

    fun rejectOne(code: String) {
        requests = requests.filterNot { it.code == code }
        flash("Demo: Đã từ chối $code")
    }

    fun approveAll() {
        if (requests.isEmpty() || approvingAll) return
        approvingAll = true
        scope.launch {
            val snapshot = requests.toList()
            snapshot.forEachIndexed { index, item ->
                delay(220)
                requests = requests.filterNot { it.code == item.code }
                if (index == snapshot.lastIndex) {
                    approvingAll = false
                    flash("Demo: Đã chấp thuận tất cả ${snapshot.size} yêu cầu OTAA")
                }
            }
        }
    }

    fun doRefresh() {
        if (refreshing) return
        refreshing = true
        scope.launch {
            delay(800)
            refreshing = false
            flash("Demo: Đã làm mới danh sách")
        }
    }

    Column(modifier = Modifier.fillMaxSize().background(Bg)) {
        // Header dung HTML Folder 6: sensors + Node + LoRaWAN Hoat dong
        Row(
            modifier = Modifier.fillMaxWidth().statusBarsPadding()
                .padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier.size(32.dp).clip(RoundedCornerShape(8.dp)).background(PrimaryContainer),
                contentAlignment = Alignment.Center
            ) { Text("◉", fontSize = 16.sp, color = OnPrimary) }
            Spacer(Modifier.width(8.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text("Node", fontWeight = FontWeight.SemiBold, fontSize = 16.sp, color = OnSurface)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(6.dp).clip(CircleShape).background(Primary))
                    Spacer(Modifier.width(4.dp))
                    Text("LoRaWAN • Hoạt động", fontSize = 12.sp, color = OnVariant)
                }
            }
            Box(
                modifier = Modifier.size(44.dp).clip(RoundedCornerShape(12.dp))
                    .background(SurfaceCard).clickable { flash("Demo: 3 thông báo chưa đọc") },
                contentAlignment = Alignment.Center
            ) { Text("🔔", fontSize = 20.sp) }
            Spacer(Modifier.width(8.dp))
            Box(
                modifier = Modifier.size(32.dp).clip(CircleShape).background(Primary)
                    .clickable { onLogout() },
                contentAlignment = Alignment.Center
            ) { Text("👤", fontSize = 16.sp, color = OnPrimary) }
        }

        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
        ) {
            // Title + Add button dung HTML Folder 6
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Quản lý Node", fontWeight = FontWeight.Bold, fontSize = 24.sp, color = OnSurface)
                    Text("Thiết bị cảm biến đầu cuối LoRaWAN", fontSize = 12.sp, color = OnVariant)
                }
                Spacer(Modifier.width(8.dp))
                Button(
                    onClick = { showAdd = true },
                    modifier = Modifier.height(40.dp),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Primary, contentColor = OnPrimary)
                ) { Text("+ Thêm Node", fontSize = 13.sp, fontWeight = FontWeight.Medium) }
            }
            Spacer(Modifier.height(12.dp))

            // Tabs dung HTML Folder 6
            Row(
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(SurfaceHigh)
                    .padding(4.dp)
            ) {
                NodeTab(
                    modifier = Modifier.weight(1f),
                    label = "Đang kết nối", count = "${180 + approvedCount}", active = tab == 0,
                    highlight = false, icon = "📡",
                    onClick = { tab = 0 }
                )
                NodeTab(
                    modifier = Modifier.weight(1f),
                    label = "Node mới", count = "${requests.size} mới", active = tab == 1,
                    highlight = true, icon = "🛰",
                    onClick = { tab = 1 }
                )
            }
            Spacer(Modifier.height(12.dp))

            // Search dung HTML Folder 6: h-10 bg CardLow + tune
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Box(modifier = Modifier.weight(1f)) {
                    OutlinedTextField(
                        value = query,
                        onValueChange = { query = it },
                        modifier = Modifier.fillMaxWidth().height(40.dp),
                        placeholder = {
                            Text(
                                if (tab == 0) "Tìm DevEUI, tên Node, vị trí..." else "Tìm DevEUI, mã tạm...",
                                fontSize = 13.sp, color = Outline
                            )
                        },
                        leadingIcon = { Text("🔍", fontSize = 18.sp, color = Outline) },
                        trailingIcon = {
                            Text(
                                "⛛", fontSize = 18.sp, color = Outline,
                                modifier = Modifier.clickable { areaExpanded = true }
                            )
                        },
                        singleLine = true,
                        shape = RoundedCornerShape(12.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = CardLow, unfocusedContainerColor = CardLow,
                            focusedBorderColor = Color.Transparent, unfocusedBorderColor = Color.Transparent
                        )
                    )
                    DropdownMenu(expanded = areaExpanded, onDismissRequest = { areaExpanded = false }) {
                        areas.forEach {
                            DropdownMenuItem(
                                text = { Text(it, fontSize = 13.sp) },
                                onClick = { area = it; areaExpanded = false }
                            )
                        }
                    }
                }
            }
            if (area != "Tất cả") {
                Spacer(Modifier.height(6.dp))
                Text("Lọc: $area  ✕", fontSize = 12.sp, color = Primary, modifier = Modifier.clickable { area = "Tất cả" })
            }
            Spacer(Modifier.height(12.dp))

            if (tab == 1) {
                // Batch banner
                if (requests.isNotEmpty()) {
                    Row(
                        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                            .background(SurfaceHighest).padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(Modifier.size(8.dp).clip(CircleShape).background(WarningOrange))
                        Spacer(Modifier.width(8.dp))
                        Text(
                            "${requests.size} yêu cầu đang chờ xử lý OTAA",
                            modifier = Modifier.weight(1f),
                            fontSize = 12.sp, color = OnSurface, fontWeight = FontWeight.Medium
                        )
                        Button(
                            onClick = { approveAll() },
                            enabled = !approvingAll,
                            shape = RoundedCornerShape(10.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = Primary, contentColor = OnPrimary)
                        ) {
                            if (approvingAll) {
                                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = OnPrimaryContainer)
                                Spacer(Modifier.width(6.dp))
                            }
                            Text("Chấp thuận tất cả", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                }

                if (filteredRequests.isEmpty()) {
                    if (requests.isEmpty()) {
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(12.dp),
                            colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                            elevation = CardDefaults.cardElevation(2.dp)
                        ) {
                            Column(
                                Modifier.fillMaxWidth().padding(28.dp),
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                Text("✔", fontSize = 40.sp, color = Primary)
                                Spacer(Modifier.height(8.dp))
                                Text("Tất cả yêu cầu đã được xử lý", fontWeight = FontWeight.SemiBold, fontSize = 16.sp, color = OnSurface)
                                Spacer(Modifier.height(4.dp))
                                Text("Không còn node nào đang chờ duyệt OTAA trên mạng.", fontSize = 12.sp, color = OnVariant, textAlign = TextAlign.Center)
                            }
                        }
                    } else {
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(12.dp),
                            colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                            elevation = CardDefaults.cardElevation(2.dp)
                        ) {
                            Text("Không tìm thấy Node phù hợp.", modifier = Modifier.padding(20.dp), fontSize = 13.sp, color = OnVariant, textAlign = TextAlign.Center)
                        }
                    }
                } else {
                    filteredRequests.forEach { n ->
                        NodeRequestCard(
                            req = n,
                            onApprove = {
                                acceptTarget = n
                                acceptName = when (n.code) {
                                    "NODE-JOIN-092" -> "Cảm biến Nhiệt độ - Dây chuyền 01"
                                    else -> ""
                                }
                                acceptArea = ""
                                acceptError = ""
                                acceptAreaExpanded = false
                            },
                            onReject = { rejectTarget = n }
                        )
                        Spacer(Modifier.height(10.dp))
                    }
                }

                Spacer(Modifier.height(4.dp))
                Text(
                    "Hiển thị ${filteredRequests.size} / 5 Yêu cầu mới",
                    modifier = Modifier.fillMaxWidth(),
                    textAlign = TextAlign.Center, fontSize = 12.sp, color = OnVariant
                )
                Spacer(Modifier.height(8.dp))
                Button(
                    onClick = { doRefresh() },
                    modifier = Modifier.fillMaxWidth().height(48.dp),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = SurfaceCard, contentColor = OnSurface)
                ) {
                    if (refreshing) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = Primary)
                        Spacer(Modifier.width(8.dp))
                        Text("Đang tải...", fontWeight = FontWeight.Medium)
                    } else {
                        Text("⟳  Làm mới danh sách", fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                    }
                }
            } else {
                // Connected tab (theo mau 6. Node connected)
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    ConnFilterChip(label = "Tất cả", count = "180", active = connFilter == 0, onClick = { connFilter = 0 })
                    Spacer(Modifier.width(8.dp))
                    ConnFilterChip(label = "Bình thường", dot = Primary, count = "172", active = connFilter == 1, onClick = { connFilter = 1 })
                    Spacer(Modifier.width(8.dp))
                    ConnFilterChip(label = "Cảnh báo", icon = "⚠", count = "5", active = connFilter == 2, onClick = { connFilter = 2 })
                    Spacer(Modifier.width(8.dp))
                    ConnFilterChip(label = "Mất kết nối", icon = "✕", count = "3", active = connFilter == 3, onClick = { connFilter = 3 })
                }
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        "Hiển thị ${filteredConnected.size} / 180 Node",
                        modifier = Modifier.weight(1f),
                        fontSize = 12.sp, color = OnVariant
                    )
                    Row(
                        modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable { sortNewest = !sortNewest }
                            .padding(horizontal = 4.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            if (sortNewest) "Mới nhất" else "Cũ nhất",
                            fontSize = 13.sp, color = Primary, fontWeight = FontWeight.Medium
                        )
                        Spacer(Modifier.width(2.dp))
                        Text("⇅", fontSize = 16.sp, color = Primary)
                    }
                }
                Spacer(Modifier.height(8.dp))
                if (filteredConnected.isEmpty()) {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                        elevation = CardDefaults.cardElevation(2.dp)
                    ) {
                        Text("Không tìm thấy Node phù hợp.", modifier = Modifier.padding(20.dp), fontSize = 13.sp, color = OnVariant, textAlign = TextAlign.Center)
                    }
                } else {
                    filteredConnected.forEach { n ->
                        ConnectedNodeCard(
                            node = n,
                            onDetail = { detailNode = n }
                        )
                        Spacer(Modifier.height(12.dp))
                    }
                }
                Spacer(Modifier.height(4.dp))
                val remainingConn = 180 - connected.size
                if (remainingConn > 0) {
                    Row(
                        modifier = Modifier.fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp)).background(CardLow)
                            .clickable {
                                if (loadingMoreConn) return@clickable
                                loadingMoreConn = true
                                scope.launch {
                                    delay(800)
                                    val extra = buildExtraConnectedNodes(connected.size, 20)
                                    connected = connected + extra
                                    loadingMoreConn = false
                                    flash("Demo: Đã tải thêm 20 Node (còn $remainingConn Node)")
                                }
                            }
                            .padding(vertical = 12.dp),
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        if (loadingMoreConn) {
                            CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = Primary)
                            Spacer(Modifier.width(8.dp))
                            Text("Đang tải thêm...", fontSize = 13.sp, color = Primary, fontWeight = FontWeight.Medium)
                        } else {
                            Text("⌄", fontSize = 16.sp, color = Primary)
                            Spacer(Modifier.width(6.dp))
                            Text("Tải thêm 20 Node", fontSize = 13.sp, color = Primary, fontWeight = FontWeight.Medium)
                            Spacer(Modifier.width(6.dp))
                            Text("(Còn $remainingConn Node)", fontSize = 12.sp, color = OnVariant)
                        }
                    }
                } else {
                    Text(
                        "Đã hiển thị toàn bộ 180 Node",
                        modifier = Modifier.fillMaxWidth(),
                        textAlign = TextAlign.Center, fontSize = 12.sp, color = OnVariant
                    )
                }
                Spacer(Modifier.height(8.dp))
                Button(
                    onClick = { doRefresh() },
                    modifier = Modifier.fillMaxWidth().height(48.dp),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = SurfaceCard, contentColor = OnSurface)
                ) {
                    if (refreshing) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp, color = Primary)
                        Spacer(Modifier.width(8.dp))
                        Text("Đang tải...", fontWeight = FontWeight.Medium)
                    } else {
                        Text("⟳  Làm mới danh sách", fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                    }
                }
            }

            if (demoMsg.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Box(
                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Ink)
                        .padding(12.dp)
                ) {
                    Text(demoMsg, color = OnInk, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
            }
            Spacer(Modifier.height(16.dp))
        }
        AppBottomNav(selectedTab = 2, onTabSelect = onTabSelect)

        if (showAdd) {
            AlertDialog(
                onDismissRequest = { showAdd = false },
                title = { Text("Thêm Node", fontWeight = FontWeight.Bold, fontSize = 16.sp) },
                text = {
                    Column {
                        Text("Demo: nhập thông tin Node mới để tạo yêu cầu OTAA.", fontSize = 13.sp, color = OnVariant)
                        Spacer(Modifier.height(8.dp))
                        OutlinedTextField(
                            value = newCode, onValueChange = { newCode = it },
                            label = { Text("Mã Node (VD: NODE-JOIN-097)", fontSize = 12.sp) },
                            singleLine = true, modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(Modifier.height(8.dp))
                        OutlinedTextField(
                            value = newEui, onValueChange = { newEui = it },
                            label = { Text("DevEUI", fontSize = 12.sp) },
                            singleLine = true, modifier = Modifier.fillMaxWidth()
                        )
                    }
                },
                confirmButton = {
                    TextButton(onClick = {
                        val code = newCode.trim().ifEmpty { "NODE-JOIN-0${97 + requests.size}" }
                        val eui = newEui.trim().ifEmpty { "A8-61-0A-32-41-FE-20-0${6 + requests.size}" }
                        requests = listOf(
                            NodeJoinRequest(code, eui, "GW-01 (Trạm Bắc) - Khu A", "Vừa xong", "-90 dBm (Tốt)", "+7.0 dB", "Tốt", "Chờ phê duyệt")
                        ) + requests
                        tab = 1
                        showAdd = false
                        newCode = ""
                        newEui = ""
                        flash("Demo: Đã thêm $code vào hàng chờ OTAA")
                    }) { Text("Thêm", color = Primary, fontWeight = FontWeight.Bold) }
                },
                dismissButton = {
                    TextButton(onClick = { showAdd = false }) { Text("Hủy", color = OnVariant) }
                }
            )
        }

        val acceptAreas = listOf(
            "Khu vực A - Xưởng cơ khí",
            "Khu vực B - Kho lạnh & lưu trữ",
            "Khu vực C - Trạm biến áp trung tâm",
            "Khu vực D - Dây chuyền đóng gói"
        )
        if (acceptTarget != null) {
            val target = acceptTarget!!
            BackHandler { acceptTarget = null }
            Box(
                modifier = Modifier.fillMaxSize().background(Scrim.copy(alpha = 0.5f))
                    .clickable { acceptTarget = null },
                contentAlignment = Alignment.BottomCenter
            ) {
                Card(
                    modifier = Modifier.fillMaxWidth().navigationBarsPadding(),
                    shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
                    colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                    elevation = CardDefaults.cardElevation(8.dp)
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth()
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = 16.dp, vertical = 12.dp)
                    ) {
                        Box(
                            modifier = Modifier.width(40.dp).height(4.dp)
                                .clip(RoundedCornerShape(50)).background(Container)
                                .align(Alignment.CenterHorizontally)
                        )
                        Spacer(Modifier.height(12.dp))
                        Row(verticalAlignment = Alignment.Top) {
                            Box(
                                modifier = Modifier.size(40.dp).clip(CircleShape).background(SecondaryFixed),
                                contentAlignment = Alignment.Center
                            ) { Text("✔", fontSize = 20.sp, color = Primary) }
                            Spacer(Modifier.width(10.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text("Xác nhận chấp thuận Node", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = OnSurface)
                                Text("Cấp quyền gia nhập mạng LoRaWAN cho thiết bị cảm biến", fontSize = 12.sp, color = OnVariant)
                            }
                            Spacer(Modifier.width(8.dp))
                            Box(
                                modifier = Modifier.size(32.dp).clip(CircleShape).background(CardLow)
                                    .clickable { acceptTarget = null },
                                contentAlignment = Alignment.Center
                            ) { Text("✕", fontSize = 14.sp, color = OnVariant) }
                        }
                        Spacer(Modifier.height(12.dp))
                        Column(
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(CardLow)
                                .padding(12.dp)
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                                Text("Mã tạm:", fontSize = 12.sp, color = OnVariant)
                                Spacer(Modifier.width(6.dp))
                                Box(
                                    modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(SurfaceHighest)
                                        .padding(horizontal = 8.dp, vertical = 4.dp)
                                ) { Text(target.code, fontSize = 12.sp, fontWeight = FontWeight.Bold, color = OnSurface) }
                            }
                            Spacer(Modifier.height(6.dp))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("🛜", fontSize = 14.sp, color = Primary)
                                Spacer(Modifier.width(4.dp))
                                Text(target.gateway, fontSize = 12.sp, color = OnVariant, modifier = Modifier.weight(1f))
                            }
                            Spacer(Modifier.height(8.dp))
                            val clipboard = LocalClipboardManager.current
                            Column(
                                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(SurfaceHighest)
                                    .padding(horizontal = 10.dp, vertical = 8.dp)
                            ) {
                                Text("DevEUI thiết bị (IEEE EUI-64)", fontSize = 11.sp, color = OnVariant)
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(
                                        target.devEui, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                                        color = Primary, modifier = Modifier.weight(1f)
                                    )
                                    Text(
                                        "⧉ Sao chép", fontSize = 11.sp, color = Primary,
                                        modifier = Modifier.clickable {
                                            clipboard.setText(AnnotatedString(target.devEui))
                                            flash("Demo: Đã sao chép DevEUI ${target.devEui}")
                                        }
                                    )
                                }
                            }
                            Spacer(Modifier.height(8.dp))
                            Row(modifier = Modifier.fillMaxWidth()) {
                                Column(
                                    modifier = Modifier.weight(1f).clip(RoundedCornerShape(10.dp)).background(Container)
                                        .padding(10.dp)
                                ) {
                                    Text("Tín hiệu RSSI", fontSize = 11.sp, color = OnVariant)
                                    Spacer(Modifier.height(2.dp))
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(target.signal.substringBefore(" ("), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = OnSurface)
                                        Spacer(Modifier.width(6.dp))
                                        Box(
                                            modifier = Modifier.clip(RoundedCornerShape(50)).background(SecondaryFixed)
                                                .padding(horizontal = 6.dp, vertical = 2.dp)
                                        ) { Text(target.signalLevel, fontSize = 10.sp, color = Primary, fontWeight = FontWeight.Bold) }
                                    }
                                }
                                Spacer(Modifier.width(8.dp))
                                Column(
                                    modifier = Modifier.weight(1f).clip(RoundedCornerShape(10.dp)).background(Container)
                                        .padding(10.dp)
                                ) {
                                    Text("Tỷ số SNR", fontSize = 11.sp, color = OnVariant)
                                    Spacer(Modifier.height(2.dp))
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(target.snr, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = OnSurface)
                                        Spacer(Modifier.width(6.dp))
                                        Text("📶", fontSize = 14.sp, color = Primary)
                                    }
                                }
                            }
                        }
                        Spacer(Modifier.height(12.dp))
                        Text("Tên hiển thị Node *", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                        Spacer(Modifier.height(4.dp))
                        OutlinedTextField(
                            value = acceptName,
                            onValueChange = { acceptName = it; acceptError = "" },
                            modifier = Modifier.fillMaxWidth(),
                            placeholder = { Text("Nhập tên node cảm biến", fontSize = 13.sp) },
                            leadingIcon = { Text("◉", fontSize = 16.sp, color = Outline) },
                            singleLine = true,
                            shape = RoundedCornerShape(12.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedContainerColor = CardLow, unfocusedContainerColor = CardLow,
                                focusedBorderColor = Primary, unfocusedBorderColor = Color.Transparent
                            )
                        )
                        Spacer(Modifier.height(10.dp))
                        Text("Gán vào Khu vực *", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                        Spacer(Modifier.height(4.dp))
                        Box {
                            Box(
                                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(CardLow)
                                    .clickable { acceptAreaExpanded = true }
                                    .padding(horizontal = 12.dp, vertical = 12.dp)
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text("🏭", fontSize = 16.sp)
                                    Spacer(Modifier.width(8.dp))
                                    Text(
                                        if (acceptArea.isEmpty()) "Chọn khu vực" else acceptArea,
                                        fontSize = 13.sp,
                                        color = if (acceptArea.isEmpty()) Outline else OnSurface,
                                        modifier = Modifier.weight(1f)
                                    )
                                    Text("▾", fontSize = 14.sp, color = OnVariant)
                                }
                            }
                            DropdownMenu(expanded = acceptAreaExpanded, onDismissRequest = { acceptAreaExpanded = false }) {
                                acceptAreas.forEach {
                                    DropdownMenuItem(
                                        text = { Text(it, fontSize = 13.sp) },
                                        onClick = { acceptArea = it; acceptAreaExpanded = false; acceptError = "" }
                                    )
                                }
                            }
                        }
                        if (acceptError.isNotEmpty()) {
                            Spacer(Modifier.height(6.dp))
                            Text(acceptError, fontSize = 12.sp, color = Error)
                        }
                        Spacer(Modifier.height(12.dp))
                        Row(modifier = Modifier.fillMaxWidth()) {
                            Button(
                                onClick = { acceptTarget = null },
                                modifier = Modifier.weight(1f).height(44.dp),
                                shape = RoundedCornerShape(10.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = Container, contentColor = OnSurface)
                            ) { Text("Hủy bỏ", fontSize = 13.sp) }
                            Spacer(Modifier.width(8.dp))
                            Button(
                                onClick = {
                                    if (acceptName.trim().isEmpty()) {
                                        acceptError = "Vui lòng nhập tên Node"
                                        return@Button
                                    }
                                    if (acceptArea.isEmpty()) {
                                        acceptError = "Vui lòng chọn khu vực"
                                        return@Button
                                    }
                                    val code = target.code
                                    val name = acceptName.trim()
                                    val areaLabel = acceptArea
                                    acceptTarget = null
                                    approveOne(code, name, areaLabel)
                                },
                                modifier = Modifier.weight(1f).height(44.dp),
                                shape = RoundedCornerShape(10.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = PrimaryContainer, contentColor = OnPrimaryContainer)
                            ) { Text("✓ Chấp thuận", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
                        }
                        Spacer(Modifier.height(8.dp))
                    }
                }
            }
        }
        if (rejectTarget != null) {
            val target = rejectTarget!!
            BackHandler { rejectTarget = null }
            Box(
                modifier = Modifier.fillMaxSize().background(Scrim.copy(alpha = 0.5f))
                    .clickable { rejectTarget = null },
                contentAlignment = Alignment.BottomCenter
            ) {
                Card(
                    modifier = Modifier.fillMaxWidth().navigationBarsPadding(),
                    shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
                    colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                    elevation = CardDefaults.cardElevation(8.dp)
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth()
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = 16.dp, vertical = 12.dp)
                    ) {
                        Box(
                            modifier = Modifier.width(40.dp).height(4.dp)
                                .clip(RoundedCornerShape(50)).background(Container)
                                .align(Alignment.CenterHorizontally)
                        )
                        Spacer(Modifier.height(12.dp))
                        Row(verticalAlignment = Alignment.Top) {
                            Box(
                                modifier = Modifier.size(40.dp).clip(CircleShape).background(ErrorContainer.copy(alpha = 0.6f)),
                                contentAlignment = Alignment.Center
                            ) { Text("⚠", fontSize = 20.sp, color = Error) }
                            Spacer(Modifier.width(10.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text("Từ chối yêu cầu gia nhập", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = OnSurface)
                                Text(
                                    "Hủy bỏ yêu cầu tham gia mạng LoRaWAN của thiết bị cảm biến này",
                                    fontSize = 12.sp, color = OnVariant
                                )
                            }
                            Spacer(Modifier.width(8.dp))
                            Box(
                                modifier = Modifier.size(32.dp).clip(CircleShape).background(CardLow)
                                    .clickable { rejectTarget = null },
                                contentAlignment = Alignment.Center
                            ) { Text("✕", fontSize = 14.sp, color = OnVariant) }
                        }
                        Spacer(Modifier.height(12.dp))
                        Column(
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(CardLow)
                                .padding(12.dp)
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                                Box(
                                    modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(SecondaryFixed)
                                        .padding(horizontal = 8.dp, vertical = 4.dp)
                                ) { Text(target.code, fontSize = 12.sp, fontWeight = FontWeight.Medium, color = Primary) }
                                Spacer(Modifier.width(6.dp))
                                Box(
                                    modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(SurfaceHighest)
                                        .padding(horizontal = 8.dp, vertical = 4.dp)
                                ) { Text("OTAA", fontSize = 11.sp, fontWeight = FontWeight.SemiBold, color = OnVariant) }
                                Spacer(Modifier.weight(1f))
                                Box(Modifier.size(6.dp).clip(CircleShape).background(Error))
                                Spacer(Modifier.width(4.dp))
                                Text(target.status, fontSize = 11.sp, color = Outline)
                            }
                            Spacer(Modifier.height(8.dp))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(
                                    modifier = Modifier.size(24.dp).clip(CircleShape).background(Container),
                                    contentAlignment = Alignment.Center
                                ) { Text("🛜", fontSize = 13.sp) }
                                Spacer(Modifier.width(6.dp))
                                Text("Gateway:", fontSize = 13.sp, color = OnVariant)
                                Spacer(Modifier.width(4.dp))
                                Text(
                                    target.gateway, fontSize = 13.sp, fontWeight = FontWeight.Medium,
                                    color = OnSurface, modifier = Modifier.weight(1f)
                                )
                            }
                            Spacer(Modifier.height(8.dp))
                            val clipboard = LocalClipboardManager.current
                            Row(
                                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(SurfaceCard)
                                    .padding(horizontal = 10.dp, vertical = 8.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text("DevEUI thiết bị", fontSize = 11.sp, color = Outline)
                                    Text(
                                        target.devEui, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = Primary
                                    )
                                }
                                Spacer(Modifier.width(8.dp))
                                Box(
                                    modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(SecondaryFixed)
                                        .clickable {
                                            clipboard.setText(AnnotatedString(target.devEui))
                                            flash("Demo: Đã sao chép DevEUI ${target.devEui}")
                                        }
                                        .padding(horizontal = 10.dp, vertical = 6.dp)
                                ) { Text("⧉ Sao chép", fontSize = 11.sp, color = Primary, fontWeight = FontWeight.Medium) }
                            }
                            Spacer(Modifier.height(8.dp))
                            Row(modifier = Modifier.fillMaxWidth()) {
                                Column(
                                    modifier = Modifier.weight(1f).clip(RoundedCornerShape(10.dp)).background(SurfaceCard)
                                        .padding(10.dp)
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text("Tín hiệu RSSI", fontSize = 11.sp, color = Outline, modifier = Modifier.weight(1f))
                                        Text("📶", fontSize = 12.sp, color = Outline)
                                    }
                                    Spacer(Modifier.height(2.dp))
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(
                                            target.signal.substringBefore(" ("), fontSize = 15.sp,
                                            fontWeight = FontWeight.SemiBold, color = OnSurface
                                        )
                                        Spacer(Modifier.width(6.dp))
                                        Box(
                                            modifier = Modifier.clip(RoundedCornerShape(4.dp)).background(GreenSoft)
                                                .padding(horizontal = 6.dp, vertical = 2.dp)
                                        ) { Text(target.signalLevel, fontSize = 10.sp, color = OnGreenSoft, fontWeight = FontWeight.Medium) }
                                    }
                                }
                                Spacer(Modifier.width(8.dp))
                                Column(
                                    modifier = Modifier.weight(1f).clip(RoundedCornerShape(10.dp)).background(SurfaceCard)
                                        .padding(10.dp)
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text("Tỷ số SNR", fontSize = 11.sp, color = Outline, modifier = Modifier.weight(1f))
                                        Text("📡", fontSize = 12.sp, color = Outline)
                                    }
                                    Spacer(Modifier.height(2.dp))
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(
                                            target.snr, fontSize = 15.sp,
                                            fontWeight = FontWeight.SemiBold, color = OnSurface
                                        )
                                        Spacer(Modifier.width(6.dp))
                                        Box(
                                            modifier = Modifier.clip(RoundedCornerShape(4.dp)).background(Container)
                                                .padding(horizontal = 6.dp, vertical = 2.dp)
                                        ) { Text("Ổn định", fontSize = 10.sp, color = OnVariant, fontWeight = FontWeight.Medium) }
                                    }
                                }
                            }
                        }
                        Spacer(Modifier.height(16.dp))
                        Row(modifier = Modifier.fillMaxWidth()) {
                            Button(
                                onClick = { rejectTarget = null },
                                modifier = Modifier.weight(1f).height(44.dp),
                                shape = RoundedCornerShape(10.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = SurfaceCard, contentColor = OnVariant),
                                border = androidx.compose.foundation.BorderStroke(1.dp, Outline.copy(alpha = 0.4f))
                            ) { Text("Hủy bỏ", fontSize = 13.sp) }
                            Spacer(Modifier.width(8.dp))
                            Button(
                                onClick = {
                                    val code = target.code
                                    rejectTarget = null
                                    rejectOne(code)
                                },
                                modifier = Modifier.weight(1f).height(44.dp),
                                shape = RoundedCornerShape(10.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = Error, contentColor = OnError)
                            ) { Text("⊘ Từ chối", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
                        }
                        Spacer(Modifier.height(8.dp))
                    }
                }
            }
        }

    }
}

private data class TempPoint(val label: String, val value: Float)

private fun buildTempSeries(grain: Int, range: String): List<TempPoint> {
    // grain: 0 Thang, 1 Ngay, 2 Gio, 3 Tuy bien. Mac dinh Gio 11:00-12:00, dinh 86.8°C luc 11:30.
    return when (grain) {
        0 -> {
            // 30 ngay, spike vao ngay 04
            (1..30).map { d ->
                val base = 72.6f + 0.7f * sin(d * 0.6f).toFloat() + (d % 3) * 0.15f
                val spike = 14.2f * exp(-((d - 4) * (d - 4)) / (2f * 1.1f * 1.1f))
                val v = base + spike
                TempPoint(if (d < 10) "0$d" else "$d", v)
            }
        }
        1 -> {
            // 24 gio trong ngay, spike luc 11:30 -> nam giua 11:00 va 12:00
            (0..23).map { h ->
                val base = 72.6f + 0.7f * sin(h * 0.5f).toFloat() + (h % 3) * 0.15f
                val spike = 14.2f * exp(-((h - 11.5f) * (h - 11.5f)) / (2f * 0.9f * 0.9f))
                val v = base + spike
                TempPoint("%02d:00".format(h), v)
            }
        }
        else -> {
            // Gio / Tuy bien: 61 diem moi phut trong khoang range (mac dinh 11:00-12:00)
            val startHour = range.substringBefore(":").trim().toIntOrNull() ?: 11
            val center = 30 // phut thu 30 = :30
            (0..60).map { m ->
                val hh = startHour + (m / 60)
                val mm = m % 60
                val base = 72.6f + 0.7f * sin(m * 0.45f).toFloat() + (m % 4) * 0.12f
                val spike = 13.4f * exp(-((m - center) * (m - center)) / (2f * 1.5f * 1.5f))
                val v = base + spike
                TempPoint("%02d:%02d".format(hh, mm), v)
            }
        }
    }
}

@Composable
private fun NodeDetailScreen(
    node: ConnectedNode,
    onBack: () -> Unit,
    onLogout: () -> Unit,
    onTabSelect: (Int) -> Unit
) {
    BackHandler { onBack() }
    var grain by rememberSaveable { mutableStateOf(2) } // 0 Thang, 1 Ngay, 2 Gio, 3 Tuy bien
    var dateText by rememberSaveable { mutableStateOf("04/11/2026") }
    var rangeText by rememberSaveable { mutableStateOf("11:00 - 12:00") }
    var rangeExpanded by rememberSaveable { mutableStateOf(false) }
    var applying by rememberSaveable { mutableStateOf(false) }
    var refreshing by rememberSaveable { mutableStateOf(false) }
    var exporting by rememberSaveable { mutableStateOf(false) }
    var selectedIdx by remember { mutableStateOf(30) }
    var demoMsg by rememberSaveable { mutableStateOf("") }
    var infoOpen by rememberSaveable { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val grains = listOf("Tháng", "Ngày", "Giờ", "Tùy biến")
    val ranges = listOf("11:00 - 12:00", "08:00 - 09:00", "13:00 - 14:00", "09:00 - 11:00")

    var points by remember(grain, rangeText) { mutableStateOf(buildTempSeries(grain, rangeText.substringBefore("-").trim())) }
    val threshold = 80f
    val above = points.filter { it.value > threshold }
    // Dem so doan lien tuc vuot nguong = so su kien
    var events = 0
    var inEvent = false
    points.forEach { p ->
        if (p.value > threshold && !inEvent) { events++; inEvent = true }
        if (p.value <= threshold) inEvent = false
    }
    if (events == 0 && above.isNotEmpty()) events = 1
    val durationSec = above.size * 30
    val avgOver = if (above.isNotEmpty()) above.map { it.value }.average().toFloat() else 0f

    fun flash(msg: String) {
        demoMsg = msg
        scope.launch {
            delay(2200)
            demoMsg = ""
        }
    }

    fun doApply() {
        if (applying) return
        applying = true
        scope.launch {
            delay(700)
            points = buildTempSeries(grain, rangeText.substringBefore("-").trim())
            // chon dinh vuot nguong lam diem tooltip mac dinh
            val idx = points.indices.maxByOrNull { points[it].value } ?: 0
            selectedIdx = idx
            applying = false
            flash("Demo: Đã áp dụng lọc ${grains[grain]} • $dateText • $rangeText")
        }
    }

    fun doRefresh() {
        if (refreshing) return
        refreshing = true
        scope.launch {
            delay(800)
            points = buildTempSeries(grain, rangeText.substringBefore("-").trim())
            selectedIdx = points.indices.maxByOrNull { points[it].value } ?: 0
            refreshing = false
            flash("Demo: Đã làm mới dữ liệu Node")
        }
    }

    val displayCode = node.code.ifEmpty { "NODE-N-012" }
    val isOff = node.status == "Mất kết nối"
    val areaShort = when {
        node.location.contains("Khu A") -> "Khu vực A"
        node.location.contains("Khu B") -> "Khu vực B"
        node.location.contains("Khu C") -> "Khu vực C"
        else -> "Khu vực A"
    }

    Column(modifier = Modifier.fillMaxSize().background(Bg)) {
        AppHeader(onProfileClick = onLogout)
        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
        ) {
            // Breadcrumb + actions
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                Row(
                    modifier = Modifier.weight(1f).clickable { onBack() },
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("‹", fontSize = 22.sp, color = Primary, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.width(4.dp))
                    Text("Quản lý Node", fontSize = 14.sp, color = Primary, fontWeight = FontWeight.SemiBold)
                }
                Box(
                    modifier = Modifier.size(36.dp).clip(CircleShape).background(SurfaceCard)
                        .clickable { doRefresh() },
                    contentAlignment = Alignment.Center
                ) {
                    if (refreshing) CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = Primary)
                    else Text("⟳", fontSize = 18.sp, color = OnVariant)
                }
                Spacer(Modifier.width(8.dp))
                Box(
                    modifier = Modifier.size(36.dp).clip(CircleShape).background(SurfaceCard)
                        .clickable { infoOpen = true },
                    contentAlignment = Alignment.Center
                ) { Text("ⓘ", fontSize = 16.sp, color = OnVariant) }
            }
            Spacer(Modifier.height(4.dp))
            Text("Node ${displayCode.removePrefix("NODE-")}", fontSize = 12.sp, color = OnVariant)

            Spacer(Modifier.height(8.dp))
            // Device identity card
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                    verticalAlignment = Alignment.Top
                ) {
                    Box(
                        modifier = Modifier.size(40.dp).clip(RoundedCornerShape(10.dp)).background(Container),
                        contentAlignment = Alignment.Center
                    ) { Text("▦", fontSize = 20.sp, color = Primary) }
                    Spacer(Modifier.width(10.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Node ${displayCode.removePrefix("NODE-")}", fontWeight = FontWeight.Bold, fontSize = 20.sp, color = OnSurface)
                        Spacer(Modifier.height(2.dp))
                        Text(
                            "Khu vực: $areaShort",
                            fontSize = 12.sp, color = OnVariant
                        )
                        Spacer(Modifier.height(2.dp))
                        Text(node.name, fontSize = 12.sp, color = OnVariant)
                    }
                    Column(horizontalAlignment = Alignment.End) {
                        Box(
                            modifier = Modifier.clip(RoundedCornerShape(50)).background(if (isOff) ErrorContainer else PrimaryFixedBright)
                                .padding(horizontal = 10.dp, vertical = 4.dp)
                        ) {
                            Text(
                                if (isOff) "Mất kết nối" else "Đã kết nối",
                                fontSize = 11.sp,
                                color = if (isOff) Error else Primary,
                                fontWeight = FontWeight.Medium
                            )
                        }
                        Spacer(Modifier.height(6.dp))
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(6.dp).clip(CircleShape).background(if (isOff) Error else Green))
                            Spacer(Modifier.width(4.dp))
                            Text(
                                if (isOff) "Ngoại tuyến" else "Đang hoạt động",
                                fontSize = 11.sp, color = OnVariant, fontWeight = FontWeight.Medium
                            )
                        }
                    }
                }
            }

            Spacer(Modifier.height(12.dp))
            // 3 KPI cards
            Row(modifier = Modifier.fillMaxWidth()) {
                Card(
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                    elevation = CardDefaults.cardElevation(2.dp)
                ) {
                    Column(Modifier.padding(10.dp)) {
                        Text("⚠ Số sự kiện", fontSize = 11.sp, color = OnVariant)
                        Spacer(Modifier.height(6.dp))
                        Text("$events lần", fontWeight = FontWeight.Bold, fontSize = 18.sp, color = OnSurface)
                        Text("11:00 - 12:00", fontSize = 10.sp, color = OnVariant)
                    }
                }
                Spacer(Modifier.width(8.dp))
                Card(
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                    elevation = CardDefaults.cardElevation(2.dp)
                ) {
                    Column(Modifier.padding(10.dp)) {
                        Text("⏱ Thời gian lỗi", fontSize = 11.sp, color = OnVariant)
                        Spacer(Modifier.height(6.dp))
                        Text("$durationSec giây", fontWeight = FontWeight.Bold, fontSize = 18.sp, color = OnSurface)
                        Text("Tích lũy mẫu", fontSize = 10.sp, color = OnVariant)
                    }
                }
                Spacer(Modifier.width(8.dp))
                Card(
                    modifier = Modifier.weight(1f),
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(containerColor = ErrorContainer.copy(alpha = 0.4f)),
                    elevation = CardDefaults.cardElevation(2.dp)
                ) {
                    Column(Modifier.padding(10.dp)) {
                        Text("🌡 TB vượt", fontSize = 11.sp, color = Error, fontWeight = FontWeight.Medium)
                        Spacer(Modifier.height(6.dp))
                        Text(
                            if (above.isNotEmpty()) String.format(Locale.US, "%.1f °C", avgOver).replace(".", ",") else "—",
                            fontWeight = FontWeight.Bold, fontSize = 18.sp, color = Error
                        )
                        Text("> 80,0 °C (Ngưỡng)", fontSize = 10.sp, color = Error)
                    }
                }
            }

            Spacer(Modifier.height(12.dp))
            // Chart section
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Column(Modifier.fillMaxWidth().padding(12.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(6.dp).clip(RoundedCornerShape(50)).background(WarningOrange))
                        Spacer(Modifier.width(6.dp))
                        Text("Dữ liệu vượt ngưỡng", fontWeight = FontWeight.SemiBold, fontSize = 15.sp, color = OnSurface, modifier = Modifier.weight(1f))
                        Box(
                            modifier = Modifier.clip(RoundedCornerShape(50)).background(ErrorContainer)
                                .padding(horizontal = 8.dp, vertical = 4.dp)
                        ) { Text("Fault Event Only", fontSize = 10.sp, color = Error, fontWeight = FontWeight.Medium) }
                    }
                    Spacer(Modifier.height(10.dp))
                    // Grain tabs
                    Row(
                        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(CardLow)
                            .padding(4.dp)
                    ) {
                        grains.forEachIndexed { idx, g ->
                            Box(
                                modifier = Modifier.weight(1f).clip(RoundedCornerShape(8.dp))
                                    .background(if (grain == idx) SegmentSelected else Color.Transparent)
                                    .clickable { grain = idx; selectedIdx = 0 }
                                    .padding(vertical = 8.dp),
                                contentAlignment = Alignment.Center
                            ) {
                                Text(
                                    g, fontSize = 13.sp,
                                    color = if (grain == idx) Primary else OnVariant,
                                    fontWeight = if (grain == idx) FontWeight.SemiBold else FontWeight.Normal
                                )
                            }
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    // Date + range pickers
                    Row(modifier = Modifier.fillMaxWidth()) {
                        Box(
                            modifier = Modifier.weight(1f).clip(RoundedCornerShape(10.dp)).background(CardLow)
                                .clickable { flash("Demo: Chọn ngày • $dateText") }
                                .padding(horizontal = 10.dp, vertical = 10.dp)
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("📅", fontSize = 14.sp)
                                Spacer(Modifier.width(6.dp))
                                Text(dateText, fontSize = 13.sp, color = OnSurface, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
                                Text("▾", fontSize = 14.sp, color = OnVariant)
                            }
                        }
                        Spacer(Modifier.width(8.dp))
                        Box {
                            Box(
                                modifier = Modifier.clip(RoundedCornerShape(10.dp)).background(CardLow)
                                    .clickable { rangeExpanded = true }
                                    .padding(horizontal = 10.dp, vertical = 10.dp)
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text("🕐", fontSize = 14.sp)
                                    Spacer(Modifier.width(6.dp))
                                    Text(rangeText, fontSize = 13.sp, color = OnSurface, fontWeight = FontWeight.Medium)
                                    Text(" ▾", fontSize = 14.sp, color = OnVariant)
                                }
                            }
                            DropdownMenu(expanded = rangeExpanded, onDismissRequest = { rangeExpanded = false }) {
                                ranges.forEach {
                                    DropdownMenuItem(
                                        text = { Text(it, fontSize = 13.sp) },
                                        onClick = { rangeText = it; rangeExpanded = false }
                                    )
                                }
                            }
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    Row(modifier = Modifier.fillMaxWidth()) {
                        Button(
                            onClick = { doApply() },
                            modifier = Modifier.weight(1f).height(44.dp),
                            shape = RoundedCornerShape(10.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = Primary, contentColor = OnPrimary)
                        ) {
                            if (applying) {
                                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = OnPrimaryContainer)
                                Spacer(Modifier.width(6.dp))
                            }
                            Text("Áp dụng lọc", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        }
                        Spacer(Modifier.width(8.dp))
                        Button(
                            onClick = {
                                if (exporting) return@Button
                                exporting = true
                                scope.launch {
                                    delay(900)
                                    exporting = false
                                    flash("Demo: Đã xuất dữ liệu CSV (${points.size} mẫu)")
                                }
                            },
                            modifier = Modifier.weight(1f).height(44.dp),
                            shape = RoundedCornerShape(10.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = CardLow, contentColor = OnSurface)
                        ) {
                            if (exporting) {
                                CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = Primary)
                                Spacer(Modifier.width(6.dp))
                            }
                            Text("⬇ Xuất dữ liệu", fontSize = 13.sp)
                        }
                    }
                    Spacer(Modifier.height(10.dp))
                    // Tooltip hien tai
                    val sel = points.getOrNull(selectedIdx)
                    if (sel != null) {
                        Row(
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp))
                                .background(Ink).padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Box(Modifier.size(8.dp).clip(CircleShape).background(if (sel.value > threshold) Error else Primary))
                            Spacer(Modifier.width(8.dp))
                            Text(
                                "${sel.label} • ${String.format(Locale.US, "%.1f°C", sel.value)}",
                                color = OnInk, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.weight(1f)
                            )
                            Text(
                                if (sel.value > threshold) "Vượt ngưỡng" else "Bình thường",
                                color = if (sel.value > threshold) TooltipAccent else TooltipNormal,
                                fontSize = 11.sp
                            )
                        }
                        Spacer(Modifier.height(8.dp))
                    }
                    // Hint keo ngang
                    Text(
                        "← Vuốt ngang để xem dữ liệu • Chạm điểm để xem chi tiết →",
                        fontSize = 11.sp, color = OnVariant, modifier = Modifier.fillMaxWidth(),
                        textAlign = TextAlign.Center
                    )
                    Spacer(Modifier.height(4.dp))
                    TempChartScrollable(
                        points = points,
                        threshold = threshold,
                        selectedIdx = selectedIdx,
                        onSelect = { selectedIdx = it }
                    )
                    Spacer(Modifier.height(6.dp))
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                        Box(Modifier.size(14.dp).background(Primary))
                        Spacer(Modifier.width(4.dp))
                        Text("Nhiệt độ", fontSize = 11.sp, color = OnVariant)
                        Spacer(Modifier.width(12.dp))
                        Box(Modifier.size(14.dp).background(Error))
                        Spacer(Modifier.width(4.dp))
                        Text("Vượt ngưỡng", fontSize = 11.sp, color = OnVariant)
                        Spacer(Modifier.weight(1f))
                        Text("Ngưỡng 80°C ---", fontSize = 11.sp, color = Error)
                    }
                }
            }

            if (demoMsg.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Box(
                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Ink)
                        .padding(12.dp)
                ) {
                    Text(demoMsg, color = OnInk, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
            }
            Spacer(Modifier.height(16.dp))
        }
        AppBottomNav(selectedTab = 2, onTabSelect = onTabSelect)

        if (infoOpen) {
            AlertDialog(
                onDismissRequest = { infoOpen = false },
                title = { Text(displayCode, fontWeight = FontWeight.Bold, fontSize = 16.sp) },
                text = {
                    Column {
                        Text("${node.name} • ${node.status}", fontSize = 13.sp, color = OnVariant)
                        Spacer(Modifier.height(8.dp))
                        NodeInfoRow("DevEUI", node.devEui)
                        Spacer(Modifier.height(4.dp))
                        NodeInfoRow("Vị trí", node.location)
                        Spacer(Modifier.height(4.dp))
                        NodeInfoRow("RSSI", node.rssi)
                        Spacer(Modifier.height(4.dp))
                        NodeInfoRow("SNR", node.snr)
                    }
                },
                confirmButton = {
                    TextButton(onClick = { infoOpen = false }) { Text("Đóng", color = Primary, fontWeight = FontWeight.Bold) }
                }
            )
        }
    }
}

@Composable
private fun TempChartScrollable(
    points: List<TempPoint>,
    threshold: Float,
    selectedIdx: Int,
    onSelect: (Int) -> Unit
) {
    val density = LocalDensity.current
    val measurer = rememberTextMeasurer()
    val scroll = rememberScrollState()
    val minV = 68f
    val maxV = 97f
    fun yFrac(v: Float) = ((maxV - v) / (maxV - minV)).coerceIn(0f, 1f)

    val plotH = 190.dp
    val xLabelH = 22.dp
    val yAxisW = 34.dp
    val gap = 44.dp
    val gapPx = with(density) { gap.toPx() }
    val chartW = gap * (points.size + 1)
    val yTicks = listOf(95f, 90f, 85f, threshold, 75f, 70f)

    // Tu dong cuon toi dinh khi doi du lieu
    LaunchedEffect(points) {
        val peak = points.indices.maxByOrNull { points[it].value } ?: 0
        val target = (peak * gapPx - with(density) { 140.dp.toPx() }).coerceAtLeast(0f)
        scroll.scrollTo(target.toInt())
    }

    Row(modifier = Modifier.fillMaxWidth()) {
        // Truc Y co dinh
        Box(
            modifier = Modifier.width(yAxisW).height(plotH + xLabelH)
        ) {
            Canvas(modifier = Modifier.matchParentSize()) {
                val plotPx = size.height - with(density) { xLabelH.toPx() }
                yTicks.forEach { tv ->
                    val y = yFrac(tv) * plotPx
                    drawLine(
                        color = if (tv == threshold) Error else Outline.copy(alpha = 0.35f),
                        start = Offset(size.width - 4f, y),
                        end = Offset(size.width, y),
                        strokeWidth = 2f
                    )
                }
            }
            Column(
                modifier = Modifier.width(yAxisW).height(plotH),
                verticalArrangement = Arrangement.SpaceBetween,
                horizontalAlignment = Alignment.End
            ) {
                yTicks.forEach { tv ->
                    Text(
                        if (tv == threshold) "80°C" else "${tv.toInt()}°",
                        fontSize = 9.sp,
                        color = if (tv == threshold) Error else Outline,
                        fontWeight = if (tv == threshold) FontWeight.Bold else FontWeight.Normal,
                        modifier = Modifier.padding(end = 4.dp)
                    )
                }
            }
        }
        // Vung do thi cuon ngang doc lap
        Box(
            modifier = Modifier.weight(1f).horizontalScroll(scroll)
                .clip(RoundedCornerShape(8.dp)).background(CardLow.copy(alpha = 0.45f))
        ) {
            Canvas(
                modifier = Modifier.width(chartW).height(plotH + xLabelH)
                    .pointerInput(points) {
                        detectTapGestures { off ->
                            val idx = ((off.x / gapPx) - 0.5f).toInt().coerceIn(0, points.size - 1)
                            onSelect(idx)
                        }
                    }
            ) {
                val wPx = size.width
                val plotPx = size.height - with(density) { xLabelH.toPx() }
                fun xAt(i: Int) = gapPx * (i + 0.5f)
                fun yAt(v: Float) = yFrac(v) * plotPx

                // Luoi ngang + vung do vuot nguong
                yTicks.forEach { tv ->
                    val y = yAt(tv)
                    if (tv == threshold) {
                        val dash = PathEffect.dashPathEffect(floatArrayOf(8f, 6f), 0f)
                        drawLine(
                            color = Error, start = Offset(0f, y), end = Offset(wPx, y),
                            strokeWidth = 3f, pathEffect = dash
                        )
                    } else {
                        val dash = PathEffect.dashPathEffect(floatArrayOf(4f, 4f), 0f)
                        drawLine(
                            color = Outline.copy(alpha = 0.3f),
                            start = Offset(0f, y), end = Offset(wPx, y),
                            strokeWidth = 1.5f, pathEffect = dash
                        )
                    }
                }
                // Nen do duoi doan vuot nguong
                val overPath = Path()
                var started = false
                points.forEachIndexed { i, p ->
                    if (p.value > threshold) {
                        val x = xAt(i); val y = yAt(p.value)
                        if (!started) { overPath.moveTo(x, yAt(threshold)); overPath.lineTo(x, y); started = true }
                        else overPath.lineTo(x, y)
                    } else if (started) {
                        val x = xAt(i)
                        overPath.lineTo(x, yAt(threshold))
                        started = false
                    }
                }
                if (started) overPath.lineTo(xAt(points.size - 1), yAt(threshold))
                if (!overPath.isEmpty) {
                    overPath.lineTo(xAt(points.size - 1.coerceAtMost(points.size - 1)), yAt(threshold))
                    drawPath(overPath, color = Error.copy(alpha = 0.16f))
                }

                // Duong nhiet do: xanh + do cho doan vuot
                val bluePath = Path()
                val redPath = Path()
                points.forEachIndexed { i, p ->
                    val x = xAt(i); val y = yAt(p.value)
                    if (i == 0) { bluePath.moveTo(x, y); redPath.moveTo(x, y) }
                    else {
                        bluePath.lineTo(x, y)
                        redPath.moveTo(xAt(i - 1), yAt(points[i - 1].value))
                        redPath.lineTo(x, y)
                    }
                }
                drawPath(bluePath, color = ChartOnPrimary, style = Stroke(width = 4f))
                // Ve lai doan vuot nguong bang do
                points.forEachIndexed { i, p ->
                    if (i == 0) return@forEachIndexed
                    val prev = points[i - 1]
                    if (p.value > threshold || prev.value > threshold) {
                        drawLine(
                            color = Error,
                            start = Offset(xAt(i - 1), yAt(prev.value)),
                            end = Offset(xAt(i), yAt(p.value)),
                            strokeWidth = 5f
                        )
                    }
                }
                // Diem lay mau
                points.forEachIndexed { i, p ->
                    val x = xAt(i); val y = yAt(p.value)
                    val isSel = i == selectedIdx
                    if (p.value > threshold) {
                        drawCircle(color = SurfaceCard, radius = if (isSel) 9f else 7f, center = Offset(x, y))
                        drawCircle(color = Error, radius = if (isSel) 7f else 5f, center = Offset(x, y))
                    } else if (i % 5 == 0 || isSel) {
                        drawCircle(color = ChartOnPrimary, radius = if (isSel) 6f else 3.5f, center = Offset(x, y))
                    }
                }
                // Crosshair tai diem chon
                if (selectedIdx in points.indices) {
                    val sx = xAt(selectedIdx)
                    val dash = PathEffect.dashPathEffect(floatArrayOf(6f, 5f), 0f)
                    drawLine(
                        color = Error.copy(alpha = 0.7f),
                        start = Offset(sx, 0f), end = Offset(sx, plotPx),
                        strokeWidth = 2f, pathEffect = dash
                    )
                }
                // Nhan truc X
                val step = when {
                    points.size > 50 -> 10
                    points.size > 24 -> 4
                    else -> 2
                }
                points.forEachIndexed { i, p ->
                    if (i % step == 0 || i == points.size - 1 || i == selectedIdx) {
                        val isPeak = p.value == (points.maxByOrNull { it.value }?.value)
                        drawText(
                            measurer,
                            text = p.label,
                            topLeft = Offset(xAt(i) - 24f, plotPx + 4f),
                            style = TextStyle(
                                fontSize = 9.sp,
                                color = if (p.value > threshold) Error else OnVariant,
                                fontWeight = if (i == selectedIdx || isPeak) FontWeight.Bold else FontWeight.Normal
                            )
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ConnFilterChip(
    label: String,
    count: String,
    active: Boolean,
    dot: Color? = null,
    icon: String? = null,
    onClick: () -> Unit
) {
    Row(
        modifier = Modifier.clip(RoundedCornerShape(50))
            .background(if (active) Primary else SurfaceHigh)
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (dot != null) {
            Box(Modifier.size(8.dp).clip(CircleShape).background(if (active) OnPrimary else dot))
            Spacer(Modifier.width(6.dp))
        }
        if (icon != null) {
            Text(icon, fontSize = 13.sp, color = if (active) OnPrimary else if (label == "Mất kết nối") Error else Tertiary)
            Spacer(Modifier.width(4.dp))
        }
        Text(label, fontSize = 13.sp, color = if (active) OnPrimary else OnSurface, fontWeight = FontWeight.Medium)
        Spacer(Modifier.width(6.dp))
        Text(count, fontSize = 11.sp, color = if (active) OnPrimary.copy(alpha = 0.9f) else OnVariant)
    }
}

@Composable
private fun ConnectedNodeCard(
    node: ConnectedNode,
    onDetail: () -> Unit
) {
    val isWarn = node.status.startsWith("Cảnh báo")
    val isOff = node.status == "Mất kết nối"
    val accent = when {
        isOff -> Error
        isWarn -> TertiaryContainer
        else -> Color.Transparent
    }
    val iconBg = when {
        isOff -> ErrorContainer
        isWarn -> TertiaryFixed
        else -> Container
    }
    val iconColor = when {
        isOff -> Error
        isWarn -> Tertiary
        else -> Primary
    }
    val signalColor = when {
        isOff -> Outline
        isWarn -> PrimaryContainer
        else -> Primary
    }
    val btnBg = when {
        isOff -> Error
        isWarn -> Tertiary
        else -> Container
    }
    val btnFg = when {
        isOff || isWarn -> OnError
        else -> Primary
    }
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = SurfaceCard),
        elevation = CardDefaults.cardElevation(2.dp)
    ) {
        Box(modifier = Modifier.fillMaxWidth()) {
            if (isWarn || isOff) {
                Box(
                    modifier = Modifier.width(4.dp).fillMaxHeight()
                        .background(accent)
                        .align(Alignment.CenterStart)
                )
            }
            Column(
                modifier = Modifier.fillMaxWidth()
                    .padding(start = if (isWarn || isOff) 16.dp else 14.dp, end = 14.dp, top = 14.dp, bottom = 10.dp)
            ) {
                Row(verticalAlignment = Alignment.Top, modifier = Modifier.fillMaxWidth()) {
                    Box(
                        modifier = Modifier.size(36.dp).clip(RoundedCornerShape(8.dp)).background(iconBg),
                        contentAlignment = Alignment.Center
                    ) { Text(node.icon, fontSize = 20.sp, color = iconColor) }
                    Spacer(Modifier.width(10.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(node.code, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, color = OnSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Spacer(Modifier.height(4.dp))
                        Box(
                            modifier = Modifier.clip(RoundedCornerShape(4.dp)).background(SurfaceHigh)
                                .padding(horizontal = 6.dp, vertical = 2.dp)
                        ) { Text(node.name.uppercase(), fontSize = 10.sp, color = OnVariant, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                    }
                    Spacer(Modifier.width(6.dp))
                    val (pillBg, pillFg, dotC) = when {
                        isOff -> Triple(ErrorContainer, OnErrorContainer, Error)
                        isWarn -> Triple(TertiaryFixed, OnTertiaryFixed, Tertiary)
                        else -> Triple(CardLow, Primary, Primary)
                    }
                    Row(
                        modifier = Modifier.clip(RoundedCornerShape(50)).background(pillBg)
                            .padding(horizontal = 8.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        if (!isWarn && !isOff) {
                            Box(Modifier.size(6.dp).clip(CircleShape).background(dotC))
                            Spacer(Modifier.width(4.dp))
                        } else {
                            Text(if (isOff) "✕" else "⚠", fontSize = 11.sp, color = pillFg)
                            Spacer(Modifier.width(3.dp))
                        }
                        Text(node.status, fontSize = 12.sp, color = pillFg, fontWeight = FontWeight.Medium, maxLines = 1)
                    }
                }
                Spacer(Modifier.height(4.dp))
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Text("📶", fontSize = 16.sp, color = signalColor)
                    Spacer(Modifier.width(6.dp))
                    Text(
                        "RSSI: ${node.rssi} • SNR ${node.snr}",
                        modifier = Modifier.weight(1f),
                        fontSize = 12.sp, color = OnVariant,
                        maxLines = 1, overflow = TextOverflow.Ellipsis
                    )
                    Text(node.ago, fontSize = 11.sp, color = Outline)
                }
                Spacer(Modifier.height(10.dp))
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    Text("📍", fontSize = 14.sp, color = Outline)
                    Spacer(Modifier.width(4.dp))
                    Text(
                        node.location,
                        modifier = Modifier.weight(1f),
                        fontSize = 11.sp, color = OnVariant,
                        maxLines = 1, overflow = TextOverflow.Ellipsis
                    )
                    Spacer(Modifier.width(8.dp))
                    Box(
                        modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(btnBg)
                            .clickable(onClick = onDetail)
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("Chi tiết", fontSize = 12.sp, color = btnFg, fontWeight = FontWeight.Medium)
                            Spacer(Modifier.width(2.dp))
                            Text("›", fontSize = 14.sp, color = btnFg)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun NodeTab(
    modifier: Modifier,
    label: String,
    count: String,
    active: Boolean,
    highlight: Boolean = false,
    icon: String = "◉",
    onClick: () -> Unit
) {
    Row(
        modifier = modifier.clip(RoundedCornerShape(8.dp))
            .background(if (active) SegmentSelected else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            icon, fontSize = 16.sp,
            color = if (active) Primary else OnVariant
        )
        Spacer(Modifier.width(4.dp))
        Text(
            label, fontSize = 13.sp,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
            color = if (active) Primary else OnVariant
        )
        Spacer(Modifier.width(6.dp))
        Box(
            modifier = Modifier.clip(RoundedCornerShape(50))
                .background(if (highlight) TertiaryFixed else PrimaryFixedBright)
                .padding(horizontal = 8.dp, vertical = 2.dp)
        ) {
            Text(count, fontSize = 11.sp, color = if (highlight) OnTertiaryFixed else OnPrimaryFixed, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
private fun NodeRequestCard(
    req: NodeJoinRequest,
    onApprove: () -> Unit,
    onReject: () -> Unit
) {
    val isOtaa = req.status == "Xác thực OTAA"
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = SurfaceCard),
        elevation = CardDefaults.cardElevation(2.dp)
    ) {
        Column(Modifier.fillMaxWidth().padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Text(req.code, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, color = OnSurface, modifier = Modifier.weight(1f))
                if (req.signalLevel == "Yếu") {
                    // no "Mới" badge for weak one? keep parity: show badge except JOIN-094
                }
                if (req.code != "NODE-JOIN-094") {
                    Box(
                        modifier = Modifier.clip(RoundedCornerShape(50)).background(TertiaryFixed)
                            .padding(horizontal = 8.dp, vertical = 2.dp)
                    ) { Text("Mới", color = WarningOrange, fontSize = 11.sp, fontWeight = FontWeight.Medium) }
                    Spacer(Modifier.width(6.dp))
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(6.dp).clip(CircleShape).background(if (isOtaa) Primary else WarningOrange))
                    Spacer(Modifier.width(4.dp))
                    Text(req.status, fontSize = 11.sp, color = if (isOtaa) Primary else WarningOrange, fontWeight = FontWeight.Medium)
                }
            }
            Spacer(Modifier.height(8.dp))
            Column(
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(CardLow)
                    .padding(10.dp)
            ) {
                NodeInfoRow("DevEUI", req.devEui)
                Spacer(Modifier.height(4.dp))
                NodeInfoRow("Gateway tiếp nhận", req.gateway)
                Spacer(Modifier.height(4.dp))
                NodeInfoRow("Thời gian nhận", req.time)
            }
            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Text("Tín hiệu / SNR", fontSize = 12.sp, color = OnVariant, modifier = Modifier.weight(1f))
                val sigColor = when (req.signalLevel) {
                    "Yếu" -> WarningOrange
                    "Khá" -> PrimaryDark
                    else -> Primary
                }
                Text("📶 ${req.signal} | SNR: ${req.snr}", fontSize = 12.sp, color = sigColor, fontWeight = FontWeight.Medium)
            }
            Spacer(Modifier.height(10.dp))
            Row(modifier = Modifier.fillMaxWidth()) {
                Button(
                    onClick = onReject,
                    modifier = Modifier.weight(1f).height(44.dp),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Container, contentColor = OnVariant)
                ) { Text("✕ Từ chối", fontSize = 13.sp) }
                Spacer(Modifier.width(8.dp))
                Button(
                    onClick = onApprove,
                    modifier = Modifier.weight(1f).height(44.dp),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Primary, contentColor = OnPrimary)
                ) { Text("✓ Chấp thuận", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

@Composable
private fun NodeInfoRow(label: String, value: String) {
    Row(modifier = Modifier.fillMaxWidth()) {
        Text(label, fontSize = 12.sp, color = OnVariant)
        Spacer(Modifier.weight(1f))
        Spacer(Modifier.width(8.dp))
        Text(value, fontSize = 12.sp, color = OnSurface, fontWeight = FontWeight.Medium, textAlign = TextAlign.End, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun GatewayKpi(
    modifier: Modifier,
    dot: Color? = null,
    icon: String? = null,
    label: String,
    value: String,
    valueColor: Color = OnSurface,
    sub: String,
    subColor: Color
) {
    Column(
        modifier = modifier.clip(RoundedCornerShape(10.dp)).background(CardLow)
            .padding(vertical = 10.dp),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (dot != null) {
                Box(Modifier.size(6.dp).clip(CircleShape).background(dot))
                Spacer(Modifier.width(4.dp))
            }
            if (icon != null) {
                Text(icon, fontSize = 12.sp, color = Primary)
                Spacer(Modifier.width(4.dp))
            }
            Text(label, fontSize = 12.sp, color = OnVariant)
        }
        Spacer(Modifier.height(4.dp))
        Text(value, fontWeight = FontWeight.Bold, fontSize = 16.sp, color = valueColor)
        Text(sub, fontSize = 10.sp, color = subColor, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun GatewayFilterChip(label: String, dot: Color? = null, active: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier.clip(RoundedCornerShape(50))
            .background(if (active) Primary else SurfaceCard)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        if (dot != null) {
            Box(Modifier.size(8.dp).clip(CircleShape).background(dot))
            Spacer(Modifier.width(6.dp))
        }
        Text(label, fontSize = 13.sp, color = if (active) OnPrimary else OnSurface, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun GatewayCard(gateway: Gateway, onClick: () -> Unit) {
    Card(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick),
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = SurfaceCard),
        elevation = CardDefaults.cardElevation(2.dp)
    ) {
        Box(modifier = Modifier.fillMaxWidth()) {
            if (gateway.warning) {
                Box(
                    modifier = Modifier.width(5.dp).height(120.dp)
                        .clip(RoundedCornerShape(topStart = 12.dp, bottomStart = 12.dp))
                        .background(Amber)
                        .align(Alignment.CenterStart)
                )
            }
            Column(Modifier.fillMaxWidth().padding(14.dp).padding(start = if (gateway.warning) 6.dp else 0.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(gateway.id, fontWeight = FontWeight.Bold, fontSize = 16.sp, color = OnSurface, modifier = Modifier.weight(1f))
                    Box(
                        modifier = Modifier.clip(RoundedCornerShape(50))
                            .background(if (gateway.warning) AmberSoft else GreenSoft)
                            .padding(horizontal = 10.dp, vertical = 4.dp)
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(
                                Modifier.size(6.dp).clip(CircleShape)
                                    .background(if (gateway.warning) AmberDark else GreenDark)
                            )
                            Spacer(Modifier.width(4.dp))
                            Text(
                                if (gateway.warning) "Chập chờn" else "Hoạt động",
                                fontSize = 11.sp,
                                color = if (gateway.warning) AmberDark else GreenDark,
                                fontWeight = if (gateway.warning) FontWeight.SemiBold else FontWeight.Medium
                            )
                        }
                    }
                }
                Spacer(Modifier.height(2.dp))
                Text(gateway.name, fontSize = 12.sp, color = OnVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .background(if (gateway.warning) AmberSoft.copy(alpha = 0.45f) else CardLow)
                        .padding(10.dp)
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Tần số phát", fontSize = 11.sp, color = OnVariant)
                        Text(gateway.freq, fontSize = 14.sp, color = OnSurface, fontWeight = FontWeight.Medium)
                    }
                    Column(horizontalAlignment = Alignment.End) {
                        Text("Node phụ trách", fontSize = 11.sp, color = OnVariant)
                        Text("${gateway.nodes} Nodes", fontSize = 14.sp, color = OnSurface, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
    }
}

@Composable
private fun GatewayDemoDialog(title: String, body: String, onDismiss: () -> Unit) {
    Box(
        modifier = Modifier.fillMaxSize().background(Scrim.copy(alpha = 0.4f))
            .clickable(onClick = onDismiss),
        contentAlignment = Alignment.Center
    ) {
        Card(
            modifier = Modifier.fillMaxWidth().padding(24.dp),
            shape = RoundedCornerShape(16.dp),
            colors = CardDefaults.cardColors(containerColor = SurfaceCard),
            elevation = CardDefaults.cardElevation(8.dp)
        ) {
            Column(Modifier.fillMaxWidth().padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(title, fontWeight = FontWeight.Bold, fontSize = 17.sp, color = OnSurface, textAlign = TextAlign.Center)
                Spacer(Modifier.height(8.dp))
                Text(body, fontSize = 13.sp, color = OnVariant, textAlign = TextAlign.Center)
                Spacer(Modifier.height(16.dp))
                Button(
                    onClick = onDismiss,
                    modifier = Modifier.fillMaxWidth().height(46.dp),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Primary, contentColor = OnPrimary)
                ) { Text("Đóng", fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}

private fun currentTime(): String {
    return try {
        SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
    } catch (_: Exception) { "14:32:05" }
}

@Composable
private fun KpiCard(
    modifier: Modifier,
    icon: String,
    title: String,
    line1label: String,
    line1value: String,
    line2label: String,
    line2value: String,
    line2color: Color,
    progress: Float,
    progressColor: Color,
    ratio: String,
    onClick: (() -> Unit)? = null
) {
    Card(
        modifier = modifier.then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier),
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = SurfaceCard),
        elevation = CardDefaults.cardElevation(2.dp)
    ) {
        Column(Modifier.fillMaxWidth().padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier.size(32.dp).clip(RoundedCornerShape(8.dp)).background(CardLow),
                    contentAlignment = Alignment.Center
                ) { Text(icon, fontSize = 18.sp) }
                Spacer(Modifier.weight(1f))
                Text("›", fontSize = 18.sp, color = OnVariant)
            }
            Spacer(Modifier.height(8.dp))
            Text(title, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, color = OnSurface)
            Spacer(Modifier.height(6.dp))
            KpiLine(label = line1label, value = line1value, valueColor = OnSurface)
            KpiLine(label = line2label, value = line2value, valueColor = line2color)
            Spacer(Modifier.height(10.dp))
            Box(
                modifier = Modifier.fillMaxWidth().height(6.dp)
                    .clip(RoundedCornerShape(50)).background(Container)
            ) {
                Box(
                    modifier = Modifier.fillMaxWidth(progress).height(6.dp)
                        .clip(RoundedCornerShape(50)).background(progressColor)
                )
            }
            Spacer(Modifier.height(4.dp))
            Text(
                ratio, modifier = Modifier.fillMaxWidth(),
                textAlign = TextAlign.End, fontSize = 10.sp, color = OnVariant, fontWeight = FontWeight.Medium
            )
        }
    }
}

@Composable
private fun KpiLine(label: String, value: String, valueColor: Color) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(label, fontSize = 12.sp, color = OnVariant, modifier = Modifier.weight(1f))
        Text(value, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = valueColor)
    }
}

@Composable
private fun IncidentMiniCard(modifier: Modifier, icon: String, label: String, value: String, valueColor: Color, onClick: () -> Unit) {
    Row(
        modifier = modifier.clip(RoundedCornerShape(10.dp)).background(Container)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(icon, fontSize = 18.sp)
        Spacer(Modifier.width(6.dp))
        Text(label, fontSize = 12.sp, color = OnSurface, modifier = Modifier.weight(1f))
        Text(value, fontWeight = FontWeight.Bold, fontSize = 16.sp, color = valueColor)
    }
}

@Composable
private fun BottomTab(icon: String, label: String, active: Boolean, onClick: () -> Unit) {
    val color = if (active) Primary else MutedGray
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onClick)
            .background(if (active) Container else Color.Transparent)
            .padding(horizontal = 12.dp, vertical = 6.dp)
    ) {
        Text(
            icon, fontSize = 22.sp, color = color,
            fontWeight = if (active) FontWeight.Bold else FontWeight.Normal
        )
        Spacer(Modifier.height(2.dp))
        Text(
            label, fontSize = 11.sp,
            color = color,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal
        )
    }
}

@Composable
private fun ManageMenuSheet(onDismiss: () -> Unit, onSelect: (String) -> Unit) {
    Box(
        modifier = Modifier.fillMaxSize().background(Scrim.copy(alpha = 0.4f))
            .clickable(onClick = onDismiss),
        contentAlignment = Alignment.BottomCenter
    ) {
        Card(
            modifier = Modifier.fillMaxWidth().navigationBarsPadding(),
            shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
            colors = CardDefaults.cardColors(containerColor = SurfaceCard),
            elevation = CardDefaults.cardElevation(8.dp)
        ) {
            Column(Modifier.fillMaxWidth().padding(20.dp)) {
                Box(
                    modifier = Modifier.width(40.dp).height(4.dp)
                        .clip(RoundedCornerShape(50)).background(Container)
                        .align(Alignment.CenterHorizontally)
                )
                Spacer(Modifier.height(12.dp))
                Text("Quản lý", fontWeight = FontWeight.Bold, fontSize = 17.sp, color = OnSurface)
                Text("Chọn chức năng quản lý", fontSize = 13.sp, color = OnVariant)
                Spacer(Modifier.height(12.dp))
                ManageMenuItem(icon = "⌁", iconBg = Container, title = "Gateway") { onSelect("gateway") }
                Spacer(Modifier.height(8.dp))
                ManageMenuItem(icon = "◎", iconBg = Container, title = "Node") { onSelect("node") }
                Spacer(Modifier.height(8.dp))
                ManageMenuItem(icon = "Ⓢ", iconBg = Container, title = "Người dùng") { onSelect("users") }
                Spacer(Modifier.height(8.dp))
            }
        }
    }
}

@Composable
private fun ManageMenuItem(icon: String, iconBg: Color, title: String, onClick: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(CardLow)
            .clickable(onClick = onClick).padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(iconBg),
            contentAlignment = Alignment.Center
        ) { Text(icon, fontSize = 22.sp, color = Primary, fontWeight = FontWeight.Bold) }
        Spacer(Modifier.width(12.dp))
        Text(
            title, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, color = OnSurface,
            modifier = Modifier.weight(1f)
        )
        Text("›", fontSize = 20.sp, color = OnVariant)
    }
}

@Composable
private fun UserScreen(
    onLogout: () -> Unit,
    onBack: () -> Unit,
    onTabSelect: (Int) -> Unit
) {
    var query by rememberSaveable { mutableStateOf("") }
    var role by rememberSaveable { mutableStateOf("Tất cả") }
    var status by rememberSaveable { mutableStateOf("Tất cả") }
    var roleExpanded by rememberSaveable { mutableStateOf(false) }
    var statusExpanded by rememberSaveable { mutableStateOf(false) }
    var showAdvanced by rememberSaveable { mutableStateOf(false) }
    var showAdd by rememberSaveable { mutableStateOf(false) }
    var detailUsername: String? by rememberSaveable { mutableStateOf(null) }
    var users by remember { mutableStateOf(DemoUsers) }
    var demoMsg by rememberSaveable { mutableStateOf("") }
    var addName by rememberSaveable { mutableStateOf("") }
    var addUsername by rememberSaveable { mutableStateOf("") }
    var addRole by rememberSaveable { mutableStateOf("Người dùng") }
    var addRoleExpanded by rememberSaveable { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val roles = listOf("Tất cả", "Quản trị viên", "Người dùng", "Người xem")
    val statuses = listOf("Tất cả", "Hoạt động", "Vô hiệu hóa")

    fun flash(msg: String) {
        demoMsg = msg
        scope.launch {
            delay(2200)
            demoMsg = ""
        }
    }

    val filtered = users.filter { u ->
        val q = query.trim().lowercase()
        val matchQ = q.isEmpty() || u.name.lowercase().contains(q) || u.username.lowercase().contains(q)
        val matchR = role == "Tất cả" || u.role == role
        val matchS = status == "Tất cả" || (if (u.active) "Hoạt động" else "Vô hiệu hóa") == status
        matchQ && matchR && matchS
    }

    if (detailUsername != null) {
        val selected = users.firstOrNull { it.username == detailUsername }
        if (selected == null) {
            detailUsername = null
        } else {
            UserDetailScreen(
                user = selected,
                onBack = { detailUsername = null },
                onLogout = onLogout,
                onTabSelect = onTabSelect,
                onUpdate = { updated ->
                    users = users.map { if (it.username == updated.username) updated else it }
                    flash("Demo: Đã cập nhật tài khoản @${updated.username}")
                },
                onToggleActive = { target ->
                    users = users.map {
                        if (it.username == target.username) it.copy(active = !it.active) else it
                    }
                    val nowActive = !target.active
                    flash(if (nowActive) "Demo: Đã kích hoạt @${target.username}" else "Demo: Đã vô hiệu hóa @${target.username}")
                },
                onRefresh = { flash("Demo: Đã làm mới thông tin @${selected.username}") }
            )
            return
        }
    }

    Column(modifier = Modifier.fillMaxSize().background(Bg)) {
        AppHeader(onProfileClick = onLogout)
        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp)
            ) {
                Text("Người dùng", fontWeight = FontWeight.Bold, fontSize = 22.sp, color = OnSurface)
                Spacer(Modifier.width(8.dp))
                Box(
                    modifier = Modifier.clip(RoundedCornerShape(50)).background(SurfaceHigh)
                        .padding(horizontal = 10.dp, vertical = 4.dp)
                ) { Text("${users.size} tài khoản", fontSize = 12.sp, color = OnVariant) }
                Spacer(Modifier.weight(1f))
                Button(
                    onClick = { showAdd = true },
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Primary, contentColor = OnPrimary)
                ) { Text("+ Thêm mới", fontSize = 13.sp, fontWeight = FontWeight.Medium) }
            }
            Spacer(Modifier.height(12.dp))
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                modifier = Modifier.fillMaxWidth(),
                placeholder = { Text("Tìm kiếm người dùng, tài khoản...", fontSize = 13.sp, color = Outline) },
                leadingIcon = { Text("🔍", fontSize = 16.sp) },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = SurfaceCard, unfocusedContainerColor = SurfaceCard,
                    focusedBorderColor = Primary, unfocusedBorderColor = Color.Transparent
                )
            )
            Spacer(Modifier.height(10.dp))
            Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
                Box {
                    Row(
                        modifier = Modifier.clip(RoundedCornerShape(50)).background(SurfaceHigh)
                            .clickable { roleExpanded = true }
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("Vai trò: $role", fontSize = 12.sp, color = OnSurface)
                        Text(" ▾", fontSize = 12.sp, color = OnVariant)
                    }
                    DropdownMenu(expanded = roleExpanded, onDismissRequest = { roleExpanded = false }) {
                        roles.forEach {
                            DropdownMenuItem(
                                text = { Text(it, fontSize = 13.sp) },
                                onClick = { role = it; roleExpanded = false }
                            )
                        }
                    }
                }
                Spacer(Modifier.width(8.dp))
                Box {
                    Row(
                        modifier = Modifier.clip(RoundedCornerShape(50)).background(SurfaceHigh)
                            .clickable { statusExpanded = true }
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("Trạng thái: $status", fontSize = 12.sp, color = OnSurface)
                        Text(" ▾", fontSize = 12.sp, color = OnVariant)
                    }
                    DropdownMenu(expanded = statusExpanded, onDismissRequest = { statusExpanded = false }) {
                        statuses.forEach {
                            DropdownMenuItem(
                                text = { Text(it, fontSize = 13.sp) },
                                onClick = { status = it; statusExpanded = false }
                            )
                        }
                    }
                }
                Spacer(Modifier.width(8.dp))
                Row(
                    modifier = Modifier.clip(RoundedCornerShape(50)).background(CardLow)
                        .clickable { showAdvanced = true }
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("⛛", fontSize = 13.sp, color = OnVariant)
                    Spacer(Modifier.width(4.dp))
                    Text("Lọc nâng cao", fontSize = 12.sp, color = OnVariant)
                }
            }
            if (role != "Tất cả" || status != "Tất cả") {
                Spacer(Modifier.height(6.dp))
                Text(
                    "Đang lọc: $role • $status  ✕",
                    fontSize = 12.sp, color = Primary,
                    modifier = Modifier.clickable { role = "Tất cả"; status = "Tất cả" }
                )
            }
            Spacer(Modifier.height(12.dp))
            if (filtered.isEmpty()) {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                    elevation = CardDefaults.cardElevation(2.dp)
                ) {
                    Text("Không tìm thấy người dùng phù hợp.", modifier = Modifier.padding(20.dp), fontSize = 13.sp, color = OnVariant, textAlign = TextAlign.Center)
                }
            } else {
                filtered.forEach { u ->
                    UserCard(user = u, onClick = { detailUsername = u.username })
                    Spacer(Modifier.height(10.dp))
                }
            }
            Spacer(Modifier.height(8.dp))
            Text(
                "Hiển thị ${filtered.size} / ${users.size} người dùng",
                modifier = Modifier.fillMaxWidth(),
                textAlign = TextAlign.Center, fontSize = 12.sp, color = Outline
            )
            if (demoMsg.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Box(
                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(Ink)
                        .padding(12.dp)
                ) { Text(demoMsg, color = OnInk, fontSize = 13.sp, fontWeight = FontWeight.Medium) }
            }
            Spacer(Modifier.height(16.dp))
        }
        AppBottomNav(selectedTab = 2, onTabSelect = onTabSelect)

        if (showAdvanced) {
            AlertDialog(
                onDismissRequest = { showAdvanced = false },
                title = { Text("Lọc nâng cao", fontWeight = FontWeight.Bold, fontSize = 16.sp) },
                text = {
                    Column {
                        Text("Vai trò", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                        Spacer(Modifier.height(4.dp))
                        Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                            roles.forEach {
                                val active = role == it
                                Box(
                                    modifier = Modifier.clip(RoundedCornerShape(50))
                                        .background(if (active) Primary else CardLow)
                                        .clickable { role = it }
                                        .padding(horizontal = 12.dp, vertical = 8.dp)
                                ) { Text(it, fontSize = 12.sp, color = if (active) OnPrimary else OnSurface) }
                                Spacer(Modifier.width(6.dp))
                            }
                        }
                        Spacer(Modifier.height(8.dp))
                        Text("Trạng thái", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                        Spacer(Modifier.height(4.dp))
                        Row {
                            statuses.forEach {
                                val active = status == it
                                Box(
                                    modifier = Modifier.clip(RoundedCornerShape(50))
                                        .background(if (active) Primary else CardLow)
                                        .clickable { status = it }
                                        .padding(horizontal = 12.dp, vertical = 8.dp)
                                ) { Text(it, fontSize = 12.sp, color = if (active) OnPrimary else OnSurface) }
                                Spacer(Modifier.width(6.dp))
                            }
                        }
                    }
                },
                confirmButton = {
                    TextButton(onClick = { showAdvanced = false }) { Text("Áp dụng", color = Primary, fontWeight = FontWeight.Bold) }
                },
                dismissButton = {
                    TextButton(onClick = { role = "Tất cả"; status = "Tất cả"; showAdvanced = false }) { Text("Đặt lại", color = OnVariant) }
                }
            )
        }

        if (showAdd) {
            AlertDialog(
                onDismissRequest = { showAdd = false },
                title = { Text("Thêm người dùng", fontWeight = FontWeight.Bold, fontSize = 16.sp) },
                text = {
                    Column {
                        OutlinedTextField(
                            value = addName, onValueChange = { addName = it },
                            label = { Text("Họ tên", fontSize = 12.sp) },
                            singleLine = true, modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(Modifier.height(8.dp))
                        OutlinedTextField(
                            value = addUsername, onValueChange = { addUsername = it },
                            label = { Text("Username", fontSize = 12.sp) },
                            singleLine = true, modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(Modifier.height(8.dp))
                        Box {
                            Box(
                                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(CardLow)
                                    .clickable { addRoleExpanded = true }
                                    .padding(horizontal = 12.dp, vertical = 12.dp)
                            ) {
                                Text(addRole, fontSize = 13.sp, color = OnSurface, modifier = Modifier.fillMaxWidth())
                            }
                            DropdownMenu(expanded = addRoleExpanded, onDismissRequest = { addRoleExpanded = false }) {
                                listOf("Quản trị viên", "Người dùng", "Người xem").forEach {
                                    DropdownMenuItem(
                                        text = { Text(it, fontSize = 13.sp) },
                                        onClick = { addRole = it; addRoleExpanded = false }
                                    )
                                }
                            }
                        }
                    }
                },
                confirmButton = {
                    TextButton(onClick = {
                        val name = addName.trim().ifEmpty { "Người dùng mới" }
                        val uname = addUsername.trim().ifEmpty { "user${users.size + 1}" }
                        users = users + AppUser(name, uname, addRole, true, "Vừa xong")
                        addName = ""
                        addUsername = ""
                        addRole = "Người dùng"
                        showAdd = false
                        flash("Demo: Đã tạo tài khoản $uname")
                    }) { Text("Thêm", color = Primary, fontWeight = FontWeight.Bold) }
                },
                dismissButton = {
                    TextButton(onClick = { showAdd = false }) { Text("Hủy", color = OnVariant) }
                }
            )
        }

        if (detailUsername != null) {
            return
        }
    }
}

@Composable
private fun UserDetailScreen(
    user: AppUser,
    onBack: () -> Unit,
    onLogout: () -> Unit,
    onTabSelect: (Int) -> Unit,
    onUpdate: (AppUser) -> Unit,
    onToggleActive: (AppUser) -> Unit,
    onRefresh: () -> Unit
) {
    BackHandler { onBack() }
    var showEdit by rememberSaveable { mutableStateOf(false) }
    var showRole by rememberSaveable { mutableStateOf(false) }
    var showPw by rememberSaveable { mutableStateOf(false) }
    var showDisable by rememberSaveable { mutableStateOf(false) }
    var editName by rememberSaveable(user.username) { mutableStateOf(user.name) }
    var editEmail by rememberSaveable(user.username) { mutableStateOf(user.email) }
    var editPhone by rememberSaveable(user.username) { mutableStateOf(user.phone) }
    var editDept by rememberSaveable(user.username) { mutableStateOf(user.dept) }
    var editDeptExpanded by rememberSaveable { mutableStateOf(false) }
    var editError by rememberSaveable { mutableStateOf("") }
    var savingEdit by rememberSaveable { mutableStateOf(false) }
    var pickedRole by rememberSaveable(user.username) { mutableStateOf(user.role) }
    var updatingRole by rememberSaveable { mutableStateOf(false) }
    var pwTab by rememberSaveable(user.username) { mutableStateOf(0) }
    var autoIdx by rememberSaveable(user.username) { mutableStateOf(0) }
    var manualPw by rememberSaveable(user.username) { mutableStateOf("") }
    var manualConfirm by rememberSaveable(user.username) { mutableStateOf("") }
    var manualShow by rememberSaveable { mutableStateOf(false) }
    var confirmShow by rememberSaveable { mutableStateOf(false) }
    var manualError by rememberSaveable { mutableStateOf("") }
    var confirmError by rememberSaveable { mutableStateOf("") }
    var mustChange by rememberSaveable(user.username) { mutableStateOf(true) }
    var sendMail by rememberSaveable(user.username) { mutableStateOf(true) }
    var resetting by rememberSaveable { mutableStateOf(false) }
    var copied by rememberSaveable { mutableStateOf(false) }
    var disabling by rememberSaveable { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val initials = user.name.split(" ").takeLast(2).mapNotNull { it.firstOrNull()?.toString() }.joinToString("").uppercase()
    val roleFull = when (user.role) {
        "Quản trị viên" -> "Quản trị viên (Admin)"
        "Người dùng" -> "Người dùng (Operator)"
        else -> "Người xem (Viewer)"
    }

    Column(modifier = Modifier.fillMaxSize().background(Bg)) {
        AppHeader(onProfileClick = onLogout)
        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.clickable { onBack() }
                ) {
                    Text("‹", fontSize = 20.sp, color = Primary, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.width(4.dp))
                    Text("Người dùng", fontSize = 14.sp, color = Primary, fontWeight = FontWeight.SemiBold)
                }
                Spacer(Modifier.weight(1f))
                Text("Chi tiết tài khoản", fontSize = 13.sp, color = OnVariant, fontWeight = FontWeight.Medium)
                Spacer(Modifier.width(8.dp))
                Box(
                    modifier = Modifier.size(32.dp).clip(CircleShape).background(Container)
                        .clickable { onRefresh() },
                    contentAlignment = Alignment.Center
                ) { Text("⟳", fontSize = 16.sp, color = OnVariant) }
            }
            Spacer(Modifier.height(8.dp))
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Box(contentAlignment = Alignment.BottomEnd) {
                        Box(
                            modifier = Modifier.size(80.dp).clip(CircleShape).background(PrimaryFixedBright),
                            contentAlignment = Alignment.Center
                        ) { Text(initials.ifEmpty { "U" }, fontSize = 24.sp, fontWeight = FontWeight.Bold, color = Primary) }
                        Box(
                            modifier = Modifier.size(20.dp).clip(CircleShape).background(SurfaceCard)
                                .padding(2.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Box(
                                modifier = Modifier.fillMaxSize().clip(CircleShape)
                                    .background(if (user.active) Green else Outline.copy(alpha = 0.4f))
                            )
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    Text(user.name, fontWeight = FontWeight.Bold, fontSize = 18.sp, color = OnSurface)
                    Text("@${user.username}", fontSize = 12.sp, color = OnVariant)
                    Spacer(Modifier.height(10.dp))
                    Row(horizontalArrangement = Arrangement.Center, modifier = Modifier.fillMaxWidth()) {
                        Box(
                            modifier = Modifier.clip(RoundedCornerShape(50)).background(SurfaceHigh)
                                .padding(horizontal = 10.dp, vertical = 5.dp)
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("✔", fontSize = 11.sp, color = Primary)
                                Spacer(Modifier.width(4.dp))
                                Text(user.role, fontSize = 12.sp, color = Primary, fontWeight = FontWeight.Medium)
                            }
                        }
                        Spacer(Modifier.width(8.dp))
                        Box(
                            modifier = Modifier.clip(RoundedCornerShape(50))
                                .background(if (user.active) GreenSoft else Container)
                                .padding(horizontal = 10.dp, vertical = 5.dp)
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(
                                    modifier = Modifier.size(6.dp).clip(CircleShape)
                                        .background(if (user.active) Green else Outline)
                                )
                                Spacer(Modifier.width(4.dp))
                                Text(
                                    if (user.active) "Hoạt động" else "Vô hiệu hóa",
                                    fontSize = 12.sp,
                                    color = if (user.active) GreenDark else OnVariant,
                                    fontWeight = FontWeight.Medium
                                )
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            Text(
                "HÀNH ĐỘNG NHANH", fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                color = OnVariant, modifier = Modifier.padding(start = 4.dp)
            )
            Spacer(Modifier.height(6.dp))
            Row(modifier = Modifier.fillMaxWidth()) {
                Button(
                    onClick = {
                        editName = user.name
                        editEmail = user.email
                        editPhone = user.phone
                        editDept = user.dept
                        editError = ""
                        savingEdit = false
                        editDeptExpanded = false
                        showEdit = true
                    },
                    modifier = Modifier.weight(1f).height(44.dp),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = Primary, contentColor = OnPrimary)
                ) { Text("✎ Chỉnh sửa", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
                Spacer(Modifier.width(8.dp))
                Button(
                    onClick = {
                        pickedRole = user.role
                        showRole = true
                    },
                    modifier = Modifier.weight(1f).height(44.dp),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = SurfaceCard, contentColor = OnSurface)
                ) { Text("⛨ Đổi vai trò", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
            }
            Spacer(Modifier.height(8.dp))
            Row(modifier = Modifier.fillMaxWidth()) {
                Button(
                    onClick = {
                        pwTab = 0
                        autoIdx = 0
                        manualPw = ""
                        manualConfirm = ""
                        manualError = ""
                        confirmError = ""
                        manualShow = false
                        confirmShow = false
                        mustChange = true
                        sendMail = true
                        copied = false
                        resetting = false
                        showPw = true
                    },
                    modifier = Modifier.weight(1f).height(44.dp),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = SurfaceCard, contentColor = OnSurface)
                ) { Text("🔒 Đổi mật khẩu", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
                Spacer(Modifier.width(8.dp))
                Button(
                    onClick = { showDisable = true },
                    modifier = Modifier.weight(1f).height(44.dp),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = ErrorContainer,
                        contentColor = Error
                    )
                ) {
                    Text(
                        if (user.active) "⊘ Vô hiệu hóa" else "✔ Kích hoạt lại",
                        fontSize = 13.sp, fontWeight = FontWeight.SemiBold
                    )
                }
            }
            Spacer(Modifier.height(12.dp))
            Text(
                "THÔNG TIN TÀI KHOẢN", fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                color = OnVariant, modifier = Modifier.padding(start = 4.dp)
            )
            Spacer(Modifier.height(6.dp))
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Column(Modifier.fillMaxWidth().padding(12.dp)) {
                    UserInfoRow(icon = "▣", label = "Tên tài khoản", value = user.username, mono = true)
                    Spacer(Modifier.height(8.dp))
                    UserInfoRow(icon = "👤", label = "Họ và tên", value = user.name, mono = false)
                    Spacer(Modifier.height(8.dp))
                    UserInfoRow(icon = "⛨", label = "Vai trò hệ thống", value = roleFull, mono = false, highlight = true)
                    Spacer(Modifier.height(8.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(CardLow)
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("◷", fontSize = 16.sp, color = OnVariant)
                        Spacer(Modifier.width(8.dp))
                        Text("Trạng thái", fontSize = 13.sp, color = OnVariant, modifier = Modifier.weight(1f))
                        Box(Modifier.size(6.dp).clip(CircleShape).background(if (user.active) Green else Outline))
                        Spacer(Modifier.width(4.dp))
                        Text(
                            if (user.active) "Đang hoạt động" else "Vô hiệu hóa",
                            fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                            color = if (user.active) GreenDark else Outline
                        )
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
        }
        AppBottomNav(selectedTab = 2, onTabSelect = onTabSelect)

        if (showEdit) {
            BackHandler { if (!savingEdit) showEdit = false }
            val editDepts = listOf(
                "Phòng Kỹ thuật & Tự động hóa - Trạm SCADA",
                "Phòng Vận hành & Giám sát Viễn thông",
                "Đội Kỹ thuật Hiện trường & Bảo trì LoRa",
                "Trung tâm Điều hành Mạng lưới (NOC)",
                "Ban Quản lý An toàn & Bảo mật Hệ thống"
            )
            Box(
                modifier = Modifier.fillMaxSize().background(Scrim.copy(alpha = 0.45f))
                    .clickable { if (!savingEdit) showEdit = false },
                contentAlignment = Alignment.BottomCenter
            ) {
                Card(
                    modifier = Modifier.fillMaxWidth().navigationBarsPadding(),
                    shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
                    colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                    elevation = CardDefaults.cardElevation(8.dp)
                ) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        Box(
                            modifier = Modifier.width(40.dp).height(4.dp)
                                .clip(RoundedCornerShape(50)).background(Container)
                                .align(Alignment.CenterHorizontally)
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 10.dp)
                        ) {
                            Box(
                                modifier = Modifier.size(40.dp).clip(RoundedCornerShape(10.dp)).background(CardLow),
                                contentAlignment = Alignment.Center
                            ) { Text("✎", fontSize = 20.sp, color = Primary) }
                            Spacer(Modifier.width(10.dp))
                            Text(
                                "Chỉnh sửa thông tin tài khoản", fontWeight = FontWeight.Bold,
                                fontSize = 16.sp, color = OnSurface, modifier = Modifier.weight(1f)
                            )
                            Box(
                                modifier = Modifier.size(32.dp).clip(CircleShape).background(CardLow)
                                    .clickable { if (!savingEdit) showEdit = false },
                                contentAlignment = Alignment.Center
                            ) { Text("✕", fontSize = 14.sp, color = OnVariant) }
                        }
                        Column(
                            modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
                                .padding(horizontal = 16.dp, vertical = 12.dp)
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("Tên đăng nhập / Mã tài khoản", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface, modifier = Modifier.weight(1f))
                                Box(
                                    modifier = Modifier.clip(RoundedCornerShape(6.dp)).background(Container)
                                        .padding(horizontal = 8.dp, vertical = 3.dp)
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text("🔒", fontSize = 11.sp)
                                        Spacer(Modifier.width(4.dp))
                                        Text("Cố định", fontSize = 11.sp, color = Outline)
                                    }
                                }
                            }
                            Spacer(Modifier.height(6.dp))
                            Box(
                                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Container)
                                    .padding(horizontal = 12.dp, vertical = 12.dp)
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text("👤", fontSize = 16.sp, color = Outline)
                                    Spacer(Modifier.width(8.dp))
                                    Text(user.username, fontSize = 14.sp, color = OnVariant)
                                }
                            }
                            Spacer(Modifier.height(10.dp))
                            Text("Tên hiển thị *", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                            Spacer(Modifier.height(4.dp))
                            OutlinedTextField(
                                value = editName,
                                onValueChange = { editName = it; editError = "" },
                                modifier = Modifier.fillMaxWidth(),
                                placeholder = { Text("Nhập họ và tên...", fontSize = 13.sp) },
                                leadingIcon = { Text("▣", fontSize = 16.sp, color = Primary) },
                                singleLine = true,
                                shape = RoundedCornerShape(12.dp),
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedContainerColor = SurfaceCard, unfocusedContainerColor = SurfaceCard,
                                    focusedBorderColor = Primary, unfocusedBorderColor = Color.Transparent
                                )
                            )
                            Spacer(Modifier.height(10.dp))
                            Text("Email liên hệ", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                            Spacer(Modifier.height(4.dp))
                            OutlinedTextField(
                                value = editEmail,
                                onValueChange = { editEmail = it },
                                modifier = Modifier.fillMaxWidth(),
                                placeholder = { Text("dia_chi@iiot-lora.vn", fontSize = 13.sp) },
                                leadingIcon = { Text("@", fontSize = 16.sp, color = OnVariant) },
                                singleLine = true,
                                shape = RoundedCornerShape(12.dp),
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedContainerColor = SurfaceCard, unfocusedContainerColor = SurfaceCard,
                                    focusedBorderColor = Primary, unfocusedBorderColor = Color.Transparent
                                )
                            )
                            Spacer(Modifier.height(10.dp))
                            Text("Số điện thoại", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                            Spacer(Modifier.height(4.dp))
                            OutlinedTextField(
                                value = editPhone,
                                onValueChange = { editPhone = it },
                                modifier = Modifier.fillMaxWidth(),
                                placeholder = { Text("Nhập số điện thoại kỹ thuật...", fontSize = 13.sp) },
                                leadingIcon = { Text("📞", fontSize = 16.sp) },
                                singleLine = true,
                                shape = RoundedCornerShape(12.dp),
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedContainerColor = SurfaceCard, unfocusedContainerColor = SurfaceCard,
                                    focusedBorderColor = Primary, unfocusedBorderColor = Color.Transparent
                                )
                            )
                            Spacer(Modifier.height(10.dp))
                            Text("Ghi chú / Đơn vị phòng ban", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                            Spacer(Modifier.height(4.dp))
                            Box {
                                Box(
                                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
                                        .background(SurfaceCard)
                                        .clickable { editDeptExpanded = true }
                                        .padding(horizontal = 12.dp, vertical = 12.dp)
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text("🏢", fontSize = 16.sp)
                                        Spacer(Modifier.width(8.dp))
                                        Text(editDept, fontSize = 13.sp, color = OnSurface, modifier = Modifier.weight(1f))
                                        Text("▾", fontSize = 14.sp, color = OnVariant)
                                    }
                                }
                                DropdownMenu(expanded = editDeptExpanded, onDismissRequest = { editDeptExpanded = false }) {
                                    editDepts.forEach {
                                        DropdownMenuItem(
                                            text = { Text(it, fontSize = 13.sp) },
                                            onClick = { editDept = it; editDeptExpanded = false }
                                        )
                                    }
                                }
                            }
                            if (editError.isNotEmpty()) {
                                Spacer(Modifier.height(6.dp))
                                Text(editError, fontSize = 12.sp, color = Error)
                            }
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth().navigationBarsPadding()
                                .padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
                        ) {
                            Button(
                                onClick = { if (!savingEdit) showEdit = false },
                                enabled = !savingEdit,
                                modifier = Modifier.weight(1f).height(44.dp),
                                shape = RoundedCornerShape(10.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = Container, contentColor = OnSurface)
                            ) { Text("Hủy bỏ", fontSize = 13.sp) }
                            Spacer(Modifier.width(8.dp))
                            Button(
                                onClick = {
                                    if (editName.trim().isEmpty()) {
                                        editError = "Tên hiển thị không được trống"
                                        return@Button
                                    }
                                    if (savingEdit) return@Button
                                    savingEdit = true
                                    scope.launch {
                                        delay(700)
                                        savingEdit = false
                                        showEdit = false
                                        onUpdate(
                                            user.copy(
                                                name = editName.trim(),
                                                email = editEmail.trim(),
                                                phone = editPhone.trim(),
                                                dept = editDept
                                            )
                                        )
                                    }
                                },
                                enabled = !savingEdit,
                                modifier = Modifier.weight(1.4f).height(44.dp),
                                shape = RoundedCornerShape(10.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = Primary, contentColor = OnPrimary)
                            ) {
                                if (savingEdit) {
                                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = OnPrimaryContainer)
                                    Spacer(Modifier.width(6.dp))
                                    Text("Đang lưu...", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                } else {
                                    Text("✓ Lưu thay đổi", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }
                    }
                }
            }
        }

        if (showRole) {
            BackHandler { if (!updatingRole) showRole = false }
            val roleOptions = listOf(
                Triple("Quản trị viên", "Quản trị viên (Admin)", "⛨"),
                Triple("Người dùng", "Kỹ thuật viên vận hành (Operator)", "⚙"),
                Triple("Người xem", "Người giám sát / Khách (Viewer)", "👁")
            )
            Box(
                modifier = Modifier.fillMaxSize().background(Scrim.copy(alpha = 0.5f))
                    .clickable { if (!updatingRole) showRole = false },
                contentAlignment = Alignment.BottomCenter
            ) {
                Card(
                    modifier = Modifier.fillMaxWidth().fillMaxHeight(0.92f).navigationBarsPadding(),
                    shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
                    colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                    elevation = CardDefaults.cardElevation(8.dp)
                ) {
                    Column(modifier = Modifier.fillMaxSize()) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp)
                        ) {
                            Spacer(Modifier.weight(1f))
                            Box(
                                modifier = Modifier.width(40.dp).height(6.dp)
                                    .clip(RoundedCornerShape(50)).background(Container)
                            )
                            Spacer(Modifier.weight(1f))
                            Box(
                                modifier = Modifier.size(32.dp).clip(CircleShape).background(Container)
                                    .clickable { if (!updatingRole) showRole = false },
                                contentAlignment = Alignment.Center
                            ) { Text("✕", fontSize = 14.sp, color = OnVariant) }
                        }
                        Column(
                            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())
                                .padding(horizontal = 16.dp, vertical = 8.dp)
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(
                                    modifier = Modifier.size(48.dp).clip(RoundedCornerShape(12.dp))
                                        .background(PrimaryFixedBright),
                                    contentAlignment = Alignment.Center
                                ) { Text("👥", fontSize = 24.sp, color = Primary) }
                                Spacer(Modifier.width(10.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text("Đổi vai trò tài khoản", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = OnSurface)
                                    Text(
                                        "Thiết lập quyền hạ tầng • ${user.username} - ${user.name}",
                                        fontSize = 12.sp, color = OnVariant
                                    )
                                }
                            }
                            Spacer(Modifier.height(12.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(CardLow)
                                    .padding(12.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Box(
                                    modifier = Modifier.size(40.dp).clip(CircleShape).background(PrimaryContainer),
                                    contentAlignment = Alignment.Center
                                ) { Text(initials.ifEmpty { "U" }, fontSize = 14.sp, fontWeight = FontWeight.Bold, color = OnPrimary) }
                                Spacer(Modifier.width(10.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(user.name, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = OnSurface)
                                    Text("@${user.username}", fontSize = 12.sp, color = OnVariant)
                                }
                            }
                            Spacer(Modifier.height(12.dp))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("Chọn vai trò mới cho tài khoản", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = OnSurface, modifier = Modifier.weight(1f))
                                Text("Chạm để chọn", fontSize = 12.sp, color = OnVariant)
                            }
                            Spacer(Modifier.height(8.dp))
                            roleOptions.forEach { (value, title, icon) ->
                                val selected = pickedRole == value
                                Card(
                                    modifier = Modifier.fillMaxWidth().clickable { if (!updatingRole) pickedRole = value },
                                    shape = RoundedCornerShape(12.dp),
                                    colors = CardDefaults.cardColors(
                                        containerColor = if (selected) SelectedSoft else SurfaceCard
                                    ),
                                    elevation = CardDefaults.cardElevation(2.dp)
                                ) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth().padding(12.dp),
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Text(
                                            if (selected) "◉" else "○",
                                            fontSize = 18.sp, color = Primary,
                                            modifier = Modifier.clickable { if (!updatingRole) pickedRole = value }
                                        )
                                        Spacer(Modifier.width(10.dp))
                                        Text(icon, fontSize = 18.sp, color = Primary)
                                        Spacer(Modifier.width(8.dp))
                                        Text(
                                            title, fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
                                            color = OnSurface, modifier = Modifier.weight(1f)
                                        )
                                        if (user.role == value) {
                                            Box(
                                                modifier = Modifier.clip(RoundedCornerShape(50)).background(PrimaryFixedBright)
                                                    .padding(horizontal = 8.dp, vertical = 3.dp)
                                            ) { Text("HIỆN TẠI", fontSize = 10.sp, fontWeight = FontWeight.Bold, color = PrimaryDark) }
                                        }
                                    }
                                }
                                Spacer(Modifier.height(8.dp))
                            }
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth().navigationBarsPadding()
                                .padding(start = 16.dp, end = 16.dp, bottom = 16.dp, top = 4.dp),
                        ) {
                            Button(
                                onClick = { if (!updatingRole) showRole = false },
                                enabled = !updatingRole,
                                modifier = Modifier.weight(1f).height(48.dp),
                                shape = RoundedCornerShape(12.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = Container, contentColor = OnSurface)
                            ) { Text("Hủy bỏ", fontSize = 13.sp) }
                            Spacer(Modifier.width(8.dp))
                            Button(
                                onClick = {
                                    if (updatingRole) return@Button
                                    updatingRole = true
                                    scope.launch {
                                        delay(600)
                                        updatingRole = false
                                        showRole = false
                                        onUpdate(user.copy(role = pickedRole))
                                    }
                                },
                                enabled = !updatingRole,
                                modifier = Modifier.weight(1.4f).height(48.dp),
                                shape = RoundedCornerShape(12.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = PrimaryContainer, contentColor = OnPrimaryContainer)
                            ) {
                                if (updatingRole) {
                                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = OnPrimaryContainer)
                                    Spacer(Modifier.width(6.dp))
                                    Text("Đang cập nhật...", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                } else {
                                    Text("✓", fontSize = 15.sp)
                                    Spacer(Modifier.width(6.dp))
                                    Text("Xác nhận đổi vai trò", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }
                    }
                }
            }
        }

        if (showPw) {
            BackHandler { if (!resetting) showPw = false }
            val pwSamples = listOf("K9#mQ2\$pL8*v", "LoRa#94!Xq7@w", "Nd3&vT9\$mK2#a", "Gw8*qP4!bE7^r", "Rx6\$yU1#zC5&e")
            val autoPw = pwSamples[autoIdx % pwSamples.size]
            val clipboard = LocalClipboardManager.current
            val ctx = LocalContext.current
            val focusReq = remember { FocusRequester() }
            LaunchedEffect(pwTab) {
                if (pwTab == 1) {
                    delay(150)
                    try { focusReq.requestFocus() } catch (_: Exception) {}
                }
            }
            LaunchedEffect(copied) {
                if (copied) {
                    delay(1800)
                    copied = false
                }
            }
            fun manualScore(s: String): Int {
                var n = 0
                if (s.length >= 8) n++
                if (s.any { it.isDigit() }) n++
                if (s.any { it.isUpperCase() } && s.any { it.isLowerCase() }) n++
                if (s.any { !it.isLetterOrDigit() }) n++
                return n
            }
            fun manualValid(s: String): String {
                if (s.length < 8) return "Mật khẩu tối thiểu 8 ký tự"
                if (!s.any { it.isDigit() }) return "Mật khẩu phải bao gồm chữ số (0-9)"
                if (!(s.any { it.isUpperCase() } && s.any { it.isLowerCase() })) return "Mật khẩu phải có ký tự in hoa & thường"
                if (!s.any { !it.isLetterOrDigit() }) return "Mật khẩu phải có ký tự đặc biệt (@, #, !)"
                return ""
            }
            Box(
                modifier = Modifier.fillMaxSize().background(Scrim.copy(alpha = 0.5f))
                    .clickable { if (!resetting) showPw = false },
                contentAlignment = Alignment.BottomCenter
            ) {
                Card(
                    modifier = Modifier.fillMaxWidth().fillMaxHeight(0.92f).navigationBarsPadding(),
                    shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
                    colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                    elevation = CardDefaults.cardElevation(8.dp)
                ) {
                    Column(modifier = Modifier.fillMaxSize()) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp)
                        ) {
                            Spacer(Modifier.weight(1f))
                            Box(
                                modifier = Modifier.width(40.dp).height(6.dp)
                                    .clip(RoundedCornerShape(50)).background(Container)
                            )
                            Spacer(Modifier.weight(1f))
                            Box(
                                modifier = Modifier.size(32.dp).clip(CircleShape).background(Container)
                                    .clickable { if (!resetting) showPw = false },
                                contentAlignment = Alignment.Center
                            ) { Text("✕", fontSize = 14.sp, color = OnVariant) }
                        }
                        Column(
                            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())
                                .padding(horizontal = 16.dp, vertical = 8.dp)
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(
                                    modifier = Modifier.size(48.dp).clip(RoundedCornerShape(12.dp))
                                        .background(SurfaceHigh),
                                    contentAlignment = Alignment.Center
                                ) { Text("🔒", fontSize = 24.sp) }
                                Spacer(Modifier.width(10.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text("Đặt lại mật khẩu tài khoản", fontWeight = FontWeight.Bold, fontSize = 16.sp, color = OnSurface)
                                    Row {
                                        Text("Cấp lại thông tin xác thực cho ", fontSize = 12.sp, color = OnVariant)
                                        Text(user.username, fontSize = 12.sp, color = OnSurface, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                            }
                            Spacer(Modifier.height(12.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(CardLow)
                                    .padding(12.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Box(
                                    modifier = Modifier.size(44.dp).clip(CircleShape).background(Primary),
                                    contentAlignment = Alignment.Center
                                ) { Text(initials.ifEmpty { "U" }, fontSize = 15.sp, fontWeight = FontWeight.Bold, color = OnPrimary) }
                                Spacer(Modifier.width(10.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(user.name, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = OnSurface)
                                    Text("@${user.username}", fontSize = 12.sp, color = OnVariant)
                                }
                                Box(
                                    modifier = Modifier.clip(RoundedCornerShape(50)).background(PrimaryFixedBright)
                                        .padding(horizontal = 10.dp, vertical = 5.dp)
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text("⛨", fontSize = 11.sp, color = Primary)
                                        Spacer(Modifier.width(4.dp))
                                        Text(user.role, fontSize = 11.sp, color = Primary, fontWeight = FontWeight.Medium)
                                    }
                                }
                            }
                            Spacer(Modifier.height(12.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(CardLow)
                                    .padding(4.dp)
                            ) {
                                listOf(Triple("⚡", "Tự động tạo", 0), Triple("⌨", "Nhập thủ công", 1)).forEach { (icon, label, idx) ->
                                    val sel = pwTab == idx
                                    Box(
                                        modifier = Modifier.weight(1f).clip(RoundedCornerShape(10.dp))
                                            .background(if (sel) Primary else Color.Transparent)
                                            .clickable { if (!resetting) { pwTab = idx; manualError = ""; confirmError = "" } }
                                            .padding(vertical = 10.dp),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            Text(
                                                icon, fontSize = 15.sp,
                                                color = if (sel) OnPrimary else OnVariant
                                            )
                                            Spacer(Modifier.width(4.dp))
                                            Text(
                                                label, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                                                color = if (sel) OnPrimary else OnVariant
                                            )
                                        }
                                    }
                                }
                            }
                            Spacer(Modifier.height(12.dp))
                            if (pwTab == 0) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text("Mật khẩu tạm thời đề xuất", fontSize = 12.sp, color = OnVariant, modifier = Modifier.weight(1f))
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        modifier = Modifier.clickable {
                                            if (!resetting) {
                                                autoIdx = (autoIdx + 1) % pwSamples.size
                                                copied = false
                                            }
                                        }
                                    ) {
                                        Text("⟳", fontSize = 14.sp, color = Primary)
                                        Spacer(Modifier.width(4.dp))
                                        Text("Đổi mã khác", fontSize = 12.sp, color = Primary, fontWeight = FontWeight.Medium)
                                    }
                                }
                                Spacer(Modifier.height(6.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(CardLow)
                                        .padding(12.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text("🔑", fontSize = 18.sp, color = Primary)
                                    Spacer(Modifier.width(8.dp))
                                    Text(
                                        autoPw, fontSize = 15.sp, fontWeight = FontWeight.Bold, color = OnSurface,
                                        modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis
                                    )
                                    Box(
                                        modifier = Modifier.clip(RoundedCornerShape(10.dp))
                                            .background(PrimaryFixedBright)
                                            .clickable {
                                                clipboard.setText(AnnotatedString(autoPw))
                                                copied = true
                                            }
                                            .padding(horizontal = 10.dp, vertical = 8.dp)
                                    ) {
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            Text(if (copied) "✓" else "⧉", fontSize = 13.sp, color = Primary)
                                            Spacer(Modifier.width(4.dp))
                                            Text(
                                                if (copied) "Đã chép!" else "Sao chép",
                                                fontSize = 12.sp, color = Primary, fontWeight = FontWeight.SemiBold
                                            )
                                        }
                                    }
                                }
                            } else {
                                val condLen = manualPw.length >= 8
                                val condDigit = manualPw.any { it.isDigit() }
                                val condCase = manualPw.any { it.isUpperCase() } && manualPw.any { it.isLowerCase() }
                                val condSpecial = manualPw.any { !it.isLetterOrDigit() }
                                val score = manualScore(manualPw)
                                val levelText = when {
                                    manualPw.isEmpty() -> "Chưa nhập"
                                    score <= 1 -> "Yếu"
                                    score <= 3 -> "Trung bình"
                                    else -> "Mạnh (Đạt chuẩn bảo mật)"
                                }
                                val levelColor = when {
                                    manualPw.isEmpty() -> OnVariant
                                    score <= 1 -> Error
                                    score <= 3 -> AmberDark
                                    else -> Primary
                                }
                                val confirmOk = manualConfirm.isNotEmpty() && manualConfirm == manualPw
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text("Mật khẩu mới", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface, modifier = Modifier.weight(1f))
                                    Text(
                                        "Gợi ý tạo mẫu", fontSize = 12.sp, color = Primary, fontWeight = FontWeight.Medium,
                                        modifier = Modifier.clickable {
                                            if (!resetting) {
                                                val suggest = listOf("LoRaVn@2024Secure!", "LoRa#94!Xq7@w", "K9#mQ2\$pL8*v", "Nd3&vT9\$mK2#a")
                                                val cur = suggest.indexOf(manualPw)
                                                manualPw = suggest[(cur + 1 + suggest.size) % suggest.size]
                                                manualError = ""
                                                confirmError = ""
                                            }
                                        }
                                    )
                                }
                                Spacer(Modifier.height(6.dp))
                                OutlinedTextField(
                                    value = manualPw,
                                    onValueChange = { manualPw = it; manualError = "" },
                                    placeholder = { Text("Nhập mật khẩu mới...", fontSize = 12.sp) },
                                    singleLine = true,
                                    modifier = Modifier.fillMaxWidth().focusRequester(focusReq),
                                    visualTransformation = if (manualShow) VisualTransformation.None else PasswordVisualTransformation(),
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                                    trailingIcon = {
                                        Text(
                                            if (manualShow) "🚫" else "👁", fontSize = 16.sp, color = OnVariant,
                                            modifier = Modifier.clickable { manualShow = !manualShow }
                                        )
                                    },
                                    shape = RoundedCornerShape(10.dp),
                                    colors = OutlinedTextFieldDefaults.colors(
                                        focusedContainerColor = CardLow, unfocusedContainerColor = CardLow,
                                        focusedBorderColor = Primary, unfocusedBorderColor = Color.Transparent
                                    )
                                )
                                Spacer(Modifier.height(8.dp))
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    for (i in 0 until 4) {
                                        val filled = manualPw.isNotEmpty() && i < score.coerceAtLeast(if (manualPw.isNotEmpty()) 1 else 0)
                                        Box(
                                            modifier = Modifier.weight(1f).height(6.dp)
                                                .clip(RoundedCornerShape(50))
                                                .background(if (filled) levelColor else Container)
                                        )
                                    }
                                }
                                Spacer(Modifier.height(4.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text("Độ tin cậy:", fontSize = 12.sp, color = OnVariant, modifier = Modifier.weight(1f))
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        if (score == 4 && manualPw.isNotEmpty()) {
                                            Text("🛡", fontSize = 13.sp, color = Primary)
                                            Spacer(Modifier.width(4.dp))
                                        }
                                        Text(levelText, fontSize = 12.sp, color = levelColor, fontWeight = FontWeight.Medium)
                                    }
                                }
                                if (manualError.isNotEmpty()) {
                                    Spacer(Modifier.height(4.dp))
                                    Text(manualError, fontSize = 12.sp, color = Error)
                                }
                                Spacer(Modifier.height(10.dp))
                                Text("Xác nhận mật khẩu mới", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                                Spacer(Modifier.height(6.dp))
                                OutlinedTextField(
                                    value = manualConfirm,
                                    onValueChange = { manualConfirm = it; confirmError = "" },
                                    placeholder = { Text("Nhập lại mật khẩu...", fontSize = 12.sp) },
                                    singleLine = true,
                                    modifier = Modifier.fillMaxWidth(),
                                    visualTransformation = if (confirmShow) VisualTransformation.None else PasswordVisualTransformation(),
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                                    trailingIcon = {
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            if (confirmOk) {
                                                Text("✓", fontSize = 15.sp, color = GreenDark)
                                                Spacer(Modifier.width(6.dp))
                                            }
                                            Text(
                                                if (confirmShow) "🚫" else "👁", fontSize = 16.sp, color = OnVariant,
                                                modifier = Modifier.clickable { confirmShow = !confirmShow }
                                            )
                                        }
                                    },
                                    shape = RoundedCornerShape(10.dp),
                                    colors = OutlinedTextFieldDefaults.colors(
                                        focusedContainerColor = CardLow, unfocusedContainerColor = CardLow,
                                        focusedBorderColor = Primary, unfocusedBorderColor = Color.Transparent
                                    )
                                )
                                if (confirmError.isNotEmpty()) {
                                    Spacer(Modifier.height(6.dp))
                                    Text(confirmError, fontSize = 12.sp, color = Error)
                                } else if (manualConfirm.isNotEmpty() && !confirmOk) {
                                    Spacer(Modifier.height(6.dp))
                                    Text("Mật khẩu xác nhận chưa trùng khớp", fontSize = 12.sp, color = Error)
                                }
                                Spacer(Modifier.height(10.dp))
                                Column(
                                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(CardLow)
                                        .padding(12.dp)
                                ) {
                                    Text("Yêu cầu bảo mật mật khẩu:", fontSize = 12.sp, color = OnVariant, fontWeight = FontWeight.Medium)
                                    Spacer(Modifier.height(6.dp))
                                    Row(modifier = Modifier.fillMaxWidth()) {
                                        Box(modifier = Modifier.weight(1f)) {
                                            Row(verticalAlignment = Alignment.CenterVertically) {
                                                Text(if (condLen) "✓" else "○", fontSize = 13.sp, color = if (condLen) Primary else Outline, fontWeight = FontWeight.Bold)
                                                Spacer(Modifier.width(4.dp))
                                                Text("Tối thiểu 8 ký tự", fontSize = 11.sp, color = if (condLen) Primary else OnVariant)
                                            }
                                        }
                                        Box(modifier = Modifier.weight(1f)) {
                                            Row(verticalAlignment = Alignment.CenterVertically) {
                                                Text(if (condDigit) "✓" else "○", fontSize = 13.sp, color = if (condDigit) Primary else Outline, fontWeight = FontWeight.Bold)
                                                Spacer(Modifier.width(4.dp))
                                                Text("Bao gồm chữ số (0-9)", fontSize = 11.sp, color = if (condDigit) Primary else OnVariant)
                                            }
                                        }
                                    }
                                    Spacer(Modifier.height(6.dp))
                                    Row(modifier = Modifier.fillMaxWidth()) {
                                        Box(modifier = Modifier.weight(1f)) {
                                            Row(verticalAlignment = Alignment.CenterVertically) {
                                                Text(if (condCase) "✓" else "○", fontSize = 13.sp, color = if (condCase) Primary else Outline, fontWeight = FontWeight.Bold)
                                                Spacer(Modifier.width(4.dp))
                                                Text("Ký tự in hoa & thường", fontSize = 11.sp, color = if (condCase) Primary else OnVariant)
                                            }
                                        }
                                        Box(modifier = Modifier.weight(1f)) {
                                            Row(verticalAlignment = Alignment.CenterVertically) {
                                                Text(if (condSpecial) "✓" else "○", fontSize = 13.sp, color = if (condSpecial) Primary else Outline, fontWeight = FontWeight.Bold)
                                                Spacer(Modifier.width(4.dp))
                                                Text("Có ký tự đặc biệt (@, #, !)", fontSize = 11.sp, color = if (condSpecial) Primary else OnVariant)
                                            }
                                        }
                                    }
                                }
                            }
                            Spacer(Modifier.height(12.dp))
                            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable { if (!resetting) mustChange = !mustChange }) {
                                Checkbox(
                                    checked = mustChange,
                                    onCheckedChange = { if (!resetting) mustChange = it },
                                    colors = CheckboxDefaults.colors(checkedColor = Primary, uncheckedColor = Outline, checkmarkColor = OnPrimary)
                                )
                                Text("Bắt buộc đổi mật khẩu ở lần đăng nhập tới", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                            }
                            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable { if (!resetting) sendMail = !sendMail }) {
                                Checkbox(
                                    checked = sendMail,
                                    onCheckedChange = { if (!resetting) sendMail = it },
                                    colors = CheckboxDefaults.colors(checkedColor = Primary, uncheckedColor = Outline, checkmarkColor = OnPrimary)
                                )
                                Text("Gửi thông tin mật khẩu qua email định danh", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                            }
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth().navigationBarsPadding()
                                .padding(start = 16.dp, end = 16.dp, bottom = 16.dp, top = 4.dp),
                        ) {
                            Button(
                                onClick = { if (!resetting) showPw = false },
                                enabled = !resetting,
                                modifier = Modifier.weight(1f).height(48.dp),
                                shape = RoundedCornerShape(12.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = Container, contentColor = OnSurface)
                            ) { Text("Hủy bỏ", fontSize = 13.sp) }
                            Spacer(Modifier.width(8.dp))
                            Button(
                                onClick = {
                                    if (resetting) return@Button
                                    if (pwTab == 1) {
                                        val err = manualValid(manualPw)
                                        if (err.isNotEmpty()) {
                                            manualError = err
                                            return@Button
                                        }
                                        if (manualConfirm != manualPw) {
                                            confirmError = "Mật khẩu xác nhận chưa trùng khớp"
                                            return@Button
                                        }
                                    }
                                    resetting = true
                                    scope.launch {
                                        delay(800)
                                        resetting = false
                                        showPw = false
                                        onUpdate(user.copy(mustChangePw = mustChange, pwdReset = true))
                                        Toast.makeText(ctx, "Đặt lại mật khẩu thành công", Toast.LENGTH_SHORT).show()
                                    }
                                },
                                enabled = !resetting,
                                modifier = Modifier.weight(2f).height(48.dp),
                                shape = RoundedCornerShape(12.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = PrimaryContainer, contentColor = OnPrimaryContainer)
                            ) {
                                if (resetting) {
                                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = OnPrimaryContainer)
                                    Spacer(Modifier.width(6.dp))
                                    Text("Đang xử lý...", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                } else {
                                    Text("🔑", fontSize = 15.sp)
                                    Spacer(Modifier.width(6.dp))
                                    Text("Xác nhận đặt lại", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                                }
                            }
                        }
                    }
                }
            }
        }

        if (showDisable) {
            androidx.compose.ui.window.Dialog(onDismissRequest = { if (!disabling) showDisable = false }) {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                    elevation = CardDefaults.cardElevation(8.dp)
                ) {
                    Column(
                        modifier = Modifier.fillMaxWidth().padding(20.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Box(
                            modifier = Modifier.size(56.dp).clip(CircleShape).background(ErrorContainer),
                            contentAlignment = Alignment.Center
                        ) { Text("⊘", fontSize = 28.sp, color = Error) }
                        Spacer(Modifier.height(10.dp))
                        Text(
                            if (user.active) "Vô hiệu hóa tài khoản?" else "Kích hoạt tài khoản?",
                            fontWeight = FontWeight.Bold, fontSize = 18.sp, color = OnSurface,
                            textAlign = TextAlign.Center
                        )
                        Spacer(Modifier.height(12.dp))
                        Column(
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(CardLow)
                                .padding(12.dp)
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(
                                    modifier = Modifier.size(44.dp).clip(CircleShape).background(PrimaryContainer),
                                    contentAlignment = Alignment.Center
                                ) { Text(initials.ifEmpty { "U" }, fontSize = 15.sp, fontWeight = FontWeight.Bold, color = OnPrimary) }
                                Spacer(Modifier.width(10.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(
                                            user.name, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
                                            color = OnSurface, modifier = Modifier.weight(1f, fill = false)
                                        )
                                        Text(" (@${user.username})", fontSize = 12.sp, color = OnVariant)
                                    }
                                    Text(roleFull, fontSize = 12.sp, color = OnVariant)
                                }
                            }
                            Spacer(Modifier.height(10.dp))
                            DeactivateInfoRow(label = "Mã tài khoản định danh:", value = user.username)
                            Spacer(Modifier.height(4.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text("Trạng thái hiện hành:", fontSize = 12.sp, color = OnVariant, modifier = Modifier.weight(1f))
                                Box(Modifier.size(6.dp).clip(CircleShape).background(if (user.active) Green else Error))
                                Spacer(Modifier.width(4.dp))
                                Text(
                                    if (user.active) "Đang hoạt động" else "Vô hiệu hóa",
                                    fontSize = 12.sp, fontWeight = FontWeight.Medium,
                                    color = if (user.active) GreenDark else Error
                                )
                            }
                            Spacer(Modifier.height(4.dp))
                            DeactivateInfoRow(
                                label = "Quyền can thiệp LoRa:",
                                value = when (user.role) {
                                    "Quản trị viên" -> "Toàn quyền (Level 1)"
                                    "Người dùng" -> "Hạn chế (Level 2)"
                                    else -> "Chỉ xem (Level 3)"
                                }
                            )
                        }
                        Spacer(Modifier.height(12.dp))
                        Button(
                            onClick = {
                                if (disabling) return@Button
                                disabling = true
                                scope.launch {
                                    delay(800)
                                    disabling = false
                                    showDisable = false
                                    onToggleActive(user)
                                }
                            },
                            enabled = !disabling,
                            modifier = Modifier.fillMaxWidth().height(48.dp),
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = if (user.active) Error else Primary,
                                contentColor = OnPrimary
                            )
                        ) {
                            if (disabling) {
                                CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = OnPrimaryContainer)
                                Spacer(Modifier.width(8.dp))
                                Text("Đang xử lý...", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                            } else {
                                Text(
                                    if (user.active) "⛔ Xác nhận vô hiệu hóa" else "✔ Xác nhận kích hoạt",
                                    fontSize = 13.sp, fontWeight = FontWeight.SemiBold
                                )
                            }
                        }
                        Spacer(Modifier.height(8.dp))
                        Button(
                            onClick = { if (!disabling) showDisable = false },
                            enabled = !disabling,
                            modifier = Modifier.fillMaxWidth().height(48.dp),
                            shape = RoundedCornerShape(12.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = Container, contentColor = OnSurface)
                        ) { Text("Hủy bỏ", fontSize = 13.sp) }
                    }
                }
            }
        }
    }
}

@Composable
private fun DeactivateInfoRow(label: String, value: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(label, fontSize = 12.sp, color = OnVariant, modifier = Modifier.weight(1f))
        Text(value, fontSize = 12.sp, fontWeight = FontWeight.Medium, color = OnSurface)
    }
}

@Composable
private fun UserInfoRow(icon: String, label: String, value: String, mono: Boolean, highlight: Boolean = false) {
    Row(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(CardLow)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(icon, fontSize = 16.sp, color = OnVariant)
        Spacer(Modifier.width(8.dp))
        Text(label, fontSize = 13.sp, color = OnVariant, modifier = Modifier.weight(1f))
        Text(
            value, fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            color = if (highlight) Primary else OnSurface
        )
    }
}

private data class AppUser(
    val name: String,
    val username: String,
    val role: String,
    val active: Boolean,
    val time: String,
    val email: String = "",
    val phone: String = "",
    val dept: String = "Phòng Kỹ thuật & Tự động hóa - Trạm SCADA",
    val mustChangePw: Boolean = false,
    val pwdReset: Boolean = false
)

private val DemoUsers = listOf(
    AppUser("Nguyễn Văn A", "admin01", "Quản trị viên", true, "04/11/2026 14:20", "nguyen.vana@iiot-lora.vn", "0912 345 678", "Phòng Kỹ thuật & Tự động hóa - Trạm SCADA"),
    AppUser("Trần Văn B", "operator02", "Người dùng", true, "04/11/2026 12:15", "tran.vanb@iiot-lora.vn", "0912 345 679", "Phòng Vận hành & Giám sát Viễn thông"),
    AppUser("Lê Văn C", "viewer03", "Người xem", false, "02/11/2026 09:30", "le.vanc@iiot-lora.vn", "0912 345 680", "Đội Kỹ thuật Hiện trường & Bảo trì LoRa"),
    AppUser("Phạm Văn D", "operator04", "Người dùng", true, "03/11/2026 16:45", "pham.vand@iiot-lora.vn", "0912 345 681", "Trung tâm Điều hành Mạng lưới (NOC)"),
    AppUser("Hoàng Văn E", "viewer05", "Người xem", true, "04/11/2026 08:10", "hoang.vane@iiot-lora.vn", "0912 345 682", "Ban Quản lý An toàn & Bảo mật Hệ thống"),
    AppUser("Võ Văn F", "admin06", "Quản trị viên", true, "01/11/2026 11:20", "vo.vanf@iiot-lora.vn", "0912 345 683", "Phòng Kỹ thuật & Tự động hóa - Trạm SCADA")
)

@Composable
private fun UserCard(user: AppUser, onClick: () -> Unit) {
    val initials = user.name.split(" ").takeLast(2).mapNotNull { it.firstOrNull()?.toString() }.joinToString("").uppercase()
    val avatarBg = when (user.role) {
        "Quản trị viên" -> PrimaryFixedBright
        "Người xem" -> SurfaceHigh
        else -> Container
    }
    val avatarColor = when (user.role) {
        "Quản trị viên" -> Primary
        else -> OnVariant
    }
    Card(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick),
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = SurfaceCard),
        elevation = CardDefaults.cardElevation(2.dp)
    ) {
        Column(Modifier.fillMaxWidth().padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Box(
                    modifier = Modifier.size(40.dp).clip(CircleShape).background(avatarBg),
                    contentAlignment = Alignment.Center
                ) { Text(initials.ifEmpty { "U" }, fontSize = 14.sp, fontWeight = FontWeight.Bold, color = avatarColor) }
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            user.name, fontWeight = FontWeight.SemiBold, fontSize = 15.sp,
                            color = if (user.active) OnSurface else OnVariant,
                            modifier = Modifier.weight(1f, fill = false)
                        )
                        Spacer(Modifier.width(6.dp))
                        Box(
                            modifier = Modifier.clip(RoundedCornerShape(50))
                                .background(
                                    when (user.role) {
                                        "Quản trị viên" -> PrimaryFixedBright
                                        "Người xem" -> SurfaceHigh
                                        else -> Container
                                    }
                                )
                                .padding(horizontal = 8.dp, vertical = 3.dp)
                        ) {
                            Text(
                                user.role, fontSize = 11.sp, fontWeight = FontWeight.Medium,
                                color = if (user.role == "Quản trị viên") PrimaryDark else OnVariant
                            )
                        }
                    }
                    Text("@${user.username}", fontSize = 12.sp, color = Outline)
                }
                Text("›", fontSize = 20.sp, color = Outline)
            }
            Spacer(Modifier.height(10.dp))
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Box(Modifier.size(8.dp).clip(CircleShape).background(if (user.active) Green else Outline.copy(alpha = 0.4f)))
                Spacer(Modifier.width(6.dp))
                Text(
                    if (user.active) "Hoạt động" else "Vô hiệu hóa",
                    fontSize = 12.sp, color = if (user.active) GreenDark else Outline,
                    fontWeight = FontWeight.Medium
                )
                Spacer(Modifier.weight(1f))
                Text("◷ ${user.time}", fontSize = 12.sp, color = OnVariant)
            }
        }
    }
}

@Composable
private fun ManagePlaceholderScreen(
    title: String,
    subtitle: String,
    onBack: () -> Unit,
    onTabSelect: (Int) -> Unit
) {
    Column(modifier = Modifier.fillMaxSize().background(Bg)) {
        AppHeader(onProfileClick = {})
        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) {
                Box(
                    modifier = Modifier.size(32.dp).clip(RoundedCornerShape(8.dp))
                        .background(CardLow).clickable { onBack() },
                    contentAlignment = Alignment.Center
                ) { Text("‹", fontSize = 22.sp, color = OnSurface, fontWeight = FontWeight.Bold) }
                Spacer(Modifier.width(8.dp))
                Text(title, fontWeight = FontWeight.Bold, fontSize = 22.sp, color = OnSurface)
            }
            Spacer(Modifier.height(12.dp))
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Column(Modifier.fillMaxWidth().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(
                        modifier = Modifier.clip(RoundedCornerShape(50)).background(Container)
                            .padding(horizontal = 12.dp, vertical = 6.dp)
                    ) { Text("DEMO", color = Primary, fontWeight = FontWeight.Bold, fontSize = 13.sp) }
                    Spacer(Modifier.height(12.dp))
                    Text(subtitle, fontSize = 13.sp, color = OnVariant, textAlign = TextAlign.Center)
                }
            }
            Spacer(Modifier.height(16.dp))
        }
        AppBottomNav(selectedTab = 2, onTabSelect = onTabSelect)
    }
}

@Composable
private fun SettingScreen(
    user: AppUser,
    onLogout: () -> Unit,
    onOpenProfile: () -> Unit,
    onChangePassword: () -> Unit,
    onTabSelect: (Int) -> Unit
) {
    val ctx = LocalContext.current
    val prefs = remember(ctx) { ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE) }
    // Theme dùng chung toàn app: đọc từ AppThemeState để đồng bộ với lựa chọn đã lưu.
    val themeMode = AppThemeState.mode
    val systemDark = androidx.compose.foundation.isSystemInDarkTheme()

    fun applyTheme(mode: Int) {
        // Đổi palette ngay lập tức cho toàn app + lưu lại để khôi phục khi mở lại.
        AppThemeState.setMode(mode, systemDark)
        writeThemeMode(ctx, mode)
    }

    var language by remember { mutableStateOf(prefs.getString("language", "Tiếng Việt") ?: "Tiếng Việt") }
    var refreshCycle by remember { mutableStateOf(prefs.getString("refresh_cycle", "30 giây") ?: "30 giây") }
    var pushNotif by remember { mutableStateOf(prefs.getBoolean("push_notif", true)) }
    var criticalAlarm by remember { mutableStateOf(prefs.getBoolean("critical_alarm", true)) }
    var emailDigest by remember { mutableStateOf(prefs.getBoolean("email_digest", false)) }
    var biometric by remember { mutableStateOf(prefs.getBoolean("biometric", true)) }
    var showLang by rememberSaveable { mutableStateOf(false) }
    var showRefresh by rememberSaveable { mutableStateOf(false) }
    var showSessions by rememberSaveable { mutableStateOf(false) }
    var showSupport by rememberSaveable { mutableStateOf(false) }
    var showLogout by rememberSaveable { mutableStateOf(false) }

    val themes = listOf(
        Triple("☀️", "Sáng", 0),
        Triple("🌙", "Tối", 1),
        Triple("🔆", "Hệ thống", 2)
    )
    val languages = listOf("Tiếng Việt", "English")
    val refreshOptions = listOf("10 giây", "30 giây", "1 phút", "5 phút")
    val sessions = listOf(
        Triple("📱", "Samsung Galaxy S24", "Android 15 · Ứng dụng IIoT LoRa · Hiện tại"),
        Triple("💻", "Chrome · Windows 11", "v2.4.0 · IP 10.0.8.24")
    )

    val initials = user.name.split(" ").takeLast(2).mapNotNull { it.firstOrNull()?.toString() }
        .joinToString("").uppercase().ifEmpty { "NA" }

    Column(modifier = Modifier.fillMaxSize().background(Bg)) {
        AppHeader(onProfileClick = onLogout)
        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
        ) {
            // Page header
            Column(modifier = Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 16.dp)) {
                Text("Cài đặt", fontWeight = FontWeight.SemiBold, fontSize = 24.sp, color = OnSurface)
                Spacer(Modifier.height(2.dp))
                Text(
                    "Cấu hình giao diện và thông báo ứng dụng",
                    fontSize = 12.sp, color = OnVariant
                )
            }

            // Account card
            Card(
                modifier = Modifier.fillMaxWidth().clickable { onOpenProfile() },
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(
                        modifier = Modifier.size(48.dp).clip(CircleShape).background(PrimaryFixedBright),
                        contentAlignment = Alignment.Center
                    ) { Text(initials, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, color = Primary) }
                    Spacer(Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                user.name, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, color = OnSurface,
                                maxLines = 1, overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false)
                            )
                            Spacer(Modifier.width(4.dp))
                            Box(
                                modifier = Modifier.clip(RoundedCornerShape(50))
                                    .background(Primary.copy(alpha = 0.10f))
                                    .padding(horizontal = 8.dp, vertical = 2.dp)
                            ) {
                                Text(user.role, fontSize = 12.sp, color = Primary)
                            }
                        }
                        Spacer(Modifier.height(2.dp))
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("@${user.username}", fontSize = 12.sp, color = OnVariant)
                            Spacer(Modifier.width(6.dp))
                            Text("•", fontSize = 12.sp, color = OutlineVariant)
                            Spacer(Modifier.width(6.dp))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(Modifier.size(6.dp).clip(CircleShape).background(PrimaryContainer))
                                Spacer(Modifier.width(4.dp))
                                Text(
                                    if (user.active) "Đang hoạt động" else "Vô hiệu hóa",
                                    fontSize = 12.sp, color = PrimaryDark
                                )
                            }
                        }
                    }
                    Spacer(Modifier.width(8.dp))
                    Text("›", fontSize = 20.sp, color = Outline)
                }
            }
            Spacer(Modifier.height(16.dp))

            // Section: Giao diện & Hệ thống
            SettingSectionLabel("Giao diện & Hệ thống")
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.fillMaxWidth().padding(12.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                "Chế độ giao diện", fontSize = 14.sp, color = OnSurface,
                                modifier = Modifier.weight(1f)
                            )
                            Text(
                                themes[themeMode].second, fontSize = 12.sp, color = Primary,
                                fontWeight = FontWeight.Medium
                            )
                        }
                        Spacer(Modifier.height(8.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp))
                                .background(CardLow).padding(4.dp)
                        ) {
                            themes.forEach { (icon, label, idx) ->
                                val sel = themeMode == idx
                                Row(
                                    modifier = Modifier.weight(1f).clip(RoundedCornerShape(6.dp))
                                        .background(if (sel) SegmentSelected else Color.Transparent)
                                        .clickable { applyTheme(idx) }
                                        .padding(vertical = 8.dp),
                                    horizontalArrangement = Arrangement.Center,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(icon, fontSize = 16.sp)
                                    Spacer(Modifier.width(6.dp))
                                    Text(
                                        label, fontSize = 13.sp,
                                        fontWeight = if (sel) FontWeight.SemiBold else FontWeight.Medium,
                                        color = if (sel) Primary else OnVariant
                                    )
                                }
                            }
                        }
                    }
                    SettingDivider()
                    SettingRow(
                        icon = "🌐", label = "Ngôn ngữ", value = language,
                        onClick = { showLang = true }
                    )
                    SettingDivider()
                    SettingRow(
                        icon = "🔄", label = "Chu kỳ làm mới dữ liệu", value = refreshCycle,
                        onClick = { showRefresh = true }
                    )
                }
            }
            Spacer(Modifier.height(16.dp))

            // Section: Thông báo & Cảnh báo sự cố
            SettingSectionLabel("Thông báo & Cảnh báo sự cố")
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    SettingSwitchRow(
                        label = "Thông báo đẩy (Push Notifications)",
                        checked = pushNotif,
                        onCheckedChange = {
                            pushNotif = it
                            prefs.edit().putBoolean("push_notif", it).apply()
                        }
                    )
                    SettingDivider()
                    SettingSwitchRow(
                        label = "Cảnh báo khẩn cấp (Critical Alarms)",
                        checked = criticalAlarm,
                        onCheckedChange = {
                            criticalAlarm = it
                            prefs.edit().putBoolean("critical_alarm", it).apply()
                        }
                    )
                    SettingDivider()
                    SettingSwitchRow(
                        label = "Email thông báo tổng hợp",
                        checked = emailDigest,
                        onCheckedChange = {
                            emailDigest = it
                            prefs.edit().putBoolean("email_digest", it).apply()
                        }
                    )
                }
            }
            Spacer(Modifier.height(16.dp))

            // Section: Bảo mật ứng dụng
            SettingSectionLabel("Bảo mật ứng dụng")
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("👆", fontSize = 18.sp, color = Outline)
                        Spacer(Modifier.width(12.dp))
                        Text(
                            "Khóa bằng sinh trắc học", fontSize = 14.sp, color = OnSurface,
                            modifier = Modifier.weight(1f)
                        )
                        SettingSwitch(
                            checked = biometric,
                            onCheckedChange = {
                                biometric = it
                                prefs.edit().putBoolean("biometric", it).apply()
                            }
                        )
                    }
                    SettingDivider()
                    SettingRow(
                        icon = "🔑", label = "Đổi mật khẩu tài khoản",
                        onClick = { onChangePassword() }
                    )
                    SettingDivider()
                    SettingRow(
                        icon = "📱", label = "Quản lý phiên đăng nhập",
                        value = "2 thiết bị hoạt động",
                        badge = true,
                        onClick = { showSessions = true }
                    )
                }
            }
            Spacer(Modifier.height(16.dp))

            // Section: Thông tin hệ thống
            SettingSectionLabel("Thông tin hệ thống")
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Column(modifier = Modifier.fillMaxWidth()) {
                    SettingRow(
                        icon = "ℹ️", label = "Phiên bản ứng dụng",
                        value = "v2.4.0 (Build 2026.11)"
                    )
                    SettingDivider()
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("🖥️", fontSize = 18.sp, color = Outline)
                        Spacer(Modifier.width(12.dp))
                        Text(
                            "Máy chủ kết nối", fontSize = 14.sp, color = OnSurface,
                            modifier = Modifier.weight(1f)
                        )
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(8.dp).clip(CircleShape).background(PrimaryContainer))
                            Spacer(Modifier.width(6.dp))
                            Text(
                                "gw-hcm-01.lora.internal", fontSize = 12.sp, color = OnSurface,
                                fontFamily = FontFamily.Monospace
                            )
                        }
                    }
                    SettingDivider()
                    SettingRow(
                        icon = "❓", label = "Điều khoản & Hỗ trợ kỹ thuật",
                        onClick = { showSupport = true }
                    )
                }
            }
            Spacer(Modifier.height(24.dp))

            // Logout
            Button(
                onClick = { showLogout = true },
                modifier = Modifier.fillMaxWidth().height(44.dp),
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(containerColor = ErrorContainer, contentColor = OnErrorContainer)
            ) {
                Text("🚪", fontSize = 18.sp)
                Spacer(Modifier.width(8.dp))
                Text("Đăng xuất khỏi tài khoản", fontSize = 14.sp, fontWeight = FontWeight.Medium)
            }
            Spacer(Modifier.height(16.dp))
        }
        AppBottomNav(selectedTab = 3, onTabSelect = onTabSelect)
    }

    if (showLang) {
        AlertDialog(
            onDismissRequest = { showLang = false },
            title = { Text("Chọn ngôn ngữ", fontWeight = FontWeight.Bold, fontSize = 16.sp) },
            text = {
                Column {
                    languages.forEach { item ->
                        Row(
                            modifier = Modifier.fillMaxWidth().clickable {
                                language = item
                                prefs.edit().putString("language", item).apply()
                                showLang = false
                            }.padding(vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(item, fontSize = 14.sp, color = OnSurface, modifier = Modifier.weight(1f))
                            if (item == language) Text("✓", fontSize = 15.sp, color = Primary, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showLang = false }) { Text("Đóng", color = Primary) }
            },
            containerColor = SurfaceCard
        )
    }

    if (showRefresh) {
        AlertDialog(
            onDismissRequest = { showRefresh = false },
            title = { Text("Chu kỳ làm mới dữ liệu", fontWeight = FontWeight.Bold, fontSize = 16.sp) },
            text = {
                Column {
                    refreshOptions.forEach { item ->
                        Row(
                            modifier = Modifier.fillMaxWidth().clickable {
                                refreshCycle = item
                                prefs.edit().putString("refresh_cycle", item).apply()
                                showRefresh = false
                            }.padding(vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(item, fontSize = 14.sp, color = OnSurface, modifier = Modifier.weight(1f))
                            if (item == refreshCycle) Text("✓", fontSize = 15.sp, color = Primary, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showRefresh = false }) { Text("Đóng", color = Primary) }
            },
            containerColor = SurfaceCard
        )
    }

    if (showSessions) {
        AlertDialog(
            onDismissRequest = { showSessions = false },
            title = { Text("Quản lý phiên đăng nhập", fontWeight = FontWeight.Bold, fontSize = 16.sp) },
            text = {
                Column {
                    sessions.forEach { (icon, name, detail) ->
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Box(
                                modifier = Modifier.size(40.dp).clip(CircleShape).background(CardLow),
                                contentAlignment = Alignment.Center
                            ) { Text(icon, fontSize = 18.sp) }
                            Spacer(Modifier.width(10.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(name, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = OnSurface)
                                Text(detail, fontSize = 12.sp, color = OnVariant)
                            }
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    Text(
                        "Demo: Đăng xuất các phiên khác sẽ khả dụng ở bản đầy đủ.",
                        fontSize = 12.sp, color = OnVariant
                    )
                }
            },
            confirmButton = {
                TextButton(onClick = { showSessions = false }) { Text("Đóng", color = Primary) }
            },
            containerColor = SurfaceCard
        )
    }

    if (showSupport) {
        AlertDialog(
            onDismissRequest = { showSupport = false },
            title = { Text("Điều khoản & Hỗ trợ kỹ thuật", fontWeight = FontWeight.Bold, fontSize = 16.sp) },
            text = {
                Column {
                    Text(
                        "Điều khoản sử dụng: Ứng dụng IIoT LoRa Network cung cấp giám sát và điều khiển thiết bị LoRa trong phạm vi nhà máy.",
                        fontSize = 13.sp, color = OnVariant
                    )
                    Spacer(Modifier.height(10.dp))
                    Text(
                        "Hỗ trợ kỹ thuật: Liên hệ Ban Quản lý An toàn & Bảo mật Hệ thống hoặc hotline 1900 6868 (8:00 - 17:00, T2 - T6).",
                        fontSize = 13.sp, color = OnVariant
                    )
                }
            },
            confirmButton = {
                TextButton(onClick = { showSupport = false }) { Text("Đóng", color = Primary) }
            },
            containerColor = SurfaceCard
        )
    }

    if (showLogout) {
        AlertDialog(
            onDismissRequest = { showLogout = false },
            title = { Text("Đăng xuất khỏi tài khoản?", fontWeight = FontWeight.Bold, fontSize = 17.sp) },
            text = {
                Text(
                    "Bạn sẽ cần đăng nhập lại để tiếp tục sử dụng ứng dụng. Các thiết bị đang hoạt động vẫn được giữ nguyên.",
                    fontSize = 13.sp, color = OnVariant
                )
            },
            confirmButton = {
                TextButton(onClick = { showLogout = false; onLogout() }) {
                    Text("Đăng xuất", color = Error, fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showLogout = false }) { Text("Hủy bỏ", color = Primary) }
            },
            containerColor = SurfaceCard
        )
    }
}

@Composable
private fun PasswordResetScreen(
    user: AppUser,
    onBack: () -> Unit,
    onDone: () -> Unit
) {
    BackHandler { onBack() }
    var pwTab by rememberSaveable(user.username) { mutableStateOf(0) }
    var autoIdx by rememberSaveable(user.username) { mutableStateOf(0) }
    var manualPw by rememberSaveable(user.username) { mutableStateOf("") }
    var manualConfirm by rememberSaveable(user.username) { mutableStateOf("") }
    var manualShow by rememberSaveable(user.username) { mutableStateOf(false) }
    var confirmShow by rememberSaveable(user.username) { mutableStateOf(false) }
    var manualError by rememberSaveable { mutableStateOf("") }
    var confirmError by rememberSaveable { mutableStateOf("") }
    var mustChange by rememberSaveable(user.username) { mutableStateOf(true) }
    var sendMail by rememberSaveable(user.username) { mutableStateOf(true) }
    var resetting by rememberSaveable { mutableStateOf(false) }
    var copied by rememberSaveable { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val pwSamples = listOf("K9#mQ2\$pL8*v", "LoRa#94!Xq7@w", "Nd3&vT9\$mK2#a", "Gw8*qP4!bE7^r", "Rx6\$yU1#zC5&e")
    val autoPw = pwSamples[autoIdx % pwSamples.size]
    val initials = user.name.split(" ").takeLast(2).mapNotNull { it.firstOrNull()?.toString() }
        .joinToString("").uppercase().ifEmpty { "U" }

    LaunchedEffect(copied) {
        if (copied) {
            delay(1800)
            copied = false
        }
    }

    fun manualScore(s: String): Int {
        var n = 0
        if (s.length >= 8) n++
        if (s.any { it.isDigit() }) n++
        if (s.any { it.isUpperCase() } && s.any { it.isLowerCase() }) n++
        if (s.any { !it.isLetterOrDigit() }) n++
        return n
    }
    fun manualValid(s: String): String {
        if (s.length < 8) return "Mật khẩu tối thiểu 8 ký tự"
        if (!s.any { it.isDigit() }) return "Mật khẩu phải bao gồm chữ số (0-9)"
        if (!(s.any { it.isUpperCase() } && s.any { it.isLowerCase() })) return "Mật khẩu phải có ký tự in hoa & thường"
        if (!s.any { !it.isLetterOrDigit() }) return "Mật khẩu phải có ký tự đặc biệt (@, #, !)"
        return ""
    }

    Column(modifier = Modifier.fillMaxSize().background(Bg)) {
        AppHeader(onProfileClick = onBack)
        Column(
            modifier = Modifier.weight(1f).verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.clickable { onBack() }
                ) {
                    Text("‹", fontSize = 20.sp, color = Primary, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.width(4.dp))
                    Text("Cài đặt", fontSize = 14.sp, color = Primary, fontWeight = FontWeight.SemiBold)
                }
                Spacer(Modifier.weight(1f))
                Text("Đổi mật khẩu", fontSize = 13.sp, color = OnVariant, fontWeight = FontWeight.Medium)
            }
            Spacer(Modifier.height(8.dp))
            Text("Đổi mật khẩu tài khoản", fontWeight = FontWeight.Bold, fontSize = 22.sp, color = OnSurface)
            Text(
                "Cấp lại thông tin xác thực cho ${user.username}",
                fontSize = 12.sp, color = OnVariant
            )
            Spacer(Modifier.height(12.dp))

            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = SurfaceCard),
                elevation = CardDefaults.cardElevation(2.dp)
            ) {
                Column(modifier = Modifier.fillMaxWidth().padding(12.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(CardLow)
                            .padding(4.dp)
                    ) {
                        listOf(Triple("⚡", "Tự động tạo", 0), Triple("⌨", "Nhập thủ công", 1)).forEach { (icon, label, idx) ->
                            val sel = pwTab == idx
                            Box(
                                modifier = Modifier.weight(1f).clip(RoundedCornerShape(10.dp))
                                    .background(if (sel) Primary else Color.Transparent)
                                    .clickable { if (!resetting) { pwTab = idx; manualError = ""; confirmError = "" } }
                                    .padding(vertical = 10.dp),
                                contentAlignment = Alignment.Center
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(icon, fontSize = 15.sp, color = if (sel) OnPrimary else OnVariant)
                                    Spacer(Modifier.width(4.dp))
                                    Text(
                                        label, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                                        color = if (sel) OnPrimary else OnVariant
                                    )
                                }
                            }
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                    if (pwTab == 0) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("Mật khẩu tạm thời đề xuất", fontSize = 12.sp, color = OnVariant, modifier = Modifier.weight(1f))
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.clickable {
                                    if (!resetting) {
                                        autoIdx = (autoIdx + 1) % pwSamples.size
                                        copied = false
                                    }
                                }
                            ) {
                                Text("⟳", fontSize = 14.sp, color = Primary)
                                Spacer(Modifier.width(4.dp))
                                Text("Đổi mã khác", fontSize = 12.sp, color = Primary, fontWeight = FontWeight.Medium)
                            }
                        }
                        Spacer(Modifier.height(6.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(CardLow)
                                .padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("🔑", fontSize = 18.sp, color = Primary)
                            Spacer(Modifier.width(8.dp))
                            Text(
                                autoPw, fontSize = 15.sp, fontWeight = FontWeight.Bold, color = OnSurface,
                                modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis
                            )
                            Box(
                                modifier = Modifier.clip(RoundedCornerShape(10.dp)).background(PrimaryFixedBright)
                                    .clickable {
                                        clipboard.setText(AnnotatedString(autoPw))
                                        copied = true
                                    }
                                    .padding(horizontal = 10.dp, vertical = 8.dp)
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(if (copied) "✓" else "⧉", fontSize = 13.sp, color = Primary)
                                    Spacer(Modifier.width(4.dp))
                                    Text(
                                        if (copied) "Đã chép!" else "Sao chép",
                                        fontSize = 12.sp, color = Primary, fontWeight = FontWeight.SemiBold
                                    )
                                }
                            }
                        }
                    } else {
                        val condLen = manualPw.length >= 8
                        val condDigit = manualPw.any { it.isDigit() }
                        val condCase = manualPw.any { it.isUpperCase() } && manualPw.any { it.isLowerCase() }
                        val condSpecial = manualPw.any { !it.isLetterOrDigit() }
                        val score = manualScore(manualPw)
                        val levelText = when {
                            manualPw.isEmpty() -> "Chưa nhập"
                            score <= 1 -> "Yếu"
                            score <= 3 -> "Trung bình"
                            else -> "Mạnh (Đạt chuẩn bảo mật)"
                        }
                        val levelColor = when {
                            manualPw.isEmpty() -> OnVariant
                            score <= 1 -> Error
                            score <= 3 -> AmberDark
                            else -> Primary
                        }
                        val confirmOk = manualConfirm.isNotEmpty() && manualConfirm == manualPw
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("Mật khẩu mới", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface, modifier = Modifier.weight(1f))
                            Text(
                                "Gợi ý tạo mẫu", fontSize = 12.sp, color = Primary, fontWeight = FontWeight.Medium,
                                modifier = Modifier.clickable {
                                    if (!resetting) {
                                        val suggest = listOf("LoRaVn@2024Secure!", "LoRa#94!Xq7@w", "K9#mQ2\$pL8*v", "Nd3&vT9\$mK2#a")
                                        val cur = suggest.indexOf(manualPw)
                                        manualPw = suggest[(cur + 1 + suggest.size) % suggest.size]
                                        manualError = ""
                                        confirmError = ""
                                    }
                                }
                            )
                        }
                        Spacer(Modifier.height(6.dp))
                        OutlinedTextField(
                            value = manualPw,
                            onValueChange = { manualPw = it; manualError = "" },
                            placeholder = { Text("Nhập mật khẩu mới...", fontSize = 12.sp) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                            visualTransformation = if (manualShow) VisualTransformation.None else PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                            trailingIcon = {
                                Text(
                                    if (manualShow) "🚫" else "👁", fontSize = 16.sp, color = OnVariant,
                                    modifier = Modifier.clickable { manualShow = !manualShow }
                                )
                            },
                            shape = RoundedCornerShape(10.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedContainerColor = CardLow, unfocusedContainerColor = CardLow,
                                focusedBorderColor = Primary, unfocusedBorderColor = Color.Transparent
                            )
                        )
                        Spacer(Modifier.height(8.dp))
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            for (i in 0 until 4) {
                                val filled = manualPw.isNotEmpty() && i < score.coerceAtLeast(if (manualPw.isNotEmpty()) 1 else 0)
                                Box(
                                    modifier = Modifier.weight(1f).height(6.dp)
                                        .clip(RoundedCornerShape(50))
                                        .background(if (filled) levelColor else Container)
                                )
                            }
                        }
                        Spacer(Modifier.height(4.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("Độ tin cậy:", fontSize = 12.sp, color = OnVariant, modifier = Modifier.weight(1f))
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (score == 4 && manualPw.isNotEmpty()) {
                                    Text("🛡", fontSize = 13.sp, color = Primary)
                                    Spacer(Modifier.width(4.dp))
                                }
                                Text(levelText, fontSize = 12.sp, color = levelColor, fontWeight = FontWeight.Medium)
                            }
                        }
                        if (manualError.isNotEmpty()) {
                            Spacer(Modifier.height(4.dp))
                            Text(manualError, fontSize = 12.sp, color = Error)
                        }
                        Spacer(Modifier.height(10.dp))
                        Text("Xác nhận mật khẩu mới", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                        Spacer(Modifier.height(6.dp))
                        OutlinedTextField(
                            value = manualConfirm,
                            onValueChange = { manualConfirm = it; confirmError = "" },
                            placeholder = { Text("Nhập lại mật khẩu...", fontSize = 12.sp) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                            visualTransformation = if (confirmShow) VisualTransformation.None else PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                            trailingIcon = {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    if (confirmOk) {
                                        Text("✓", fontSize = 15.sp, color = GreenDark)
                                        Spacer(Modifier.width(6.dp))
                                    }
                                    Text(
                                        if (confirmShow) "🚫" else "👁", fontSize = 16.sp, color = OnVariant,
                                        modifier = Modifier.clickable { confirmShow = !confirmShow }
                                    )
                                }
                            },
                            shape = RoundedCornerShape(10.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedContainerColor = CardLow, unfocusedContainerColor = CardLow,
                                focusedBorderColor = Primary, unfocusedBorderColor = Color.Transparent
                            )
                        )
                        if (confirmError.isNotEmpty()) {
                            Spacer(Modifier.height(6.dp))
                            Text(confirmError, fontSize = 12.sp, color = Error)
                        } else if (manualConfirm.isNotEmpty() && !confirmOk) {
                            Spacer(Modifier.height(6.dp))
                            Text("Mật khẩu xác nhận chưa trùng khớp", fontSize = 12.sp, color = Error)
                        }
                        Spacer(Modifier.height(10.dp))
                        Column(
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(CardLow)
                                .padding(12.dp)
                        ) {
                            Text("Yêu cầu bảo mật mật khẩu:", fontSize = 12.sp, color = OnVariant, fontWeight = FontWeight.Medium)
                            Spacer(Modifier.height(6.dp))
                            Row(modifier = Modifier.fillMaxWidth()) {
                                Box(modifier = Modifier.weight(1f)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(if (condLen) "✓" else "○", fontSize = 13.sp, color = if (condLen) Primary else Outline, fontWeight = FontWeight.Bold)
                                        Spacer(Modifier.width(4.dp))
                                        Text("Tối thiểu 8 ký tự", fontSize = 11.sp, color = if (condLen) Primary else OnVariant)
                                    }
                                }
                                Box(modifier = Modifier.weight(1f)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(if (condDigit) "✓" else "○", fontSize = 13.sp, color = if (condDigit) Primary else Outline, fontWeight = FontWeight.Bold)
                                        Spacer(Modifier.width(4.dp))
                                        Text("Bao gồm chữ số (0-9)", fontSize = 11.sp, color = if (condDigit) Primary else OnVariant)
                                    }
                                }
                            }
                            Spacer(Modifier.height(6.dp))
                            Row(modifier = Modifier.fillMaxWidth()) {
                                Box(modifier = Modifier.weight(1f)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(if (condCase) "✓" else "○", fontSize = 13.sp, color = if (condCase) Primary else Outline, fontWeight = FontWeight.Bold)
                                        Spacer(Modifier.width(4.dp))
                                        Text("Ký tự in hoa & thường", fontSize = 11.sp, color = if (condCase) Primary else OnVariant)
                                    }
                                }
                                Box(modifier = Modifier.weight(1f)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(if (condSpecial) "✓" else "○", fontSize = 13.sp, color = if (condSpecial) Primary else Outline, fontWeight = FontWeight.Bold)
                                        Spacer(Modifier.width(4.dp))
                                        Text("Có ký tự đặc biệt (@, #, !)", fontSize = 11.sp, color = if (condSpecial) Primary else OnVariant)
                                    }
                                }
                            }
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable { if (!resetting) mustChange = !mustChange }) {
                        Checkbox(
                            checked = mustChange,
                            onCheckedChange = { if (!resetting) mustChange = it },
                            colors = CheckboxDefaults.colors(checkedColor = Primary, uncheckedColor = Outline, checkmarkColor = OnPrimary)
                        )
                        Text("Bắt buộc đổi mật khẩu ở lần đăng nhập tới", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable { if (!resetting) sendMail = !sendMail }) {
                        Checkbox(
                            checked = sendMail,
                            onCheckedChange = { if (!resetting) sendMail = it },
                            colors = CheckboxDefaults.colors(checkedColor = Primary, uncheckedColor = Outline, checkmarkColor = OnPrimary)
                        )
                        Text("Gửi thông tin mật khẩu qua email định danh", fontSize = 13.sp, fontWeight = FontWeight.Medium, color = OnSurface)
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
            Button(
                onClick = {
                    if (resetting) return@Button
                    if (pwTab == 1) {
                        val err = manualValid(manualPw)
                        if (err.isNotEmpty()) {
                            manualError = err
                            return@Button
                        }
                        if (manualConfirm != manualPw) {
                            confirmError = "Mật khẩu xác nhận chưa trùng khớp"
                            return@Button
                        }
                    }
                    resetting = true
                    scope.launch {
                        delay(800)
                        resetting = false
                        Toast.makeText(ctx, "Đặt lại mật khẩu thành công", Toast.LENGTH_SHORT).show()
                        onDone()
                    }
                },
                enabled = !resetting,
                modifier = Modifier.fillMaxWidth().height(48.dp),
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(containerColor = PrimaryContainer, contentColor = OnPrimaryContainer)
            ) {
                if (resetting) {
                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = OnPrimaryContainer)
                    Spacer(Modifier.width(6.dp))
                    Text("Đang xử lý...", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                } else {
                    Text("🔑", fontSize = 15.sp)
                    Spacer(Modifier.width(6.dp))
                    Text("Xác nhận đặt lại", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun SettingSectionLabel(text: String) {
    Text(
        text.uppercase(Locale.getDefault()),
        fontSize = 12.sp, fontWeight = FontWeight.Medium,
        color = OnVariant,
        modifier = Modifier.padding(start = 4.dp, bottom = 4.dp)
    )
}

@Composable
private fun SettingDivider() {
    HorizontalDivider(
        modifier = Modifier.padding(horizontal = 12.dp),
        thickness = 1.dp,
        color = SurfaceHigh
    )
}

@Composable
private fun SettingRow(
    icon: String,
    label: String,
    value: String? = null,
    badge: Boolean = false,
    onClick: (() -> Unit)? = null
) {
    Row(
        modifier = Modifier.fillMaxWidth()
            .then(if (onClick != null) Modifier.clickable { onClick() } else Modifier)
            .padding(horizontal = 12.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(icon, fontSize = 18.sp, color = Outline)
        Spacer(Modifier.width(12.dp))
        Text(
            label, fontSize = 14.sp, color = OnSurface,
            modifier = Modifier.weight(1f),
            maxLines = 2, overflow = TextOverflow.Ellipsis
        )
        if (value != null) {
            if (badge) {
                Box(
                    modifier = Modifier.clip(RoundedCornerShape(50)).background(SurfaceHigh)
                        .padding(horizontal = 8.dp, vertical = 2.dp)
                ) { Text(value, fontSize = 12.sp, color = OnSurface) }
            } else {
                Text(value, fontSize = 12.sp, color = OnVariant)
            }
            Spacer(Modifier.width(4.dp))
        }
        if (onClick != null) Text("›", fontSize = 18.sp, color = OnVariant)
    }
}

@Composable
private fun SettingSwitchRow(
    label: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit
) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            label, fontSize = 14.sp, color = OnSurface,
            modifier = Modifier.weight(1f),
            maxLines = 2, overflow = TextOverflow.Ellipsis
        )
        Spacer(Modifier.width(12.dp))
        SettingSwitch(checked = checked, onCheckedChange = onCheckedChange)
    }
}

@Composable
private fun SettingSwitch(checked: Boolean, onCheckedChange: (Boolean) -> Unit) {
    Box(
        modifier = Modifier
            .size(width = 48.dp, height = 24.dp)
            .clip(RoundedCornerShape(50))
            .background(if (checked) PrimaryContainer else SurfaceHighest)
            .clickable { onCheckedChange(!checked) }
            .padding(2.dp),
        contentAlignment = if (checked) Alignment.CenterEnd else Alignment.CenterStart
    ) {
        Box(
            modifier = Modifier.size(20.dp).clip(CircleShape).background(SwitchThumb)
        )
    }
}

private val WarningOrange: Color get() = AppThemeState.palette.WarningOrange
private val Tertiary: Color get() = AppThemeState.palette.Tertiary
private val TertiaryContainer: Color get() = AppThemeState.palette.TertiaryContainer
private val OnTertiaryFixed: Color get() = AppThemeState.palette.OnTertiaryFixed
private val OnErrorContainer: Color get() = AppThemeState.palette.OnErrorContainer
private val SurfaceHigh: Color get() = AppThemeState.palette.SurfaceHigh
private val SurfaceHighest: Color get() = AppThemeState.palette.SurfaceHighest
private val OnPrimaryFixed: Color get() = AppThemeState.palette.OnPrimaryFixed
private val Emerald: Color get() = AppThemeState.palette.Emerald
private val ErrorContainer: Color get() = AppThemeState.palette.ErrorContainer
private val TertiaryFixed: Color get() = AppThemeState.palette.TertiaryFixed
private val MutedGray: Color get() = AppThemeState.palette.MutedGray
private val PrimaryContainer: Color get() = AppThemeState.palette.PrimaryContainer
private val Amber: Color get() = AppThemeState.palette.Amber
private val AmberDark: Color get() = AppThemeState.palette.AmberDark
private val AmberSoft: Color get() = AppThemeState.palette.AmberSoft
private val GreenSoft: Color get() = AppThemeState.palette.GreenSoft
private val GreenDark: Color get() = AppThemeState.palette.GreenDark
private val SurfaceCard: Color get() = AppThemeState.palette.SurfaceCard
private val OnPrimary: Color get() = AppThemeState.palette.OnPrimary
private val OnPrimaryContainer: Color get() = AppThemeState.palette.OnPrimaryContainer
private val OnError: Color get() = AppThemeState.palette.OnError
private val OutlineVariant: Color get() = AppThemeState.palette.OutlineVariant
private val ChartOnPrimary: Color get() = AppThemeState.palette.ChartOnPrimary
private val SelectedSoft: Color get() = AppThemeState.palette.SelectedSoft
private val SegmentSelected: Color get() = AppThemeState.palette.SegmentSelected
private val PrimaryFixedBright: Color get() = AppThemeState.palette.PrimaryFixedBright
private val TooltipAccent: Color get() = AppThemeState.palette.TooltipAccent
private val TooltipNormal: Color get() = AppThemeState.palette.TooltipNormal
private val Ink: Color get() = AppThemeState.palette.Ink
private val OnInk: Color get() = AppThemeState.palette.OnInk
private val Scrim: Color get() = AppThemeState.palette.Scrim
private val ErrorSoft: Color get() = AppThemeState.palette.ErrorSoft
private val SecondaryFixed: Color get() = AppThemeState.palette.SecondaryFixed
private val OnGreenSoft: Color get() = AppThemeState.palette.OnGreenSoft
private val OnTertiary: Color get() = AppThemeState.palette.OnTertiary
private val SwitchThumb: Color get() = AppThemeState.palette.SwitchThumb

@Preview(showBackground = true)
@Composable
fun LoginPreview() {
    LORAAPPTheme(themeMode = THEME_LIGHT) { AppRoot() }
}
