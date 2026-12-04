import AppKit
import MasqKit
import UserNotifications

/// Tells the person, through the Mac's own notifications, what a run did while they were elsewhere.
/// macOS shows these only while Masq isn't the app in front, which is when they are wanted.
@MainActor enum Notifier {
    private static var asked = false
    /// Only a real app can notify: the check tools run without a bundle, and the notification centre needs one.
    private static var able: Bool { Bundle.main.bundleIdentifier != nil }

    /// Asks for leave to notify. macOS puts its own question to the person, the first time only.
    static func prepare() {
        guard able, !asked else { return }
        asked = true
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    static func post(_ news: RunNews) {
        guard able else { return }
        prepare()
        let content = UNMutableNotificationContent()
        content.title = news.title
        content.body = news.body
        content.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: news.id, content: content, trigger: nil))
        if !NSApp.isActive { NSApp.requestUserAttention(.informationalRequest) }      // the Dock icon too, if notifications are off
    }
}
