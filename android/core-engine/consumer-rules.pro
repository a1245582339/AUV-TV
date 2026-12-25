# Keep UniFFI JNA & TVBox Spider base classes intact under R8
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-keep class uniffi.auv_core_ffi.** { *; }
-keep class com.github.catvod.** { *; }
-keep class com.auv.core.** { *; }
