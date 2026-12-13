package dev.inkshine.app

import android.content.Context
import android.content.res.Configuration
import org.json.JSONObject

object ThemeManager {
  fun isSystemDark(context: Context): Boolean {
    val mask = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    return mask == Configuration.UI_MODE_NIGHT_YES
  }

  fun paletteForPreference(preference: String, systemDark: Boolean): JSONObject {
    val useLight = when (preference) {
      "light" -> true
      "dark" -> false
      else -> !systemDark
    }
    return if (useLight) lightPalette() else darkPalette()
  }

  fun darkPalette(): JSONObject = JSONObject().apply {
    put("name", "Inkshine Dark")
    put("mode", "dark")
    put("background", "#181a1f")
    put("surface", "#21252b")
    put("surfaceElevated", "#2c313c")
    put("border", "#343a46")
    put("foreground", "#dcdfe4")
    put("mutedForeground", "#8b93a2")
    put("accent", "#61afef")
    put("selection", "#3e4451")
    put("red", "#e06c75")
    put("yellow", "#e5c07b")
    put("green", "#98c379")
    put("cyan", "#56b6c2")
    put("blue", "#61afef")
    put("magenta", "#c678dd")
    put("orange", "#d19a66")
  }

  fun lightPalette(): JSONObject = JSONObject().apply {
    put("name", "Inkshine Light")
    put("mode", "light")
    put("background", "#fafafa")
    put("surface", "#f0f1f4")
    put("surfaceElevated", "#e4e6ec")
    put("border", "#d5d8e0")
    put("foreground", "#23262e")
    put("mutedForeground", "#636a78")
    put("accent", "#2563eb")
    put("selection", "#bfdbfe")
    put("red", "#dc2626")
    put("yellow", "#b45309")
    put("green", "#15803d")
    put("cyan", "#0e7490")
    put("blue", "#2563eb")
    put("magenta", "#9333ea")
    put("orange", "#c2410c")
  }
}
