import SwiftUI

@main
struct LearnHarnessApp: App {
	@State private var model = AppModel()
	@Environment(\.scenePhase) private var phase

	var body: some Scene {
		WindowGroup {
			Group {
				if let browser = model.browser {
					BrowserView(browser: browser, changeServer: model.askForServer).id(ObjectIdentifier(browser))
				} else {
					ConnectView(model: model)
				}
			}
			.onOpenURL { model.open($0) }
			.onChange(of: phase) { if phase == .active { model.becameActive() } }
		}
	}
}

/// Which server is shown. The address is a plain setting, so it can also be
/// changed under Settings > Apps > LearnHarness (Settings.bundle).
@MainActor
@Observable
final class AppModel {
	private static let key = "server"
	private(set) var browser: Browser?
	/// What the address form starts with.
	private(set) var input = ""
	/// Files other apps handed over before a server was set.
	@ObservationIgnored private var waiting: [URL] = []

	init() { readSetting() }

	func becameActive() {
		readSetting()
		browser?.becameActive()
	}

	func askForServer() {
		input = browser?.server.origin.absoluteString ?? input
		browser = nil
	}

	func save(_ server: ServerAddress) {
		UserDefaults.standard.set(server.origin.absoluteString, forKey: Self.key)
		show(server)
	}

	func open(_ file: URL) {
		guard file.isFileURL else { return }
		if let browser { browser.receive(file) } else { waiting.append(file) }
	}

	private func readSetting() {
		let text = UserDefaults.standard.string(forKey: Self.key) ?? ""
		guard text != input || browser != nil else { return }
		if let server = try? ServerAddress(text) {
			if server != browser?.server { show(server) }
		} else {
			input = text
			browser = nil
		}
	}

	private func show(_ server: ServerAddress) {
		input = server.origin.absoluteString
		let browser = Browser(server: server)
		self.browser = browser
		waiting.forEach(browser.receive)
		waiting = []
	}
}
