package dev.opi.android

import android.content.Context

internal val Context.engineHome get() = checkNotNull(getExternalFilesDir(null))
