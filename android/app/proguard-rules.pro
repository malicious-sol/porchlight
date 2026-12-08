# Libraries ship their own rules. Keep stack traces readable.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
# FFmpeg audio decoder: loaded by reflection from DefaultRenderersFactory, with native methods.
-keep class androidx.media3.decoder.ffmpeg.** { *; }
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
