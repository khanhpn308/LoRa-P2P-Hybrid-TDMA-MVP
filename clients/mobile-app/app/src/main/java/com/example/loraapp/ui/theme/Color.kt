package com.example.loraapp.ui.theme

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

val Purple80 = Color(0xFFD0BCFF)
val PurpleGrey80 = Color(0xFFCCC2DC)
val Pink80 = Color(0xFFEFB8C8)

val Purple40 = Color(0xFF6650a4)
val PurpleGrey40 = Color(0xFF625b71)
val Pink40 = Color(0xFF7D5260)

/**
 * Bảng màu dùng chung cho toàn ứng dụng (Light / Dark).
 * Tên thuộc tính giữ nguyên theo bảng màu trong HTML tham chiếu để dễ ánh xạ.
 */
data class AppPalette(
    // Primary
    val Primary: Color,
    val OnPrimary: Color,
    val PrimaryContainer: Color,
    val OnPrimaryContainer: Color,
    val PrimaryDark: Color,
    val PrimaryFixed: Color,
    val OnPrimaryFixed: Color,
    val SecondaryFixed: Color,
    val OnSecondaryFixed: Color,
    val ChartOnPrimary: Color,
    // Surfaces
    val Bg: Color,
    val Surface: Color,
    val SurfaceCard: Color,
    val CardLow: Color,
    val Container: Color,
    val SurfaceHigh: Color,
    val SurfaceHighest: Color,
    // On surfaces
    val OnSurface: Color,
    val OnVariant: Color,
    val Outline: Color,
    val OutlineVariant: Color,
    // Error
    val Error: Color,
    val OnError: Color,
    val ErrorContainer: Color,
    val OnErrorContainer: Color,
    val ErrorSoft: Color,
    // Trạng thái
    val Green: Color,
    val GreenDark: Color,
    val GreenSoft: Color,
    val OnGreenSoft: Color,
    val Amber: Color,
    val AmberDark: Color,
    val AmberSoft: Color,
    val Emerald: Color,
    val MutedGray: Color,
    // Tertiary
    val Tertiary: Color,
    val OnTertiary: Color,
    val TertiaryContainer: Color,
    val OnTertiaryFixed: Color,
    val TertiaryFixed: Color,
    val WarningOrange: Color,
    val SelectedSoft: Color,
    val SegmentSelected: Color,
    val PrimaryFixedBright: Color,
    val TooltipAccent: Color,
    val TooltipNormal: Color,
    // Khác
    val Ink: Color,
    val OnInk: Color,
    val SwitchThumb: Color,
    val Scrim: Color
)

val LightAppColors = AppPalette(
    Primary = Color(0xFF004AC6),
    OnPrimary = Color(0xFFFFFFFF),
    PrimaryContainer = Color(0xFF2563EB),
    OnPrimaryContainer = Color(0xFFFFFFFF),
    PrimaryDark = Color(0xFF1D4ED8),
    PrimaryFixed = Color(0xFFDBE1FF),
    OnPrimaryFixed = Color(0xFF00174B),
    SecondaryFixed = Color(0xFFDCE1FF),
    OnSecondaryFixed = Color(0xFF001551),
    ChartOnPrimary = Color(0xFF2563EB),
    Bg = Color(0xFFFAF8FF),
    Surface = Color(0xFFFAF8FF),
    SurfaceCard = Color(0xFFFFFFFF),
    CardLow = Color(0xFFF2F3FF),
    Container = Color(0xFFEAEDFF),
    SurfaceHigh = Color(0xFFE2E7FF),
    SurfaceHighest = Color(0xFFDAE2FD),
    OnSurface = Color(0xFF131B2E),
    OnVariant = Color(0xFF434655),
    Outline = Color(0xFF737686),
    OutlineVariant = Color(0xFFC3C6D7),
    Error = Color(0xFFBA1A1A),
    OnError = Color(0xFFFFFFFF),
    ErrorContainer = Color(0xFFFFDAD6),
    OnErrorContainer = Color(0xFF93000A),
    ErrorSoft = Color(0xFFFFB4AB),
    Green = Color(0xFF16A34A),
    GreenDark = Color(0xFF15803D),
    GreenSoft = Color(0xFFDCFCE7),
    OnGreenSoft = Color(0xFF1B7A3D),
    Amber = Color(0xFFF59E0B),
    AmberDark = Color(0xFF92400E),
    AmberSoft = Color(0xFFFEF3C7),
    Emerald = Color(0xFF10B981),
    MutedGray = Color(0xFF9AA0AE),
    Tertiary = Color(0xFF943700),
    OnTertiary = Color(0xFFFFFFFF),
    TertiaryContainer = Color(0xFFBC4800),
    OnTertiaryFixed = Color(0xFF360F00),
    TertiaryFixed = Color(0xFFFFDBCD),
    WarningOrange = Color(0xFFBC4800),
    SelectedSoft = Color(0xFFEDF3FF),
    SegmentSelected = Color(0xFFFFFFFF),
    PrimaryFixedBright = Color(0xFFDBE1FF),
    TooltipAccent = Color(0xFFFFB4AB),
    TooltipNormal = Color(0xFFB4C5FF),
    Ink = Color(0xFF131B2E),
    OnInk = Color(0xFFFFFFFF),
    SwitchThumb = Color(0xFFFFFFFF),
    Scrim = Color(0xFF0F172A)
)

