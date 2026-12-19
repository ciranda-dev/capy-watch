import CoreGraphics
import Foundation
import ImageIO
import libwebp

// Photos, view only. Every Capy preview and profile photo is a WebP, which
// watchOS's ImageIO doesn't decode: libwebp's decoder (Google's, BSD-3-Clause, docs/THIRD-PARTY.md)
// does those. Everything else (JPEG, PNG, HEIC, GIF's first frame) goes through ImageIO. Nothing is
// ever decoded at its full size: a picture becomes at most the size it is shown at.

enum WatchImage {
    /// The most pixels on a side any picture is decoded to (a watch's screen is under 500 px wide;
    /// twice its longer side).
    static let maxSide = 1024

    /// `data:image/webp;base64,…` (or jpeg, png), as a preview carries its picture (files.js
    /// `PREVIEW`): the picture's bytes, or nil for anything else. At most 96 KiB of characters.
    static func dataURL(_ s: String) -> Data? {
        guard s.utf8.count <= 96 * 1024 else { return nil }
        for prefix in ["data:image/webp;base64,", "data:image/jpeg;base64,", "data:image/png;base64,"] where s.hasPrefix(prefix) {
            return Data(base64Encoded: String(s.dropFirst(prefix.count)))
        }
        return nil
    }

    static func isWebP(_ data: Data) -> Bool {
        data.count >= 12 && data.prefix(4) == Data("RIFF".utf8) && data[data.startIndex + 8..<data.startIndex + 12] == Data("WEBP".utf8)
    }

    /// A picture's bytes decoded to at most `maxPixels` on its longer side, keeping its aspect.
    /// WebP through libwebp (scaled while it decodes), the rest through ImageIO's thumbnailer.
    static func decode(_ data: Data, maxPixels: Int = maxSide) -> CGImage? {
        if isWebP(data) { return webp(data, maxPixels: maxPixels) }
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        return thumbnail(source, maxPixels: maxPixels)
    }

    /// A downloaded file decoded to at most `maxPixels` on its longer side, never whole: ImageIO
    /// reads it from the file with no cache (a 12 MP photo never becomes a 48 MB bitmap).
    static func decodeFile(_ url: URL, maxPixels: Int = maxSide) -> CGImage? {
        if let head = try? FileHandle(forReadingFrom: url).read(upToCount: 12), isWebP(head) {
            guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else { return nil }
            return webp(data, maxPixels: maxPixels)
        }
        guard let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        return thumbnail(source, maxPixels: maxPixels)
    }

    static func thumbnail(_ source: CGImageSource, maxPixels: Int) -> CGImage? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    /// libwebp's advanced decoder with scaling: the picture is made at the shown size directly.
    static func webp(_ data: Data, maxPixels: Int) -> CGImage? {
        var config = WebPDecoderConfig()
        guard WebPInitDecoderConfig(&config) != 0 else { return nil }
        let status = data.withUnsafeBytes { raw -> VP8StatusCode in
            WebPGetFeatures(raw.bindMemory(to: UInt8.self).baseAddress, raw.count, &config.input)
        }
        guard status == VP8_STATUS_OK else { return nil }
        let w = Int(config.input.width)
        let h = Int(config.input.height)
        guard w > 0, h > 0, w <= 16383, h <= 16383 else { return nil }
        let scale = min(1, Double(maxPixels) / Double(max(w, h)))
        let outW = max(1, Int((Double(w) * scale).rounded()))
        let outH = max(1, Int((Double(h) * scale).rounded()))
        if outW != w || outH != h {
            config.options.use_scaling = 1
            config.options.scaled_width = Int32(outW)
            config.options.scaled_height = Int32(outH)
        }
        config.output.colorspace = MODE_rgbA
        let decoded = data.withUnsafeBytes { raw -> VP8StatusCode in
            WebPDecode(raw.bindMemory(to: UInt8.self).baseAddress, raw.count, &config)
        }
        defer { WebPFreeDecBuffer(&config.output) }
        guard decoded == VP8_STATUS_OK, let rgba = config.output.u.RGBA.rgba else { return nil }
        let stride = Int(config.output.u.RGBA.stride)
        let bytes = Data(bytes: rgba, count: stride * outH)
        guard let provider = CGDataProvider(data: bytes as CFData) else { return nil }
        return CGImage(
            width: outW, height: outH, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: stride, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: provider, decode: nil,
            shouldInterpolate: true, intent: .defaultIntent)
    }
}
