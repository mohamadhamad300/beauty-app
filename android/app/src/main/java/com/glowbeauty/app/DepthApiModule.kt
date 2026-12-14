package com.glowbeauty.app

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.google.ar.core.ArCoreApk
import com.google.ar.core.Config
import com.google.ar.core.Session

class DepthApiModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  override fun getName() = "DepthApi"

  @ReactMethod
  fun getAvailability(promise: Promise) {
    try {
      val availability = ArCoreApk.getInstance().checkAvailability(reactApplicationContext)
      val supported = availability.isSupported
      var depthSupported = false
      var rawDepthSupported = false
      if (supported) {
        try {
          val session = Session(reactApplicationContext)
          depthSupported = session.isDepthModeSupported(Config.DepthMode.AUTOMATIC)
          rawDepthSupported = session.isDepthModeSupported(Config.DepthMode.RAW_DEPTH_ONLY)
          session.close()
        } catch (_: Exception) {
          // Device may support ARCore but not depth modes; keep fallback.
        }
      }
      val map = Arguments.createMap()
      map.putBoolean("arcoreSupported", supported)
      map.putBoolean("depthSupported", depthSupported)
      map.putBoolean("rawDepthSupported", rawDepthSupported)
      map.putString(
        "provider",
        when {
          depthSupported -> "arcore-depth"
          rawDepthSupported -> "arcore-raw-depth"
          else -> "landmark-z"
        }
      )
      promise.resolve(map)
    } catch (e: Exception) {
      val map = Arguments.createMap()
      map.putBoolean("arcoreSupported", false)
      map.putBoolean("depthSupported", false)
      map.putBoolean("rawDepthSupported", false)
      map.putString("provider", "landmark-z")
      map.putString("error", e.message ?: "unknown")
      promise.resolve(map)
    }
  }
}