val DarkAppColors = AppPalette(
    Primary = Color(0xFFA9C7FF),
    OnPrimary = Color(0xFF002E6F),
    PrimaryContainer = Color(0xFF2F6BD8),
    OnPrimaryContainer = Color(0xFFFFFFFF),
    PrimaryDark = Color(0xFFA9C7FF),
    PrimaryFixed = Color(0xFF1E3358),
    OnPrimaryFixed = Color(0xFFD3E3FD),
    SecondaryFixed = Color(0xFF233A63),
    OnSecondaryFixed = Color(0xFFD3E3FD),
    ChartOnPrimary = Color(0xFF6EA8FE),
    Bg = Color(0xFF0F1115),
    Surface = Color(0xFF0F1115),
    SurfaceCard = Color(0xFF171A21),
    CardLow = Color(0xFF1A1D26),
    Container = Color(0xFF232733),
    SurfaceHigh = Color(0xFF2A2E3A),
    SurfaceHighest = Color(0xFF333849),
    OnSurface = Color(0xFFE3E6EE),
    OnVariant = Color(0xFFC2C5D2),
    Outline = Color(0xFF8E90A0),
    OutlineVariant = Color(0xFF3A3E4C),
    Error = Color(0xFFFFB4AB),
    OnError = Color(0xFF690005),
    ErrorContainer = Color(0xFF93000A),
    OnErrorContainer = Color(0xFFFFDAD6),
    ErrorSoft = Color(0xFFFFB4AB),
    Green = Color(0xFF6EDB9A),
    GreenDark = Color(0xFF6EDB9A),
    GreenSoft = Color(0xFF14331F),
    OnGreenSoft = Color(0xFFA7F3C4),
    Amber = Color(0xFFFBBF24),
    AmberDark = Color(0xFFFCD34D),
    AmberSoft = Color(0xFF3B2E0A),
    Emerald = Color(0xFF34D399),
    MutedGray = Color(0xFF8A8FA0),
    Tertiary = Color(0xFFFFB59B),
    OnTertiary = Color(0xFF5C1A00),
    TertiaryContainer = Color(0xFF8C3200),
    OnTertiaryFixed = Color(0xFFFFDBCD),
    TertiaryFixed = Color(0xFF5C1A00),
    WarningOrange = Color(0xFFFFB59B),
    SelectedSoft = Color(0xFF1E3358),
    SegmentSelected = Color(0xFF333849),
    PrimaryFixedBright = Color(0xFF2B4C86),
    TooltipAccent = Color(0xFFFFB4AB),
    TooltipNormal = Color(0xFFB4C5FF),
    Ink = Color(0xFF2A2E3A),
    OnInk = Color(0xFFE3E6EE),
    SwitchThumb = Color(0xFFE3E6EE),
    Scrim = Color(0xFF000000)
)

val LocalAppColors = staticCompositionLocalOf { LightAppColors }
