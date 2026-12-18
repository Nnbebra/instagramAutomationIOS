import Photos
import SwiftUI
import AVFoundation
import CoreGraphics
import CryptoKit
import UIKit

private final class MediaInventoryCancellationToken {
    private let lock = NSLock()
    private var cancelled = false

    func cancel() {
        lock.lock()
        cancelled = true
        lock.unlock()
    }

    var isCancelled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return cancelled
    }
}

private final class MediaInventoryResult<Value> {
    private let lock = NSLock()
    private let ready = DispatchSemaphore(value: 0)
    private var value: Value?

    func resolve(_ result: Value) {
        lock.lock()
        defer { lock.unlock() }
        guard value == nil else { return }
        value = result
        ready.signal()
    }

    func wait(until deadline: Date, cancellation: MediaInventoryCancellationToken) -> Value? {
        while !cancellation.isCancelled && Date() < deadline {
            if ready.wait(timeout: .now() + .milliseconds(150)) == .success {
                lock.lock()
                defer { lock.unlock() }
                return value
            }
        }
        return nil
    }
}

private func transferEndpoint(_ baseURL: URL, path: String) -> URL {
    var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
    components.path = path
    return components.url!
}

private func sha256Hex(fileAt url: URL) throws -> String {
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }
    var hasher = SHA256()
    while let chunk = try handle.read(upToCount: 1024 * 1024), !chunk.isEmpty {
        hasher.update(data: chunk)
    }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
}

private enum MediaInventoryScope {
    case fullLibrary
    case album(PHAssetCollection)
    case recentVideos(Int)

    var manifest: [String: Any] {
        switch self {
        case .fullLibrary:
            return ["kind": "full-library"]
        case .album(let collection):
            return ["kind": "album", "localIdentifier": collection.localIdentifier,
                    "title": collection.localizedTitle ?? ""]
        case .recentVideos(let count):
            return ["kind": "recent-videos", "count": count]
        }
    }

    func videos() -> PHFetchResult<PHAsset> {
        switch self {
        case .fullLibrary:
            return PHAsset.fetchAssets(with: .video, options: nil)
        case .album(let collection):
            let options = PHFetchOptions()
            options.predicate = NSPredicate(format: "mediaType == %d", PHAssetMediaType.video.rawValue)
            return PHAsset.fetchAssets(in: collection, options: options)
        case .recentVideos(let count):
            let options = PHFetchOptions()
            options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
            options.fetchLimit = count
            return PHAsset.fetchAssets(with: .video, options: options)
        }
    }

    func hasStableRecentBoundary() -> Bool {
        guard case .recentVideos(let count) = self else { return true }
        let options = PHFetchOptions()
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        options.fetchLimit = count + 1
        let boundary = PHAsset.fetchAssets(with: .video, options: options)
        if boundary.count <= count { return true }
        guard let lastIncluded = boundary.object(at: count - 1).creationDate,
              let firstExcluded = boundary.object(at: count).creationDate else { return false }
        return lastIncluded > firstExcluded
    }
}

@main
struct MediaSeederApp: App {
    var body: some Scene {
        WindowGroup {
            MediaSeederView()
        }
    }
}

struct MediaSeederView: View {
    @State private var status = "idle"
    @State private var importedFile = ""
    @State private var inventoryStatus = "not-scanned"
    @State private var copiedLinkStatus = "not-read"
    @State private var inventoryCancellation = MediaInventoryCancellationToken()
    @State private var exportStatus = "not-exported"
    @State private var exportCancellation = MediaInventoryCancellationToken()
    @State private var exportRequestDownloaded = false
    @State private var inventoryUploadStatus = "not-requested"
    @State private var inventoryCacheStatus = "not-requested"

