import Foundation
import UIKit

/// Hands a request to the JavaScript side, which has the connection to the computer. `src/intents/inbox.ts` reads these files.
/// A link could not do this safely, because any app or web page can open a link.
enum OrbitInbox {
  struct Problem: LocalizedError {
    let errorDescription: String?
  }

  private struct Request: Encodable {
    let text: String
    let botId: String?
    let image: String?
  }

  private static let maxSide: CGFloat = 2048
  private static let quality: CGFloat = 0.85

  private static var documents: URL {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
  }

  static func bots() -> [OrbitBot] {
    guard let data = try? Data(contentsOf: documents.appendingPathComponent("orbit-bots.json")) else { return [] }
    return (try? JSONDecoder().decode([OrbitBot].self, from: data)) ?? []
  }

  @MainActor
  static func send(text: String, to bot: OrbitBot?, image: Data?) async throws {
    let folder = documents.appendingPathComponent("orbit-inbox", isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let name = "\(Int(Date().timeIntervalSince1970 * 1000))-\(UUID().uuidString)"
    var imageName: String?
    if let image {
      let file = "\(name).jpg"
      try jpeg(from: image).write(to: folder.appendingPathComponent(file), options: .atomic)
      imageName = file
    }
    let request = try JSONEncoder().encode(Request(text: text, botId: bot?.id, image: imageName))
    try request.write(to: folder.appendingPathComponent("\(name).json"), options: .atomic)
    if let url = URL(string: "orbit://inbox") {
      await UIApplication.shared.open(url)
    }
  }

  /// Models do not take HEIC, which the camera saves. Drawing the image again also drops the place where a photo was taken.
  private static func jpeg(from data: Data) throws -> Data {
    guard let image = UIImage(data: data), image.size.width > 0, image.size.height > 0 else {
      throw Problem(errorDescription: "Skydocked cannot read this image.")
    }
    let scale = min(1, maxSide / max(image.size.width, image.size.height))
    let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    return UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: quality) { _ in
      image.draw(in: CGRect(origin: .zero, size: size))
    }
  }
}
