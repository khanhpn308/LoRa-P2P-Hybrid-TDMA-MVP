package com.example.loraapp.ui.theme

import android.app.Activity
import android.content.Context
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat

const val PREFS_NAME = "lora_settings"
const val KEY_THEME_MODE = "theme_mode"

const val THEME_LIGHT = 0
const val THEME_DARK = 1
const val THEME_SYSTEM = 2

fun readThemeMode(context: Context): Int =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .getInt(KEY_THEME_MODE, THEME_LIGHT)

fun writeThemeMode(context: Context, mode: Int) {
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit().putInt(KEY_THEME_MODE, mode).apply()
}

/**
 * Holder dùng chung cho màn hình Setting: đổi theme tức thì toàn app.
 * Màu được đọc qua các hằng số cấp cao (Primary, Bg, ...) nên không cần sửa từng screen.
 */
object AppThemeState {
    var mode: Int by mutableStateOf(THEME_LIGHT)
        internal set

    var palette: AppPalette by mutableStateOf(LightAppColors)
        internal set

    fun setMode(newMode: Int, darkFromSystem: Boolean) {
        val newPalette = when (newMode) {
            THEME_LIGHT -> LightAppColors
            THEME_DARK -> DarkAppColors
            else -> if (darkFromSystem) DarkAppColors else LightAppColors
        }
        if (mode == newMode && palette === newPalette) return
        mode = newMode
        palette = newPalette
    }
}

private fun lightScheme(c: AppPalette) = lightColorScheme(
    primary = c.Primary,
    onPrimary = c.OnPrimary,
    primaryContainer = c.PrimaryContainer,
    onPrimaryContainer = c.OnPrimaryContainer,
    secondary = c.PrimaryDark,
    onSecondary = c.OnPrimary,
    secondaryContainer = c.Container,
    onSecondaryContainer = c.OnSurface,
    tertiary = c.Tertiary,
    onTertiary = c.OnPrimary,
    tertiaryContainer = c.TertiaryFixed,
    onTertiaryContainer = c.OnTertiaryFixed,
    background = c.Bg,
    onBackground = c.OnSurface,
    surface = c.Surface,
    onSurface = c.OnSurface,
    surfaceVariant = c.Container,
    onSurfaceVariant = c.OnVariant,
    surfaceContainerLowest = c.SurfaceCard,
    surfaceContainerLow = c.CardLow,
    surfaceContainer = c.Container,
    surfaceContainerHigh = c.SurfaceHigh,
    surfaceContainerHighest = c.SurfaceHighest,
    outline = c.Outline,
    outlineVariant = c.OutlineVariant,
    error = c.Error,
    onError = c.OnError,
    errorContainer = c.ErrorContainer,
    onErrorContainer = c.OnErrorContainer,
    scrim = c.Scrim
)

private fun darkScheme(c: AppPalette) = darkColorScheme(
    primary = c.Primary,
    onPrimary = c.OnPrimary,
    primaryContainer = c.PrimaryContainer,
    onPrimaryContainer = c.OnPrimaryContainer,
    secondary = c.PrimaryDark,
    onSecondary = c.OnPrimary,
    secondaryContainer = c.Container,
    onSecondaryContainer = c.OnSurface,
    tertiary = c.Tertiary,
    onTertiary = c.OnPrimary,
    tertiaryContainer = c.TertiaryFixed,
    onTertiaryContainer = c.OnTertiaryFixed,
    background = c.Bg,
    onBackground = c.OnSurface,
    surface = c.Surface,
    onSurface = c.OnSurface,
    surfaceVariant = c.Container,
    onSurfaceVariant = c.OnVariant,
    surfaceContainerLowest = c.SurfaceCard,
    surfaceContainerLow = c.CardLow,
    surfaceContainer = c.Container,
    surfaceContainerHigh = c.SurfaceHigh,
    surfaceContainerHighest = c.SurfaceHighest,
    outline = c.Outline,
    outlineVariant = c.OutlineVariant,
    error = c.Error,
    onError = c.OnError,
    errorContainer = c.ErrorContainer,
    onErrorContainer = c.OnErrorContainer,
    scrim = c.Scrim
)

@Composable
fun LORAAPPTheme(
    themeMode: Int = THEME_SYSTEM,
    content: @Composable () -> Unit
) {
    val systemDark = isSystemInDarkTheme()
    val darkTheme = when (themeMode) {
        THEME_LIGHT -> false
        THEME_DARK -> true
        else -> systemDark
    }
    // Palette là nguồn sự thật duy nhất: đọc từ AppThemeState để đổi tức thì toàn app.
    val colors = AppThemeState.palette

    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = (view.context as? Activity)?.window ?: return@SideEffect
            WindowCompat.getInsetsController(window, view).isAppearanceLightStatusBars = !darkTheme
            WindowCompat.getInsetsController(window, view).isAppearanceLightNavigationBars = !darkTheme
        }
    }

    MaterialTheme(
        colorScheme = if (darkTheme) darkScheme(colors) else lightScheme(colors),
        typography = Typography,
        content = {
            CompositionLocalProvider(LocalAppColors provides colors) {
                content()
            }
        }
    )
}

/** Màu ứng dụng hiện tại (phản ứng với theme đang chọn). */
val AppThemeColors: AppPalette
    @Composable get() = LocalAppColors.current

@Composable
fun rememberAppColors(): AppPalette = LocalAppColors.current