    private func resolvedInventoryScope() -> MediaInventoryScope? {
        let arguments = ProcessInfo.processInfo.arguments
        let ids = arguments.filter { $0.hasPrefix("--inventory-album-id=") }
        let titles = arguments.filter { $0.hasPrefix("--inventory-album-title=") }
        let recent = arguments.filter { $0.hasPrefix("--inventory-recent-count=") }
        if !recent.isEmpty {
            guard ids.isEmpty, titles.isEmpty, recent.count == 1,
                  let rawCount = recent.first?.split(separator: "=", maxSplits: 1).last,
                  let count = Int(rawCount), (15...20).contains(count) else { return nil }
            return .recentVideos(count)
        }
        guard !ids.isEmpty || !titles.isEmpty else { return .fullLibrary }
        guard ids.count == 1, titles.count == 1,
              let id = ids.first?.split(separator: "=", maxSplits: 1).last.map(String.init),
              let title = titles.first?.split(separator: "=", maxSplits: 1).last.map(String.init),
              !id.isEmpty, id.count <= 128, !title.isEmpty, title.count <= 100,
              title == title.trimmingCharacters(in: .whitespacesAndNewlines),
              !id.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }),
              !title.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else { return nil }
        let matches = PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [id], options: nil)
        guard matches.count == 1, let collection = matches.firstObject,
              collection.assetCollectionType == .album, collection.localizedTitle == title else { return nil }
        // Instagram selects albums by visible title, not Photos local ID. A
        // duplicate title cannot bind the picker to this exact collection.
        let albums = PHAssetCollection.fetchAssetCollections(with: .album, subtype: .any, options: nil)
        var sameTitleCount = 0
        albums.enumerateObjects { item, _, _ in if item.localizedTitle == title { sameTitleCount += 1 } }
        guard sameTitleCount == 1 else { return nil }
        return .album(collection)
    }

    private func availableAlbumCatalogue() -> [[String: Any]] {
        let albums = PHAssetCollection.fetchAssetCollections(with: .album, subtype: .any, options: nil)
        var result: [[String: Any]] = []
        albums.enumerateObjects { collection, _, _ in
            guard let title = collection.localizedTitle, !title.isEmpty else { return }
            result.append(["localIdentifier": collection.localIdentifier, "title": title,
                           "videoCount": MediaInventoryScope.album(collection).videos().count])
        }
        return result.sorted {
            let left = "\($0["title"] as? String ?? "")|\($0["localIdentifier"] as? String ?? "")"
            let right = "\($1["title"] as? String ?? "")|\($1["localIdentifier"] as? String ?? "")"
            return left < right
        }
    }

    private var inventoryUploadConfiguration: (url: URL, token: String)? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let rawURL = arguments.first(where: { $0.hasPrefix("--inventory-upload-url=") })?.split(separator: "=", maxSplits: 1).last,
              let rawToken = arguments.first(where: { $0.hasPrefix("--inventory-upload-token=") })?.split(separator: "=", maxSplits: 1).last,
              rawToken.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let components = URLComponents(string: String(rawURL)),
              components.scheme == "http", components.path == "/inventory", components.query == nil,
              components.user == nil, components.password == nil, components.port == 18975,
              let host = components.host, isPrivateIPv4(host), let url = components.url else { return nil }
        return (url, String(rawToken))
    }

    private var importDownloadConfiguration: (url: URL, token: String)? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let rawURL = arguments.first(where: { $0.hasPrefix("--import-download-url=") })?.split(separator: "=", maxSplits: 1).last,
              let rawToken = arguments.first(where: { $0.hasPrefix("--import-download-token=") })?.split(separator: "=", maxSplits: 1).last,
              rawToken.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let components = URLComponents(string: String(rawURL)),
              components.scheme == "http", components.path == "/import", components.query == nil,
              components.user == nil, components.password == nil, components.port == 18975,
              let host = components.host, isPrivateIPv4(host), let url = components.url else { return nil }
        return (url, String(rawToken))
    }

    private var hasImportDownloadArguments: Bool {
        ProcessInfo.processInfo.arguments.contains(where: {
            $0.hasPrefix("--import-download-url=") || $0.hasPrefix("--import-download-token=")
        })
    }

    private var exportUploadConfiguration: (url: URL, token: String)? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let rawURL = arguments.first(where: { $0.hasPrefix("--export-upload-url=") })?.split(separator: "=", maxSplits: 1).last,
              let rawToken = arguments.first(where: { $0.hasPrefix("--export-upload-token=") })?.split(separator: "=", maxSplits: 1).last,
              rawToken.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let components = URLComponents(string: String(rawURL)),
              components.scheme == "http", components.path == "/export", components.query == nil,
              components.user == nil, components.password == nil, components.port == 18975,
              let host = components.host, isPrivateIPv4(host), let url = components.url else { return nil }
        return (url, String(rawToken))
    }

    private var inventoryCacheConfiguration: (url: URL, token: String)? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let rawURL = arguments.first(where: { $0.hasPrefix("--inventory-cache-url=") })?.split(separator: "=", maxSplits: 1).last,
              let rawToken = arguments.first(where: { $0.hasPrefix("--inventory-cache-token=") })?.split(separator: "=", maxSplits: 1).last,
              rawToken.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              let components = URLComponents(string: String(rawURL)),
              components.scheme == "http", components.path == "/cache", components.query == nil,
              components.user == nil, components.password == nil, components.port == 18975,
              let host = components.host, isPrivateIPv4(host), let url = components.url else { return nil }
        return (url, String(rawToken))
    }

    var body: some View {
        VStack(spacing: 18) {
            Image(systemName: "photo.badge.plus")
                .font(.system(size: 48))
                .foregroundStyle(.blue)

            Text("MediaSeeder")
                .font(.title.bold())

            Text(importedFile.isEmpty ? status : "\(status): \(importedFile)")
                .font(.footnote.monospaced())
                .foregroundStyle(status.hasPrefix("success:") ? .green : .secondary)
                .multilineTextAlignment(.center)
                .accessibilityIdentifier("import.status")

            Button("Import requested video") {
                importRequestedVideo()
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("import.requested")
            .disabled(inventoryStatus.hasPrefix("scanning:") || exportStatus.hasPrefix("exporting:"))

            Button("Scan video library") {
                scanVideoLibrary()
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("inventory.videos")
            .disabled(inventoryStatus.hasPrefix("scanning:") || exportStatus.hasPrefix("exporting:"))

            Group {
                Button("Upload inventory to verifier") {
                    uploadInventory()
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("inventory.upload")
                .disabled(inventoryStatus.hasPrefix("scanning:") || exportStatus.hasPrefix("exporting:"))

                Text(inventoryUploadStatus)
                    .font(.caption.monospaced())
                    .accessibilityIdentifier("inventory.upload.status")

                Button("Cache recovered fingerprints") {
                    applyInventoryCache()
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("inventory.cache")

                Text(inventoryCacheStatus)
                    .font(.caption.monospaced())
                    .accessibilityIdentifier("inventory.cache.status")
            }

            Button("Cancel inventory") {
                inventoryCancellation.cancel()
            }
            .buttonStyle(.borderless)
            .accessibilityIdentifier("inventory.cancel")

            Text(inventoryStatus)
                .font(.caption.monospaced())
                .accessibilityIdentifier("inventory.status")

            Group {
                Button("Export requested video for verification") {
                    exportRequestedVideo()
                }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("export.requested")
                .disabled(inventoryStatus.hasPrefix("scanning:") || exportStatus.hasPrefix("exporting:"))

                Text(exportStatus)
                    .font(.caption.monospaced())
                    .accessibilityIdentifier("export.status")

                Button("Cancel export") {
                    exportCancellation.cancel()
                }
                .buttonStyle(.borderless)
                .accessibilityIdentifier("export.cancel")
            }

            Group {
            Button("Prepare copied post link") {
                // Prevent a failed Instagram copy from reusing a previous URL.
                UIPasteboard.general.string = "mediaseeder-" + UUID().uuidString
                copiedLinkStatus = "prepared"
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("postlink.prepare")

            Button("Read copied post link") {
                guard let value = UIPasteboard.general.string,
                      let parts = URLComponents(string: value.trimmingCharacters(in: .whitespacesAndNewlines)),
                      parts.scheme?.lowercased() == "https",
                      let host = parts.host?.lowercased(),
                      ["instagram.com", "www.instagram.com", "m.instagram.com"].contains(host),
                      parts.user == nil, parts.password == nil, parts.port == nil else {
                    copiedLinkStatus = "unavailable"
                    return
                }
                let segments = parts.path.split(separator: "/", omittingEmptySubsequences: true)
                guard segments.count == 2, ["reel", "reels", "p"].contains(String(segments[0])),
                      segments[1].range(of: "^[A-Za-z0-9_-]{5,32}$", options: .regularExpression) != nil else {
                    copiedLinkStatus = "unavailable"
                    return
                }
                copiedLinkStatus = "post:" + String(segments[1])
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("postlink.read")

            Text(copiedLinkStatus)
                .font(.caption.monospaced())
                .accessibilityIdentifier("postlink.status")
            }
        }
        .onAppear { refreshInventoryStatusFromDisk() }
        .padding(24)
    }

    private func refreshInventoryStatusFromDisk() {
        let manifestURL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("video-library-inventory.json")
        guard let data = try? Data(contentsOf: manifestURL), data.count <= 10 * 1024 * 1024,
              let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              manifest["version"] as? Int == 2,
              manifest["fingerprintAlgorithm"] as? String == "temporal-dhash-phash-v2",
              manifest["source"] as? String == "photos-library",
              let runId = manifest["inventoryRunId"] as? String,
              runId.range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", options: .regularExpression) != nil,
              let coverage = manifest["coverage"] as? String, coverage == "complete" || coverage == "partial",
              let observedCount = manifest["observedCount"] as? Int,
              let assets = manifest["assets"] as? [[String: Any]], assets.count == observedCount else { return }
        inventoryStatus = "\(coverage):\(runId):\(observedCount)"
    }

    private func scanVideoLibrary() {
        guard !inventoryStatus.hasPrefix("scanning:") else { return }
        let requestId = UUID().uuidString.lowercased()
        let cancellation = MediaInventoryCancellationToken()
        inventoryCancellation = cancellation
        inventoryStatus = "scanning:\(requestId):starting"
        PHPhotoLibrary.requestAuthorization(for: .readWrite) { authorization in
            guard authorization == .authorized || authorization == .limited else {
                updateInventoryStatus("unavailable:\(requestId):permission-denied")
                return
            }
            DispatchQueue.global(qos: .utility).async {
                guard let scope = resolvedInventoryScope() else {
                    updateInventoryStatus("unavailable:\(requestId):album-scope-unavailable-or-ambiguous")
                    return
                }
                guard scope.hasStableRecentBoundary() else {
                    updateInventoryStatus("unavailable:\(requestId):recent-video-boundary-ambiguous")
                    return
                }
                let sourceTotalCount = PHAsset.fetchAssets(with: .video, options: nil).count
                let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
                let manifestURL = documents.appendingPathComponent("video-library-inventory.json")
                var cachedAssets: [String: [String: Any]] = [:]
                if let previousData = try? Data(contentsOf: manifestURL),
                   let previous = try? JSONSerialization.jsonObject(with: previousData) as? [String: Any],
                   previous["version"] as? Int == 2,
                   previous["fingerprintAlgorithm"] as? String == "temporal-dhash-phash-v2",
                   let previousAssets = previous["assets"] as? [[String: Any]] {
                    for previousAsset in previousAssets {
                        if let identifier = previousAsset["localIdentifier"] as? String {
                            cachedAssets[identifier] = previousAsset
                        }
                    }
                }
                let fetch = scope.videos()
                let total = fetch.count
                let scanDeadline = Date().addingTimeInterval(35 * 60)
                var initialRevisions: [String: String] = [:]
                var assets: [[String: Any]] = []
                var fingerprintsComplete = true
                var cacheReusedCount = 0
                fetch.enumerateObjects { asset, index, _ in
                    let currentRevision = revisionHash(for: asset)
                    initialRevisions[asset.localIdentifier] = currentRevision
                    updateInventoryStatus("scanning:\(requestId):\(index)/\(total)")
                    let frameResult: (frames: [[String: Any]], error: String?)
                    var extractorVersion = "adaptive-rgb-nearest-v3"
                    var cachedEvidence: [String: Any]?
                    if let cached = cachedAssets[asset.localIdentifier],
                       cached["revisionHash"] as? String == currentRevision,
                       let extractor = cached["fingerprintExtractorVersion"] as? String,
                       ["exact-rgb-nearest-v2", "adaptive-rgb-nearest-v3", "server-ffmpeg-v4"].contains(extractor),
                       cached["fingerprintStatus"] as? String == "collected",
                       let cachedFrames = cached["frameFingerprints"] as? [[String: Any]],
                       (extractor != "server-ffmpeg-v4" || validRecoveredEvidence(cached["fingerprintEvidence"], frames: cachedFrames)),
                       hasTemporalEvidence(cachedFrames) {
                        frameResult = (cachedFrames, nil)
                        extractorVersion = extractor
                        if extractor == "server-ffmpeg-v4" {
                            cachedEvidence = cached["fingerprintEvidence"] as? [String: Any]
                        }
                        cacheReusedCount += 1
                    } else if Date() < scanDeadline && !cancellation.isCancelled {
                        frameResult = temporalFingerprints(for: asset, deadline: scanDeadline, cancellation: cancellation)
                    } else {
                        frameResult = ([], cancellation.isCancelled ? "inventory-cancelled" : "inventory-time-budget-exhausted")
                    }
                    let collected = frameResult.error == nil && hasTemporalEvidence(frameResult.frames)
                    if !collected { fingerprintsComplete = false }
                    let creationDate: Any = asset.creationDate.map { ISO8601DateFormatter().string(from: $0) } ?? NSNull()
                    let modificationDate: Any = asset.modificationDate.map { ISO8601DateFormatter().string(from: $0) } ?? NSNull()
                    var entry: [String: Any] = [
                        "localIdentifier": asset.localIdentifier,
                        "revisionHash": currentRevision,
                        "creationDate": creationDate,
                        "modificationDate": modificationDate,
                        "durationSeconds": asset.duration,
                        "pixelWidth": asset.pixelWidth,
                        "pixelHeight": asset.pixelHeight,
                        "mediaSubtypes": asset.mediaSubtypes.rawValue,
                        "fingerprintStatus": collected ? "collected" : "failed",
                        "fingerprintError": (frameResult.error ?? (collected ? nil : "insufficient-informative-frames")) as Any? ?? NSNull(),
                        "fingerprintExtractorVersion": extractorVersion,
                        "frameFingerprints": frameResult.frames,
                    ]
                    if let cachedEvidence { entry["fingerprintEvidence"] = cachedEvidence }
                    assets.append(entry)
                }

                guard let verifiedScope = resolvedInventoryScope(),
                      NSDictionary(dictionary: verifiedScope.manifest).isEqual(to: scope.manifest),
                      verifiedScope.hasStableRecentBoundary(),
                      PHAsset.fetchAssets(with: .video, options: nil).count == sourceTotalCount else {
                    updateInventoryStatus("unavailable:\(requestId):album-scope-changed")
                    return
                }
                let verifyFetch = verifiedScope.videos()
                var finalRevisions: [String: String] = [:]
                verifyFetch.enumerateObjects { asset, _, _ in finalRevisions[asset.localIdentifier] = revisionHash(for: asset) }
                let finalAuthorization = PHPhotoLibrary.authorizationStatus(for: .readWrite)
                guard finalAuthorization == .authorized || finalAuthorization == .limited else {
                    updateInventoryStatus("unavailable:\(requestId):permission-changed")
                    return
                }
                let stableLibrary = initialRevisions.count == fetch.count
                    && finalRevisions.count == verifyFetch.count
                    && initialRevisions == finalRevisions
                    && authorization == finalAuthorization
                let complete = finalAuthorization == .authorized && stableLibrary && fingerprintsComplete && !cancellation.isCancelled
                let enumerationVerified = finalAuthorization == .authorized && stableLibrary && !cancellation.isCancelled

                var manifest: [String: Any] = [
                    "inventoryRunId": requestId,
                    "version": 2,
                    "fingerprintAlgorithm": "temporal-dhash-phash-v2",
                    "source": "photos-library",
                    "scope": scope.manifest,
                    "availableAlbums": availableAlbumCatalogue(),
                    "sourceTotalCount": sourceTotalCount,
                    "coverage": complete ? "complete" : "partial",
                    "authorization": finalAuthorization == .authorized ? "authorized" : "limited",
                    "observedCount": assets.count,
                    "expectedCount": verifyFetch.count,
                    "libraryStable": stableLibrary,
                    "fingerprintsComplete": fingerprintsComplete,
                    "cancelled": cancellation.isCancelled,
                    "cacheReusedCount": cacheReusedCount,
                    "assets": assets,
                    "scannedAt": ISO8601DateFormatter().string(from: Date()),
                ]

                if case .recentVideos = scope {
                    manifest["recentBoundaryEvidence"] = "unique-creation-date-v1"
                }

                if enumerationVerified {
                    manifest["enumerationEvidence"] = "stable-revisions-v1"
                }

                do {
                    let data = try JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys])
                    try data.write(to: manifestURL, options: .atomic)
                    updateInventoryStatus("\(complete ? "complete" : "partial"):\(requestId):\(assets.count)")
                } catch {
                    updateInventoryStatus("failed:\(requestId):\(error.localizedDescription)")
                }
            }
        }
    }

    private func uploadInventory() {
        guard let configuration = inventoryUploadConfiguration else {
            inventoryUploadStatus = "unavailable:missing-or-invalid-launch-configuration"
            return
        }
        let manifestURL = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("video-library-inventory.json")
        guard let data = try? Data(contentsOf: manifestURL), data.count <= 10 * 1024 * 1024,
              let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              manifest["version"] as? Int == 2,
              manifest["fingerprintAlgorithm"] as? String == "temporal-dhash-phash-v2",
              manifest["source"] as? String == "photos-library",
              manifest["inventoryRunId"] is String,
              manifest["assets"] is [[String: Any]] else {
            inventoryUploadStatus = "failed:manifest-missing-invalid-or-too-large"
            return
        }
        inventoryUploadStatus = "uploading"
        var request = URLRequest(url: configuration.url, timeoutInterval: 30)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        request.httpBody = data
        URLSession.shared.dataTask(with: request) { responseData, response, error in
            guard error == nil, let response = response as? HTTPURLResponse, response.statusCode == 200,
                  let responseData, let responseObject = try? JSONSerialization.jsonObject(with: responseData) as? [String: Any],
                  responseObject["accepted"] as? Bool == true,
                  responseObject["inventoryRunId"] as? String == manifest["inventoryRunId"] as? String else {
                DispatchQueue.main.async {
                    inventoryUploadStatus = "failed:\(error?.localizedDescription ?? "server-rejected")"
                }
                return
            }
            DispatchQueue.main.async { inventoryUploadStatus = "accepted:\(responseObject["inventoryRunId"] ?? "")" }
        }.resume()
    }

    private func isPrivateIPv4(_ value: String) -> Bool {
        let octets = value.split(separator: ".").compactMap { UInt8($0) }
        guard octets.count == 4, octets.map(String.init).joined(separator: ".") == value else { return false }
        return octets[0] == 10 || (octets[0] == 172 && (16...31).contains(octets[1]))
            || (octets[0] == 192 && octets[1] == 168)
    }

    private func applyInventoryCache() {
        guard let configuration = inventoryCacheConfiguration else {
            inventoryCacheStatus = "unavailable:missing-or-invalid-launch-configuration"
            return
        }
        inventoryCacheStatus = "downloading"
        var request = URLRequest(url: configuration.url, timeoutInterval: 30)
        request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        URLSession.shared.dataTask(with: request) { payload, response, error in
            guard error == nil, let response = response as? HTTPURLResponse, response.statusCode == 200,
                  let payload, payload.count <= 10 * 1024 * 1024,
                  let incoming = try? JSONSerialization.jsonObject(with: payload) as? [String: Any] else {
                DispatchQueue.main.async { inventoryCacheStatus = "failed:download-rejected" }
                return
            }
            DispatchQueue.global(qos: .utility).async {
                guard let scope = resolvedInventoryScope() else {
                    DispatchQueue.main.async { inventoryCacheStatus = "failed:album-scope-unavailable-or-ambiguous" }
                    return
                }
                guard scope.hasStableRecentBoundary() else {
                    DispatchQueue.main.async { inventoryCacheStatus = "failed:recent-video-boundary-ambiguous" }
                    return
                }
                let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
                let manifestURL = documents.appendingPathComponent("video-library-inventory.json")
                guard PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized,
                      let currentData = try? Data(contentsOf: manifestURL),
                      let current = try? JSONSerialization.jsonObject(with: currentData) as? [String: Any],
                      let runId = current["inventoryRunId"] as? String,
                      incoming["inventoryRunId"] as? String == runId,
                      current["observedCount"] as? Int == incoming["observedCount"] as? Int,
                      current["expectedCount"] as? Int == incoming["expectedCount"] as? Int,
                      current["enumerationEvidence"] as? String == "stable-revisions-v1",
                      current["libraryStable"] as? Bool == true,
                      current["authorization"] as? String == "authorized",
                      incoming["enumerationEvidence"] as? String == "stable-revisions-v1",
                      incoming["libraryStable"] as? Bool == true,
                      incoming["cancelled"] as? Bool == false,
                      incoming["authorization"] as? String == "authorized",
                      NSDictionary(dictionary: current["scope"] as? [String: Any] ?? ["kind": "full-library"])
                        .isEqual(to: scope.manifest),
                      NSDictionary(dictionary: incoming["scope"] as? [String: Any] ?? ["kind": "full-library"])
                        .isEqual(to: scope.manifest),
                      current["sourceTotalCount"] as? Int == incoming["sourceTotalCount"] as? Int,
                      current["sourceTotalCount"] as? Int == PHAsset.fetchAssets(with: .video, options: nil).count,
                      incoming["assets"] is [[String: Any]] else {
                    DispatchQueue.main.async { inventoryCacheStatus = "failed:inventory-generation-mismatch" }
                    return
                }
                let currentAssets = current["assets"] as? [[String: Any]] ?? []
                let incomingAssets = incoming["assets"] as? [[String: Any]] ?? []
                guard currentAssets.count == incomingAssets.count,
                      currentAssets.count == current["expectedCount"] as? Int,
                      incomingAssets.count == incoming["observedCount"] as? Int,
                      incomingAssets.count == incoming["expectedCount"] as? Int else {
                    DispatchQueue.main.async { inventoryCacheStatus = "failed:inventory-count-mismatch" }
                    return
                }
                func revisionMap(_ assets: [[String: Any]]) -> [String: String]? {
                    var map: [String: String] = [:]
                    for item in assets {
                        guard let id = item["localIdentifier"] as? String,
                              let revision = item["revisionHash"] as? String, map[id] == nil else { return nil }
                        map[id] = revision
                    }
                    return map
                }
                guard let currentRevisionMap = revisionMap(currentAssets),
                      let incomingRevisionMap = revisionMap(incomingAssets) else {
                    DispatchQueue.main.async { inventoryCacheStatus = "failed:duplicate-or-invalid-asset" }
                    return
                }
                let photos = scope.videos()
                var photoRevisions: [String: String] = [:]
                photos.enumerateObjects { asset, _, _ in photoRevisions[asset.localIdentifier] = revisionHash(for: asset) }
                guard currentRevisionMap.count == currentAssets.count,
                      incomingRevisionMap == currentRevisionMap,
                      photoRevisions == currentRevisionMap else {
                    DispatchQueue.main.async { inventoryCacheStatus = "failed:photos-revisions-changed" }
                    return
                }
                let fingerprintsComplete = incoming["fingerprintsComplete"] as? Bool == true
                let expectedComplete = incomingAssets.allSatisfy { item in
                    guard item["fingerprintStatus"] as? String == "collected",
                          let frames = item["frameFingerprints"] as? [[String: Any]] else { return false }
                    return hasTemporalEvidence(frames)
                }
                guard fingerprintsComplete == expectedComplete else {
                    DispatchQueue.main.async { inventoryCacheStatus = "failed:fingerprint-evidence-invalid" }
                    return
                }
                do {
                    try payload.write(to: manifestURL, options: .atomic)
                    var confirmation = URLRequest(url: transferEndpoint(configuration.url, path: "/confirm"), timeoutInterval: 30)
                    confirmation.httpMethod = "POST"
                    confirmation.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
                    confirmation.setValue("application/json", forHTTPHeaderField: "Content-Type")
                    let confirmationBody: [String: Any] = [
                        "accepted": true, "inventoryRunId": runId, "observedCount": incomingAssets.count,
                    ]
                    confirmation.httpBody = try JSONSerialization.data(withJSONObject: confirmationBody)
                    URLSession.shared.dataTask(with: confirmation) { ackData, ackResponse, ackError in
                        guard ackError == nil, let ackResponse = ackResponse as? HTTPURLResponse, ackResponse.statusCode == 200,
                              let ackData, let ack = try? JSONSerialization.jsonObject(with: ackData) as? [String: Any],
                              ack["accepted"] as? Bool == true, ack["inventoryRunId"] as? String == runId else {
                            DispatchQueue.main.async { inventoryCacheStatus = "failed:commit-not-confirmed" }
                            return
                        }
                        DispatchQueue.main.async { inventoryCacheStatus = "cached:\(runId)" }
                    }.resume()
                } catch {
                    DispatchQueue.main.async { inventoryCacheStatus = "failed:cache-write-unavailable" }
                }
            }
        }.resume()
    }

    private func revisionHash(for asset: PHAsset) -> String {
        let formatter = ISO8601DateFormatter()
        let created = asset.creationDate.map { formatter.string(from: $0) } ?? ""
        let modified = asset.modificationDate.map { formatter.string(from: $0) } ?? ""
        let canonical = [
            asset.localIdentifier,
            created,
            modified,
            String(format: "%.6f", asset.duration),
            "\(asset.pixelWidth)x\(asset.pixelHeight)",
            String(asset.mediaSubtypes.rawValue),
        ].joined(separator: "|")
        return SHA256.hash(data: Data(canonical.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private func hasTemporalEvidence(_ frames: [[String: Any]]) -> Bool {
        let informative = frames.filter { $0["informative"] as? Bool == true }
        let times = Set(informative.compactMap { $0["atSeconds"] as? Double })
        let hashes = Set(informative.compactMap { frame -> String? in
            guard let hash = frame["hash"] as? String else { return nil }
            return "\(frame["pHash"] as? String ?? "")|\(frame["squarePHash"] as? String ?? "")|\(hash)"
        })
        return times.count >= 3 && hashes.count >= 3
    }

    private func validRecoveredEvidence(_ value: Any?, frames: [[String: Any]]) -> Bool {
        guard let evidence = value as? [String: Any],
              evidence["source"] as? String == "photos-resource-ffmpeg",
              evidence["verdict"] as? String == "collected",
              let sha = evidence["sha256"] as? String,
              sha.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
              let recordedFrames = evidence["frameFingerprints"] as? [[String: Any]],
              NSArray(array: recordedFrames).isEqual(to: frames),
              let resourceType = evidence["resourceType"] as? String,
              ["original-video", "modified-video"].contains(resourceType) else { return false }
        return true
    }

    private func temporalFingerprints(
        for asset: PHAsset,
        deadline: Date,
        cancellation: MediaInventoryCancellationToken
    ) -> (frames: [[String: Any]], error: String?) {
        guard asset.duration.isFinite && asset.duration > 0 else { return ([], "invalid-video-duration") }

        func requestVideo(network: Bool, timeout: TimeInterval) -> (asset: AVAsset?, error: String?) {
            guard !cancellation.isCancelled && Date() < deadline else {
                return (nil, cancellation.isCancelled ? "inventory-cancelled" : "inventory-time-budget-exhausted")
            }
            let options = PHVideoRequestOptions()
            options.version = .current
            options.deliveryMode = .highQualityFormat
            options.isNetworkAccessAllowed = network
            let pending = MediaInventoryResult<(AVAsset?, String?)>()
            let manager = PHImageManager.default()
            let request = manager.requestAVAsset(forVideo: asset, options: options) { value, _, info in
                let failure = (info?[PHImageErrorKey] as? Error)?.localizedDescription
                pending.resolve((value, failure))
            }
            if let result = pending.wait(until: min(deadline, Date().addingTimeInterval(timeout)), cancellation: cancellation) {
                return result
            }
            manager.cancelImageRequest(request)
            return (nil, cancellation.isCancelled ? "inventory-cancelled" : "video-resource-timeout")
        }

        let local = requestVideo(network: false, timeout: 4)
        let resource = local.asset != nil ? local : requestVideo(network: true, timeout: 90)
        guard let videoAsset = resource.asset else {
            return ([], resource.error ?? "video-resource-unavailable")
        }
        let generator = AVAssetImageGenerator(asset: videoAsset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 640, height: 640)
        let frameDeadline = min(deadline, Date().addingTimeInterval(55))
        var frames: [[String: Any]] = []
        var sampledTimes = Set<Double>()

        func sample(count: Int, tolerance: Double) {
            let timeTolerance = CMTime(seconds: tolerance, preferredTimescale: 6000)
            generator.requestedTimeToleranceBefore = timeTolerance
            generator.requestedTimeToleranceAfter = timeTolerance
            for index in 0..<count {
                guard !cancellation.isCancelled && Date() < frameDeadline else { break }
                let seconds = asset.duration * (Double(index) + 0.5) / Double(count)
                let requested = CMTime(seconds: seconds, preferredTimescale: 6000)
                let pending = MediaInventoryResult<(CGImage?, CMTime)>()
                generator.generateCGImagesAsynchronously(forTimes: [NSValue(time: requested)]) { _, image, actual, result, _ in
                    pending.resolve((result == .succeeded ? image : nil, actual))
                }
                guard let result = pending.wait(until: min(frameDeadline, Date().addingTimeInterval(6)), cancellation: cancellation) else {
                    generator.cancelAllCGImageGeneration()
                    break
                }
                guard let image = result.0 else { continue }
                let actualTime = result.1
                let actualSeconds = CMTimeGetSeconds(actualTime)
                guard actualSeconds.isFinite, actualSeconds >= 0, actualSeconds <= asset.duration,
                      abs(actualSeconds - seconds) <= (tolerance == 0 ? 0.25 : max(0.05, tolerance + 0.025)),
                      sampledTimes.insert(actualSeconds).inserted else { continue }
                let fingerprint = imageDifferenceHash(image)
                frames.append([
                    "atSeconds": actualSeconds,
                    "hash": fingerprint.hash,
                    "pHash": imagePerceptualHash(image),
                    "squarePHash": imagePerceptualHash(image, centerSquare: true),
                    "informative": fingerprint.informative
                ])
            }
        }
        sample(count: 8, tolerance: 0)
        if !hasTemporalEvidence(frames) {
            // Use interleaved positions and a short seek window, with actual
            // timestamps checked above so repeated keyframes cannot add evidence.
            sample(count: 16, tolerance: min(0.12, asset.duration / 32))
        }
        frames.sort { ($0["atSeconds"] as? Double ?? 0) < ($1["atSeconds"] as? Double ?? 0) }
        if cancellation.isCancelled { return (frames, "inventory-cancelled") }
        if hasTemporalEvidence(frames) { return (frames, nil) }
        if Date() >= frameDeadline { return (frames, "video-frame-timeout") }
        return (frames, frames.count >= 3 ? "insufficient-informative-frames" : "fewer-than-three-readable-frames")
    }

    private func imageDifferenceHash(_ image: CGImage) -> (hash: String, informative: Bool) {
        let width = 9
        let height = 8
        guard let pixels = sampleLuminance(image, width: width, height: height) else {
            return ("0000000000000000", false)
        }
            var bits = [UInt8]()
            var sum = 0.0
            var sumSquares = 0.0
            for row in 0..<height {
                for column in 0..<width {
                    let value = pixels[row * width + column]
                    sum += value
                    sumSquares += value * value
                    if column < 8 {
                        bits.append(value > pixels[row * width + column + 1] ? 1 : 0)
                    }
                }
            }
            var hash = ""
            for offset in stride(from: 0, to: bits.count, by: 8) {
                let value = bits[offset..<offset + 8].reduce(UInt8(0)) { ($0 << 1) | $1 }
                hash += String(format: "%02x", value)
            }
            let mean = sum / Double(width * height)
            let variance = max(0, sumSquares / Double(width * height) - mean * mean)
        return (hash, mean >= 8 && mean <= 247 && variance >= 4)
    }

    private func imagePerceptualHash(_ sourceImage: CGImage, centerSquare: Bool = false) -> String {
        let image: CGImage
        if centerSquare {
            let side = min(sourceImage.width, sourceImage.height)
            let crop = CGRect(
                x: CGFloat((sourceImage.width - side) / 2),
                y: CGFloat((sourceImage.height - side) / 2),
                width: CGFloat(side),
                height: CGFloat(side)
            )
            image = sourceImage.cropping(to: crop) ?? sourceImage
        } else {
            image = sourceImage
        }
        let size = 32
        guard let pixels = sampleLuminance(image, width: size, height: size) else { return "0000000000000000" }

        var cosines = [[Double]](repeating: [Double](repeating: 0, count: size), count: 8)
        for frequency in 0..<8 {
            for coordinate in 0..<size {
                cosines[frequency][coordinate] = cos((Double(2 * coordinate + 1) * Double(frequency) * Double.pi) / Double(2 * size))
            }
        }

        var coefficients = [Double](repeating: 0, count: 64)
        for v in 0..<8 {
            for u in 0..<8 {
                var coefficient = 0.0
                for y in 0..<size {
                    for x in 0..<size {
                        coefficient += pixels[y * size + x] * cosines[u][x] * cosines[v][y]
                    }
                }
                coefficients[v * 8 + u] = coefficient
            }
        }
        let sorted = coefficients.dropFirst().sorted()
        let median = sorted[sorted.count / 2]
        var hash = ""
        for start in stride(from: 0, to: 64, by: 8) {
            var value: UInt8 = 0
            for offset in start..<(start + 8) {
                value = (value << 1) | (coefficients[offset] > median ? 1 : 0)
            }
            hash += String(format: "%02x", value)
        }
        return hash
    }

    // Use the same centre-of-cell nearest-neighbour RGB sampling and Rec. 601
    // luminance as the desktop extractor. Resizing through a gray CGContext
    // uses different interpolation/colour conversion and changes the hashes.
    private func sampleLuminance(_ image: CGImage, width: Int, height: Int) -> [Double]? {
        let imageWidth = image.width
        let imageHeight = image.height
        guard imageWidth > 0, imageHeight > 0 else { return nil }
        var rgba = [UInt8](repeating: 0, count: imageWidth * imageHeight * 4)
        return rgba.withUnsafeMutableBufferPointer { buffer -> [Double]? in
            let bitmap = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
            guard let context = CGContext(data: buffer.baseAddress, width: imageWidth, height: imageHeight,
                bitsPerComponent: 8, bytesPerRow: imageWidth * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: bitmap) else { return nil }
            context.draw(image, in: CGRect(x: 0, y: 0, width: imageWidth, height: imageHeight))
            var result = [Double](repeating: 0, count: width * height)
            for y in 0..<height {
                let sourceY = min(imageHeight - 1, Int((Double(y) + 0.5) * Double(imageHeight) / Double(height)))
                for x in 0..<width {
                    let sourceX = min(imageWidth - 1, Int((Double(x) + 0.5) * Double(imageWidth) / Double(width)))
                    let offset = (sourceY * imageWidth + sourceX) * 4
                    result[y * width + x] = 0.299 * Double(buffer[offset]) + 0.587 * Double(buffer[offset + 1]) + 0.114 * Double(buffer[offset + 2])
                }
            }
            return result
        }
    }

    private func updateInventoryStatus(_ value: String) {
        DispatchQueue.main.async { inventoryStatus = value }
    }

    private func exportRequestedVideo() {
        let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let requestURL = documents.appendingPathComponent("export-request.json")
        if exportUploadConfiguration != nil && !exportRequestDownloaded { try? FileManager.default.removeItem(at: requestURL) }
        guard let data = try? Data(contentsOf: requestURL) else {
            guard let configuration = exportUploadConfiguration else {
                exportStatus = "failed:invalid-request"
                return
            }
            var fetchRequest = URLRequest(url: transferEndpoint(configuration.url, path: "/export/request"), timeoutInterval: 30)
            fetchRequest.httpMethod = "GET"
            fetchRequest.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
            URLSession.shared.dataTask(with: fetchRequest) { requestData, response, error in
                guard error == nil, let response = response as? HTTPURLResponse, response.statusCode == 200,
                      let requestData, requestData.count <= 4096,
                      (try? JSONSerialization.jsonObject(with: requestData)) is [String: Any] else {
                    let reason: String
                    if let error {
                        let networkError = error as NSError
                        reason = "network-\(networkError.code)"
                    } else if let response = response as? HTTPURLResponse {
                        let path = response.url?.path.replacingOccurrences(of: "/", with: "_") ?? "unknown"
                        reason = "http-\(response.statusCode)-\(path)"
                    } else {
                        reason = "invalid-response"
                    }
                    DispatchQueue.main.async {
                        exportRequestDownloaded = false
                        exportStatus = "failed:request-download-unavailable:\(reason)"
                    }
                    return
                }
                DispatchQueue.main.async {
                    do {
                        try requestData.write(to: requestURL, options: .atomic)
                        exportRequestDownloaded = true
                        exportRequestedVideo()
                    } catch {
                        exportRequestDownloaded = false
                        exportStatus = "failed:request-write-unavailable"
                    }
                }
            }.resume()
            return
        }
        guard let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = request["requestId"] as? String, UUID(uuidString: id) != nil,
              let identifier = request["localIdentifier"] as? String, !identifier.isEmpty,
              let expectedRevision = request["revisionHash"] as? String,
              expectedRevision.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else {
            exportStatus = "failed:invalid-request"
            return
        }
        if exportUploadConfiguration != nil { exportRequestDownloaded = false }
        let requestId = id.lowercased()
        let cancellation = MediaInventoryCancellationToken()
        exportCancellation = cancellation
        exportStatus = "exporting:\(requestId)"
        DispatchQueue.global(qos: .utility).async {
            func finish(_ value: String) {
                DispatchQueue.main.async { exportStatus = value }
            }
            let matches = PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: nil)
            guard PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized,
                  matches.count == 1, let asset = matches.firstObject, asset.mediaType == .video,
                  revisionHash(for: asset) == expectedRevision else {
                finish("failed:\(requestId):asset-or-revision-unavailable")
                return
            }
            let resources = PHAssetResource.assetResources(for: asset)
            let edited = resources.filter { $0.type == .fullSizeVideo }
            let originals = resources.filter { $0.type == .video }
            let chosen = edited.isEmpty ? originals : edited
            let hasAdjustments = resources.contains { $0.type == .adjustmentData }
            guard !(hasAdjustments && edited.isEmpty), chosen.count == 1, let resource = chosen.first else {
                finish("failed:\(requestId):ambiguous-resource")
                return
            }
            let filename = "export-\(requestId).video"
            let output = documents.appendingPathComponent(filename)
            guard !FileManager.default.fileExists(atPath: output.path),
                  FileManager.default.createFile(atPath: output.path, contents: nil),
                  let handle = try? FileHandle(forWritingTo: output) else {
                finish("failed:\(requestId):output-unavailable")
                return
            }
            let manager = PHAssetResourceManager.default()
            let options = PHAssetResourceRequestOptions()
            options.isNetworkAccessAllowed = true
            let cancelled = cancellation
            let done = MediaInventoryResult<(Bool, String)>()
            let writerLock = NSLock()
            var bytes = 0
            var failure: String?
            var writerClosed = false
            var hasher = SHA256()
            let resourceId = manager.requestData(for: resource, options: options, dataReceivedHandler: { chunk in
                writerLock.lock()
                defer { writerLock.unlock() }
                guard failure == nil && !writerClosed else { return }
                bytes += chunk.count
                if bytes > 64 * 1024 * 1024 {
                    failure = "resource-too-large"
                    cancelled.cancel()
                    return
                }
                do { try handle.write(contentsOf: chunk); hasher.update(data: chunk) }
                catch { failure = "write-failed"; cancelled.cancel() }
            }, completionHandler: { error in
                writerLock.lock()
                let result = (error == nil && failure == nil, failure ?? (error == nil ? "" : "resource-read-failed"))
                writerLock.unlock()
                done.resolve(result)
            })
            let result = done.wait(until: Date().addingTimeInterval(120), cancellation: cancelled)
            if result == nil { manager.cancelDataRequest(resourceId) }
            writerLock.lock()
            writerClosed = true
            try? handle.close()
            let byteCount = bytes
            let writeFailure = failure
            let sha256 = hasher.finalize().map { String(format: "%02x", $0) }.joined()
            writerLock.unlock()
            let refreshed = PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: nil)
            guard let result, result.0, byteCount > 0,
                  refreshed.count == 1, let current = refreshed.firstObject,
                  revisionHash(for: current) == expectedRevision,
                  PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized else {
                try? FileManager.default.removeItem(at: output)
                let reason = writeFailure ?? ((result?.1.isEmpty == false) ? result!.1 : "timeout-or-revision-changed")
                finish("failed:\(requestId):\(reason)")
                return
            }
            let resultURL = documents.appendingPathComponent("export-result-\(requestId).json")
            let resultData: [String: Any] = [
                "requestId": requestId, "localIdentifier": identifier, "revisionHash": expectedRevision,
                "fileName": filename, "bytes": byteCount, "sha256": sha256,
                "resourceType": edited.isEmpty ? "original-video" : "modified-video"
            ]
            do {
                try JSONSerialization.data(withJSONObject: resultData, options: [.sortedKeys]).write(to: resultURL, options: .atomic)
                guard let upload = exportUploadConfiguration else {
                    finish("success:\(requestId)")
                    return
                }
                DispatchQueue.main.async { exportStatus = "uploading:\(requestId)" }
                var resultRequest = URLRequest(url: transferEndpoint(upload.url, path: "/export/result"), timeoutInterval: 30)
                resultRequest.httpMethod = "POST"
                resultRequest.setValue("Bearer \(upload.token)", forHTTPHeaderField: "Authorization")
                resultRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
                resultRequest.httpBody = try JSONSerialization.data(withJSONObject: resultData, options: [.sortedKeys])
                URLSession.shared.dataTask(with: resultRequest) { responseData, response, error in
                    guard error == nil, let response = response as? HTTPURLResponse, response.statusCode == 200,
                          let responseData, let accepted = try? JSONSerialization.jsonObject(with: responseData) as? [String: Any],
                          accepted["accepted"] as? Bool == true, accepted["requestId"] as? String == requestId else {
                        finish("failed:\(requestId):result-upload-rejected")
                        return
                    }
                    var videoRequest = URLRequest(url: transferEndpoint(upload.url, path: "/export/video"), timeoutInterval: 180)
                    videoRequest.httpMethod = "POST"
                    videoRequest.setValue("Bearer \(upload.token)", forHTTPHeaderField: "Authorization")
                    videoRequest.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
                    URLSession.shared.uploadTask(with: videoRequest, fromFile: output) { videoResponseData, videoResponse, videoError in
                        guard videoError == nil, let videoResponse = videoResponse as? HTTPURLResponse,
                              videoResponse.statusCode == 200,
                              let videoResponseData,
                              let videoAccepted = try? JSONSerialization.jsonObject(with: videoResponseData) as? [String: Any],
                              videoAccepted["accepted"] as? Bool == true,
                              videoAccepted["requestId"] as? String == requestId else {
                            finish("failed:\(requestId):video-upload-rejected")
                            return
                        }
                        try? FileManager.default.removeItem(at: output)
                        try? FileManager.default.removeItem(at: resultURL)
                        try? FileManager.default.removeItem(at: requestURL)
                        finish("success:\(requestId)")
                    }.resume()
                }.resume()
            } catch {
                try? FileManager.default.removeItem(at: output)
                finish("failed:\(requestId):result-write-failed")
            }
        }
    }

    private func importRequestedVideo() {
        guard let transfer = importDownloadConfiguration else {
            if hasImportDownloadArguments {
                updateStatus("failed:unknown:invalid-import-transfer-configuration", file: "")
                return
            }
            importRequestedVideoFromDocuments()
            return
        }
        status = "downloading-request"
        importedFile = ""
        let requestURL = transferEndpoint(transfer.url, path: "/request")
        var request = URLRequest(url: requestURL, timeoutInterval: 30)
        request.setValue("Bearer \(transfer.token)", forHTTPHeaderField: "Authorization")
        URLSession.shared.dataTask(with: request) { data, response, error in
            guard error == nil, let http = response as? HTTPURLResponse, http.statusCode == 200,
                  let data, let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let requestId = request["requestId"] as? String, UUID(uuidString: requestId) != nil,
                  let fileName = request["fileName"] as? String,
                  URL(fileURLWithPath: fileName).lastPathComponent == fileName,
                  ["mp4", "mov", "m4v"].contains(URL(fileURLWithPath: fileName).pathExtension.lowercased()),
                  let expectedSha256 = request["sha256"] as? String,
                  expectedSha256.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil else {
                self.updateStatus("failed:unknown:import-request-download-failed", file: "")
                return
            }
            DispatchQueue.main.async { self.status = "downloading-video" }
            let videoURL = transferEndpoint(transfer.url, path: "/video")
            var videoRequest = URLRequest(url: videoURL, timeoutInterval: 180)
            videoRequest.setValue("Bearer \(transfer.token)", forHTTPHeaderField: "Authorization")
            URLSession.shared.downloadTask(with: videoRequest) { temporaryURL, videoResponse, downloadError in
                guard downloadError == nil, let http = videoResponse as? HTTPURLResponse, http.statusCode == 200,
                      let temporaryURL else {
                    self.updateStatus("failed:\(requestId):video-download-failed", file: fileName)
                    return
                }
                guard let actualSha256 = try? sha256Hex(fileAt: temporaryURL) else {
                    self.updateStatus("failed:\(requestId):video-hash-failed", file: fileName)
                    return
                }
                guard actualSha256.caseInsensitiveCompare(expectedSha256) == .orderedSame else {
                    self.updateStatus("failed:\(requestId):checksum-mismatch", file: fileName)
                    return
                }
                let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
                let destination = documents.appendingPathComponent(fileName).standardizedFileURL
                guard destination.deletingLastPathComponent() == documents.standardizedFileURL else {
                    self.updateStatus("failed:\(requestId):invalid-destination", file: fileName)
                    return
                }
                do {
                    let requestData = try JSONSerialization.data(withJSONObject: request, options: [.sortedKeys])
                    let pendingDestination = destination.appendingPathExtension("partial")
                    try? FileManager.default.removeItem(at: pendingDestination)
                    try FileManager.default.copyItem(at: temporaryURL, to: pendingDestination)
                    try? FileManager.default.removeItem(at: destination)
                    try FileManager.default.moveItem(at: pendingDestination, to: destination)
                    try requestData.write(to: documents.appendingPathComponent("import-request.json"), options: [.atomic])
                    DispatchQueue.main.async { self.importRequestedVideoFromDocuments() }
                } catch {
                    self.updateStatus("failed:\(requestId):document-write-failed", file: fileName)
                }
            }.resume()
        }.resume()
    }

    private func importRequestedVideoFromDocuments() {
        status = "waiting-request"
        importedFile = ""
        let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let requestURL = documents.appendingPathComponent("import-request.json")
        guard let requestData = try? Data(contentsOf: requestURL),
              let request = try? JSONSerialization.jsonObject(with: requestData) as? [String: Any],
              let requestId = request["requestId"] as? String,
              UUID(uuidString: requestId) != nil,
              let fileName = request["fileName"] as? String,
              URL(fileURLWithPath: fileName).lastPathComponent == fileName,
              ["mp4", "mov", "m4v"].contains(URL(fileURLWithPath: fileName).pathExtension.lowercased()),
              let expectedSha256 = request["sha256"] as? String,
              expectedSha256.range(of: "^[0-9a-fA-F]{64}$", options: .regularExpression) != nil else {
            updateStatus("failed:unknown:invalid-import-request", file: "")
            return
        }
        guard let scope = resolvedInventoryScope() else {
            updateStatus("failed:\(requestId):album-scope-unavailable-or-ambiguous", file: fileName)
            return
        }
        guard scope.hasStableRecentBoundary() else {
            updateStatus("failed:\(requestId):recent-video-boundary-ambiguous", file: fileName)
            return
        }

        let resultURL = documents.appendingPathComponent("import-result-\(requestId).json")
        if let priorData = try? Data(contentsOf: resultURL),
           let prior = try? JSONSerialization.jsonObject(with: priorData) as? [String: Any],
           prior["status"] as? String == "success" {
            guard prior["requestId"] as? String == requestId,
                  prior["fileName"] as? String == fileName,
                  (prior["sha256"] as? String)?.lowercased() == expectedSha256.lowercased(),
                  let localIdentifier = prior["localIdentifier"] as? String,
                  !localIdentifier.isEmpty else {
                updateStatus("failed:\(requestId):request-id-reused-with-different-content", file: fileName)
                return
            }
            if case .fullLibrary = scope { } else {
                var found = false
                scope.videos().enumerateObjects { asset, _, stop in
                    if asset.localIdentifier == localIdentifier { found = true; stop.pointee = true }
                }
                guard found else {
                    updateStatus("failed:\(requestId):prior-import-not-in-selected-scope", file: fileName)
                    return
                }
            }
            if importDownloadConfiguration != nil {
                uploadImportResult(
                    transfer: importDownloadConfiguration,
                    result: ["status": "success", "requestId": requestId, "fileName": fileName,
                             "sha256": expectedSha256.lowercased(), "localIdentifier": localIdentifier],
                    requestId: requestId,
                    fileName: fileName
                )
            } else {
                updateStatus("success:\(requestId)", file: fileName)
            }
            return
        }

        let videoURL = documents.appendingPathComponent(fileName).standardizedFileURL
        guard videoURL.deletingLastPathComponent() == documents.standardizedFileURL,
              FileManager.default.fileExists(atPath: videoURL.path) else {
            updateStatus("failed:\(requestId):requested-file-unavailable", file: fileName)
            return
        }
        guard let actualSha256 = try? sha256Hex(fileAt: videoURL) else {
            updateStatus("failed:\(requestId):video-hash-failed", file: fileName)
            return
        }
        guard actualSha256.caseInsensitiveCompare(expectedSha256) == .orderedSame else {
            updateStatus("failed:\(requestId):checksum-mismatch", file: fileName)
            return
        }

        // Recover an import whose PHPhotoLibrary transaction completed but
        // whose result file was not written before a crash/relaunch.
        let existingAssets = PHAsset.fetchAssets(with: .video, options: nil)
        var priorMatches: [PHAsset] = []
        existingAssets.enumerateObjects { asset, _, _ in
            if PHAssetResource.assetResources(for: asset).contains(where: { $0.originalFilename == fileName }) {
                priorMatches.append(asset)
            }
        }
        guard priorMatches.count <= 1 else {
            updateStatus("failed:\(requestId):multiple-assets-for-request-file", file: fileName)
            return
        }
        if let prior = priorMatches.first {
            // A matching original filename without the durable result cannot
            // prove which byte revision was imported. Preserve at-most-once
            // behavior and surface an unresolved result instead of duplicating.
            updateStatus("failed:\(requestId):import-outcome-unresolved-asset-\(prior.localIdentifier)", file: fileName)
            return
        }

        PHPhotoLibrary.requestAuthorization(for: .readWrite) { permission in
            guard permission == .authorized else {
                updateStatus("failed:\(requestId):full-photo-library-permission-required", file: fileName)
                return
            }
            var localIdentifier: String?
            var albumChangeUnavailable = false
            PHPhotoLibrary.shared().performChanges {
                let change = PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: videoURL)
                let placeholder = change?.placeholderForCreatedAsset
                localIdentifier = placeholder?.localIdentifier
                if case .album(let collection) = scope {
                    if let placeholder, let albumChange = PHAssetCollectionChangeRequest(for: collection) {
                        albumChange.addAssets([placeholder] as NSArray)
                    } else {
                        albumChangeUnavailable = true
                    }
                }
            } completionHandler: { success, error in
                guard success, let localIdentifier, !localIdentifier.isEmpty else {
                    updateStatus("failed:\(requestId):\(error?.localizedDescription ?? "missing-local-id")", file: fileName)
                    return
                }
                if case .fullLibrary = scope { } else {
                    var found = false
                    scope.videos().enumerateObjects { asset, _, stop in
                        if asset.localIdentifier == localIdentifier { found = true; stop.pointee = true }
                    }
                    guard !albumChangeUnavailable && scope.hasStableRecentBoundary() && found else {
                        updateStatus("failed:\(requestId):selected-scope-membership-unconfirmed", file: fileName)
                        return
                    }
                }
                if storeImportResult(
                    resultURL: resultURL,
                    requestId: requestId,
                    fileName: fileName,
                    sha256: actualSha256,
                    localIdentifier: localIdentifier
                ) {
                    uploadImportResult(
                        transfer: importDownloadConfiguration,
                        result: ["status": "success", "requestId": requestId, "fileName": fileName,
                                 "sha256": actualSha256, "localIdentifier": localIdentifier,
                                 "completedAt": ISO8601DateFormatter().string(from: Date())],
                        requestId: requestId,
                        fileName: fileName
                    )
                } else {
                    updateStatus("failed:\(requestId):result-write-failed", file: fileName)
                }
            }
        }
    }

    private func uploadImportResult(transfer: (url: URL, token: String)?, result: [String: String], requestId: String, fileName: String) {
        guard let transfer, let body = try? JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]) else {
            updateStatus("success:\(requestId)", file: fileName)
            return
        }
        var request = URLRequest(url: transferEndpoint(transfer.url, path: "/result"), timeoutInterval: 30)
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("Bearer \(transfer.token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        URLSession.shared.dataTask(with: request) { _, response, error in
            let accepted = error == nil && (response as? HTTPURLResponse)?.statusCode == 200
            self.updateStatus(accepted ? "success:\(requestId)" : "failed:\(requestId):result-upload-failed", file: fileName)
        }.resume()
    }

    private func storeImportResult(
        resultURL: URL,
        requestId: String,
        fileName: String,
        sha256: String,
        localIdentifier: String
    ) -> Bool {
        let result: [String: Any] = [
            "status": "success",
            "requestId": requestId,
            "fileName": fileName,
            "sha256": sha256,
            "localIdentifier": localIdentifier,
            "completedAt": ISO8601DateFormatter().string(from: Date()),
        ]
        do {
            let data = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
            try data.write(to: resultURL, options: [.atomic])
            return true
        } catch {
            return false
        }
    }

    private func updateStatus(_ nextStatus: String, file: String) {
        DispatchQueue.main.async {
            status = nextStatus
            importedFile = file
        }
    }
}

