package io.github.zbysir.gerdr

import java.util.Locale

/**
 * The phone's language: zh or en, for the words written in code (notifications, the widget, the App's own screens; what
 * sits in res/values(-zh)/strings.xml goes by the same rule). The page inside has its own i18n.
 */
internal fun L(zh: String, en: String) = if (Locale.getDefault().language == "zh") zh else en
