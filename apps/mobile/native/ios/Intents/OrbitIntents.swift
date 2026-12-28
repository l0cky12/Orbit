import AppIntents
import Foundation

struct OrbitBot: AppEntity, Decodable {
  static var typeDisplayRepresentation: TypeDisplayRepresentation { "Bot" }
  static var defaultQuery = OrbitBotQuery()

  let id: String
  let name: String

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(name)")
  }
}

struct OrbitBotQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [OrbitBot] {
    // The list has only the latest Bots. The computer still knows an older one that a shortcut names.
    let bots = OrbitInbox.bots()
    return identifiers.map { id in bots.first { $0.id == id } ?? OrbitBot(id: id, name: "An older chat") }
  }

  func entities(matching string: String) async throws -> [OrbitBot] {
    OrbitInbox.bots().filter { $0.name.localizedCaseInsensitiveContains(string) }
  }

  func suggestedEntities() async throws -> [OrbitBot] {
    OrbitInbox.bots()
  }
}

struct AskOrbitIntent: AppIntent {
  static var title: LocalizedStringResource = "Ask Skydocked"
  static var description = IntentDescription("Starts a new chat in Skydocked with your question.")
  static var openAppWhenRun: Bool = true

  @Parameter(title: "Question", requestValueDialog: "What do you want to ask?")
  var question: String

  static var parameterSummary: some ParameterSummary {
    Summary("Ask Skydocked \(\.$question)")
  }

  @MainActor
  func perform() async throws -> some IntentResult {
    try await OrbitInbox.send(text: question, to: nil, image: nil)
    return .result()
  }
}

struct SendToBotIntent: AppIntent {
  static var title: LocalizedStringResource = "Send to Bot"
  static var description = IntentDescription("Sends a link, text or an image to a Bot. Turn on Show in Share Sheet in a shortcut to share from any app.")
  static var openAppWhenRun: Bool = true

  @Parameter(title: "Bot", requestValueDialog: "Which Bot?")
  var bot: OrbitBot

  @Parameter(title: "Message")
  var message: String?

  @Parameter(title: "Image", supportedTypeIdentifiers: ["public.image"])
  var image: IntentFile?

  static var parameterSummary: some ParameterSummary {
    Summary("Send \(\.$message) to \(\.$bot)") {
      \.$image
    }
  }

  @MainActor
  func perform() async throws -> some IntentResult {
    let text = message?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if text.isEmpty && image == nil {
      throw $message.needsValueError("What do you want to send?")
    }
    try await OrbitInbox.send(text: text, to: bot, image: image?.data)
    return .result()
  }
}

struct OrbitShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(intent: AskOrbitIntent(), phrases: ["Ask \(.applicationName)", "Ask \(.applicationName) a question"], shortTitle: "Ask Skydocked", systemImageName: "sparkles")
    AppShortcut(intent: SendToBotIntent(), phrases: ["Send to a Bot in \(.applicationName)", "Message a Bot in \(.applicationName)"], shortTitle: "Send to Bot", systemImageName: "paperplane")
  }
}
