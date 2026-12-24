import Foundation
import os

enum Storage {
  private static let log = Logger(subsystem: "dev.ciranda.capy.watchkitapp", category: "storage")

  // the App Group's container, nil without it: never the app's own folder, which the extension wouldn't see
  // readable after first unlock (pushes open on a locked watch), never backed up (it holds the keys)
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
      log.fault("the storage folder is in backups: \(error.localizedDescription, privacy: .public)")
    }
    return folder
  }

  // the worklet's corestore: out of the App Group, where its lock gets the app killed as it is suspended (0xdead10cc)
  static func store() -> URL? {
    do {
      var folder = try FileManager.default.url(
        for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
      ).appendingPathComponent("capy", isDirectory: true)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      do {
        try folder.setResourceValues(values)
      } catch {
        log.fault("the store's folder is backed up: \(error.localizedDescription, privacy: .public)")
      }
      return folder.appendingPathComponent("store", isDirectory: true)
    } catch {
      log.fault("the store's folder wasn't made: \(error.localizedDescription, privacy: .public)")
      return nil
    }
  }

  // the worklet's watch.json: written once a link is kept, gone with an erase
  static func linked(in folder: URL) -> Bool {
    FileManager.default.fileExists(atPath: folder.appendingPathComponent("watch.json").path)
  }
}
