import Foundation
import os

// Where the app's worklet keeps the watch (watch.json and its store): the App Group's container,
// so the notification extension's worklet reads the same watch.json. nil when that container is
// missing (the entitlement or the group's name is wrong): never a folder of the app's own, which
// the extension would never see. Readable after the first unlock, as the extension opens pushes
// on a locked watch, and never in a backup: it holds the device key and the prekeys
enum Storage {
  private static let log = Logger(subsystem: "dev.ciranda.capywatch", category: "storage")

  static var folder: URL? {
    let group = Bundle.main.object(forInfoDictionaryKey: "CapyAppGroup") as? String ?? ""
    guard let base = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else {
      log.fault("no container for the App Group \(group, privacy: .public): check CapyAppGroup and the entitlements")
      return nil
    }
    var folder = base.appendingPathComponent("capy", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    } catch {
      log.fault("the storage folder wasn't made: \(error.localizedDescription, privacy: .public)")
      return nil
    }
    do {
      try FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: folder.path)
    } catch {
      log.error("the storage folder's protection: \(error.localizedDescription, privacy: .public)")
    }
    do {
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try folder.setResourceValues(values)
    } catch {
      log.error("the storage folder is in backups: \(error.localizedDescription, privacy: .public)")
    }
    return folder
  }
}
