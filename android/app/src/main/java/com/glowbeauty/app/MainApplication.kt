package com.glowbeauty.app

import android.app.Application
import android.content.Context
import android.preference.PreferenceManager
import java.io.File

import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.ReactPackage
import com.facebook.react.ReactHost
import com.facebook.react.common.ReleaseLevel
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint
import com.facebook.react.defaults.DefaultReactHost

@OptIn(UnstableReactNativeAPI::class)
class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    DefaultReactHost.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here, for example:
          // add(MyReactNativePackage())
          add(DepthApiPackage())
        },
      jsBundleFilePath = resolveOtaBundleFile(applicationContext)
    )
  }

  /**
   * OTA (over-the-air) JS bundle resolution.
   *
   * If a previously downloaded update exists in the app's external files
   * directory (`ota/index.android.bundle`), load it instead of the embedded
   * bundle. A launch counter guards against a bad update: the counter is
   * incremented on every cold start that uses the OTA bundle and cleared by
   * JavaScript once the app mounts successfully (see markLaunchSuccess in
   * src/services/otaUpdate.ts). After 3 failed starts the OTA bundle is
   * deleted and the app falls back to the embedded bundle.
   */
  private fun resolveOtaBundleFile(context: Context): String? {
    if (BuildConfig.DEBUG) {
      return null
    }
    val otaDir = File(context.getExternalFilesDir(null), "ota")
    val bundle = File(otaDir, "index.android.bundle")
    if (!bundle.exists()) {
      return null
    }
    val counterFile = File(otaDir, "launch_count.txt")
    val count = try {
      counterFile.readText().trim().toInt()
    } catch (e: Exception) {
      0
    }
    if (count >= 3) {
      bundle.delete()
      counterFile.delete()
      return null
    }
    try {
      counterFile.writeText((count + 1).toString())
    } catch (e: Exception) {
      // Read-only storage: still load the OTA bundle.
    }
    return bundle.absolutePath
  }

  override fun onCreate() {
    super.onCreate()
    PreferenceManager.getDefaultSharedPreferences(this)
      .edit()
      .putString("debug_http_host", "192.168.1.106:8081")
      .apply()
    DefaultNewArchitectureEntryPoint.releaseLevel = try {
      ReleaseLevel.valueOf(BuildConfig.REACT_NATIVE_RELEASE_LEVEL.uppercase())
    } catch (e: IllegalArgumentException) {
      ReleaseLevel.STABLE
    }
    loadReactNative(this)
  }
}
