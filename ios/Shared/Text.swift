import Foundation

/// Text the App itself shows, zh or en by the phone's first language (the page has its own i18n).
func L(_ zh: String, _ en: String) -> String {
    (Locale.preferredLanguages.first ?? "en").hasPrefix("zh") ? zh : en
}
